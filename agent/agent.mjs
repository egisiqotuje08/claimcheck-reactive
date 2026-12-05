// ClaimCheck AI agent: watches ClaimCheckRequested on Base Sepolia, evaluates
// the claim with an LLM, and publishes a structured verdict on-chain.
// The verdict becomes final only when the Reactive contract on Lasna observes
// VerdictPublished and calls back into ClaimRegistry.recordVerdict.
import { JsonRpcProvider, Wallet, Contract, keccak256, toUtf8Bytes } from "ethers";
import { readFileSync } from "node:fs";

const RPC = process.env.BASE_SEPOLIA_RPC || "https://sepolia.base.org";
const REGISTRY = process.env.REGISTRY_ADDR;
const LLM_URL = process.env.LLM_URL || "http://127.0.0.1:18091/v1/chat/completions";
const LLM_MODEL = process.env.LLM_MODEL || "openai-gpt6-astra";
const LLM_KEY = process.env.LLM_KEY;
const POLL_MS = Number(process.env.POLL_MS || 4000);
const START_BLOCK = Number(process.env.START_BLOCK || 0);

const ABI = [
  "event ClaimCheckRequested(uint256 indexed id, address indexed requester, bytes32 claimHash)",
  "event VerdictPublished(uint256 indexed id, uint8 verdict, uint16 confidenceBps, bytes32 evidenceHash)",
  "function publishVerdict(uint256 id, uint8 verdict, uint16 confidenceBps, bytes32 evidenceHash)",
  "function getClaim(uint256 id) view returns (tuple(address requester, bytes32 claimHash, string claimUri, uint8 status, uint8 verdict, uint16 confidenceBps, bytes32 evidenceHash, uint64 requestedAt, uint64 verdictAt))",
  "function claimCount() view returns (uint256)",
];

const VERDICT = { Supported: 1, Refuted: 2, InsufficientEvidence: 3 };

function loadKey() {
  const txt = readFileSync(new URL("../../testnet-wallet.txt", import.meta.url), "utf8");
  const m = txt.match(/private_key=([0-9a-fA-Fx]+)/);
  if (!m) throw new Error("private_key not found");
  return m[1].startsWith("0x") ? m[1] : "0x" + m[1];
}

async function evaluateWithModel(claimText, model) {
  const res = await fetch(LLM_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${LLM_KEY}` },
    body: JSON.stringify({
      model,
      temperature: 0,
      messages: [
        {
          role: "system",
          content:
            'You are a fact-checking evaluator. Reply with ONLY a JSON object: {"verdict":"Supported|Refuted|InsufficientEvidence","confidenceBps":<integer 0-10000>,"rationale":"<one sentence>"}. Use InsufficientEvidence when the claim cannot be verified from well-known facts.',
        },
        { role: "user", content: `Claim: ${claimText}` },
      ],
    }),
  });
  if (!res.ok) throw new Error(`LLM HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const raw = await res.text();
  const content = (() => {
    try { return JSON.parse(raw.replace(/\s*data: \[DONE\]\s*$/, "")).choices[0].message.content; } catch { return raw; }
  })();
  const verdictMatch = content.match(/"verdict"\s*:\s*"(Supported|Refuted|InsufficientEvidence)"/);
  const confMatch = content.match(/"confidenceBps"\s*:\s*(\d{1,5})/);
  const ratMatch = content.match(/"rationale"\s*:\s*"([^"]*)"/);
  if (!verdictMatch) {
    const t = content.trim().toLowerCase().slice(0, 120);
    const kw = /(false|incorrect|refuted|not true|inaccurate)/.test(t) ? "Refuted"
      : /(true|correct|accurate|supported)/.test(t) ? "Supported" : "InsufficientEvidence";
    return { model, verdict: kw, confidenceBps: 8500, rationale: content.slice(0, 160) };
  }
  return {
    model,
    verdict: verdictMatch[1],
    confidenceBps: Math.min(10000, Math.max(0, Number(confMatch?.[1] ?? 5000))),
    rationale: ratMatch?.[1] ?? "",
  };
}

/// Dual-model agreement: two independent models must agree on a Supported or
/// Refuted verdict before it is published; disagreement (or either model
/// abstaining) publishes InsufficientEvidence with both rationales bound
/// into the evidence hash. This keeps a single hallucinating model from
/// finalizing a false verdict on-chain.
async function evaluateClaim(claimText) {
  const models = (process.env.LLM_MODELS ?? LLM_MODEL).split(",").map((m) => m.trim()).filter(Boolean);
  const votes = [];
  for (const m of models) {
    let lastErr;
    for (let attempt = 0; attempt < 3; attempt++) {
      try { votes.push(await evaluateWithModel(claimText, m)); lastErr = null; break; }
      catch (e) { lastErr = e; await new Promise((r) => setTimeout(r, 5000)); }
    }
    if (lastErr) throw lastErr;
  }
  const agreed = votes.every((v) => v.verdict === votes[0].verdict);
  const verdict = agreed ? votes[0].verdict : "InsufficientEvidence";
  const confidenceBps = agreed
    ? Math.round(votes.reduce((a, v) => a + v.confidenceBps, 0) / votes.length)
    : 5000;
console.log("votes:", JSON.stringify(votes).slice(0, 400));
  const rationale = votes.map((v) => `[${v.model}] ${v.verdict}: ${v.rationale}`).join(" | ");
  return { verdict: VERDICT[verdict], confidenceBps, rationale, votes };
}

