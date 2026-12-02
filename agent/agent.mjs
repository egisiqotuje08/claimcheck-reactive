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

async function evaluateClaim(claimText) {
  const prompt = [
    "You are a rigorous fact-checking agent. Evaluate the claim below using only",
    "well-established knowledge. Answer with strict JSON, no markdown:",
    '{"verdict":"Supported"|"Refuted"|"InsufficientEvidence","confidence_bps":0-10000,"rationale":"<=600 chars, cite the decisive facts"}',
    "Use InsufficientEvidence when the claim is about a specific recent/private event you cannot verify.",
    "",
    "CLAIM:",
    claimText,
  ].join("\n");
  const res = await fetch(LLM_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: LLM_MODEL,
      messages: [{ role: "user", content: prompt }],
      temperature: 0,
      max_tokens: 700,
    }),
    signal: AbortSignal.timeout(240000),
  });
  if (!res.ok) throw new Error(`LLM HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  const content = data.choices?.[0]?.message?.content || "";
  const jsonText = content.slice(content.indexOf("{"), content.lastIndexOf("}") + 1);
  const parsed = JSON.parse(jsonText);
  const verdict = VERDICT[parsed.verdict];
  if (!verdict) throw new Error(`bad verdict: ${parsed.verdict}`);
  const confidenceBps = Math.max(0, Math.min(10000, Math.round(Number(parsed.confidence_bps))));
  const rationale = String(parsed.rationale || "").slice(0, 1200);
  return { verdict, confidenceBps, rationale, model: data.model || LLM_MODEL };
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
        const logs = await registry.queryFilter(registry.filters.ClaimCheckRequested(), fromBlock, latest);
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