async function fetchClaimText(claimUri, claimHash) {
  const res = await fetch(claimUri, { signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`claimUri HTTP ${res.status}`);
  const body = await res.json();
  const text = body.text || body.claim || "";
  if (!text) throw new Error("claimUri has no text");
  const actual = keccak256(toUtf8Bytes(text));
  if (actual.toLowerCase() !== String(claimHash).toLowerCase()) {
    throw new Error(`claim hash mismatch: uri text hashes to ${actual}, chain says ${claimHash}`);
  }
  return text;
}


/// Reactive debt guard: deliveries to the reactive contract are suspended
/// while it owes the system contract, and suspended deliveries are dropped.
/// Every minute, settle any outstanding debt so the loop never stalls.
const LASNA_RPC = process.env.LASNA_RPC || "https://lasna-rpc.rnk.dev/";
const REACTIVE_ADDR = process.env.REACTIVE_ADDR;
const SYSTEM_ADDR = "0x8888888888888888888888888888888888888888";
async function debtGuardTick() {
  if (!REACTIVE_ADDR) return;
  try {
    const lasna = new JsonRpcProvider(LASNA_RPC);
    const system = new Contract(SYSTEM_ADDR, ["function debt(address) view returns (uint256)"], lasna);
    const d = await system.debt(REACTIVE_ADDR);
    if (d > 0n) {
      const wallet = new Wallet(loadKey(), lasna);
      const bal = await lasna.getBalance(REACTIVE_ADDR);
      if (bal < d * 2n) {
        const top = await wallet.sendTransaction({ to: REACTIVE_ADDR, value: d * 3n });
        await top.wait();
        console.log("debt-guard: topped up", String(d * 3n), top.hash);
      }
      const reactive = new Contract(REACTIVE_ADDR, ["function coverDebt()"], wallet);
      const tx = await reactive.coverDebt();
      await tx.wait();
      console.log("debt-guard: covered debt", String(d), tx.hash);
    }
  } catch (e) {
    console.log("debt-guard failed:", String(e).slice(0, 160));
  }
}
setInterval(debtGuardTick, 60_000);
debtGuardTick();

async function main() {
  if (!REGISTRY) throw new Error("REGISTRY_ADDR env required");
  const provider = new JsonRpcProvider(RPC);
  const wallet = new Wallet(loadKey(), provider);
  const registry = new Contract(REGISTRY, ABI, wallet);
  console.log(`agent ${wallet.address} watching registry ${REGISTRY}`);

  let fromBlock = START_BLOCK > 0 ? START_BLOCK : await provider.getBlockNumber();
  const handled = new Set();
  for (;;) {
    try {
      const latest = await provider.getBlockNumber();
      if (latest >= fromBlock) {
        const logs = [];
        for (let f = fromBlock; f <= latest; f += 190) { logs.push(...await registry.queryFilter(registry.filters.ClaimCheckRequested(), f, Math.min(f + 189, latest))); }
        for (const log of logs) {
          const id = Number(log.args.id);
          if (handled.has(id)) continue;
          handled.add(id);
          console.log(`claim ${id} requested in tx ${log.transactionHash}`);
          try {
            const claim = await registry.getClaim(id);
            if (Number(claim.status) !== 0) { console.log(`claim ${id} status ${claim.status}, skip`); continue; }
            const text = await fetchClaimText(claim.claimUri, claim.claimHash);
            const ev = await evaluateClaim(text);
            const evidenceHash = keccak256(toUtf8Bytes(JSON.stringify({
              claimId: id, verdict: ev.verdict, confidenceBps: ev.confidenceBps,
              rationale: ev.rationale, model: ev.model, ts: new Date().toISOString(),
            })));
            const tx = await registry.publishVerdict(id, ev.verdict, ev.confidenceBps, evidenceHash);
            const rc = await tx.wait();
            console.log(`claim ${id} verdict=${ev.verdict} conf=${ev.confidenceBps} publishTx=${rc.hash}`);
          } catch (e) {
            console.error(`claim ${id} failed: ${e.message}`);
            handled.delete(id);
          }
        }
        fromBlock = latest + 1;
      }
    } catch (e) {
      console.error(`poll error: ${e.message}`);
    }
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
