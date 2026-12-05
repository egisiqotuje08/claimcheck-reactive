// ClaimCheck demo server: stores claim texts, submits requestCheck on behalf
// of demo users (testnet), and serves live loop state read from chain.
// The AI agent (agent.mjs) picks up ClaimCheckRequested, publishes the
// verdict; the Reactive contract finalizes it via callback.
import { createServer } from "node:http";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { JsonRpcProvider, Wallet, Contract, keccak256, toUtf8Bytes } from "ethers";

const PORT = Number(process.env.PORT || 18094);
const RPC = process.env.BASE_SEPOLIA_RPC || "https://sepolia.base.org";
const LASNA_RPC = process.env.LASNA_RPC || "https://lasna-rpc.rnk.dev/";
const REGISTRY = process.env.REGISTRY_ADDR;
const REACTIVE = process.env.REACTIVE_ADDR;
const PUBLIC_BASE = process.env.PUBLIC_BASE || `http://127.0.0.1:${PORT}`;
const START_BLOCK = Number(process.env.START_BLOCK || 0);
const LASNA_START_BLOCK = Number(process.env.LASNA_START_BLOCK || 0);
const STORE = new URL("./claims.json", import.meta.url).pathname;

const ABI = [
  "event ClaimCheckRequested(uint256 indexed id, address indexed requester, bytes32 claimHash)",
  "event VerdictPublished(uint256 indexed id, uint8 verdict, uint16 confidenceBps, bytes32 evidenceHash)",
  "event VerdictRecorded(uint256 indexed id, uint8 verdict, uint16 confidenceBps)",
  "function requestCheck(bytes32 claimHash, string claimUri) returns (uint256)",
  "function getClaim(uint256 id) view returns (tuple(address requester, bytes32 claimHash, string claimUri, uint8 status, uint8 verdict, uint16 confidenceBps, bytes32 evidenceHash, uint64 requestedAt, uint64 verdictAt))",
  "function claimCount() view returns (uint256)",
];
const REACTIVE_ABI = [
  "event CallbackRequestedForClaim(uint256 indexed id, uint8 verdict, uint16 confidenceBps)",
  "function callbacksRequested() view returns (uint256)",
];

function loadKey() {
  const txt = readFileSync(new URL("../../testnet-wallet.txt", import.meta.url), "utf8");
  const m = txt.match(/private_key=([0-9a-fA-Fx]+)/);
  return m[1].startsWith("0x") ? m[1] : "0x" + m[1];
}

const provider = new JsonRpcProvider(RPC);
const lasna = new JsonRpcProvider(LASNA_RPC);
const wallet = new Wallet(loadKey(), provider);
const registry = new Contract(REGISTRY, ABI, wallet);
const reactive = REACTIVE ? new Contract(REACTIVE, REACTIVE_ABI, lasna) : null;

let claims = existsSync(STORE) ? JSON.parse(readFileSync(STORE, "utf8")) : {};
const save = () => writeFileSync(STORE, JSON.stringify(claims, null, 1));

const VERDICTS = ["Unverified", "Supported", "Refuted", "InsufficientEvidence"];
const STATUSES = ["Requested", "VerdictPublished", "Recorded", "Expired"];


async function chunked(contract, filter, fromBlock, prov) {
  const latest = await prov.getBlockNumber();
  const out = [];
  for (let f = fromBlock; f <= latest; f += 190) {
    const t = Math.min(f + 189, latest);
    out.push(...await contract.queryFilter(filter, f, t));
    if (out.length) break;
  }
  return out;
}

async function loopEvidence(id) {
  const out = {};
  const req = await chunked(registry, registry.filters.ClaimCheckRequested(id), START_BLOCK, provider);
  if (req[0]) out.requestTx = req[0].transactionHash;
  const pub = await chunked(registry, registry.filters.VerdictPublished(id), START_BLOCK, provider);
  if (pub[0]) out.publishTx = pub[0].transactionHash;
  const rec = await chunked(registry, registry.filters.VerdictRecorded(id), START_BLOCK, provider);
  if (rec[0]) out.callbackTx = rec[0].transactionHash;
  if (reactive) {
    const cb = await chunked(reactive, reactive.filters.CallbackRequestedForClaim(id), LASNA_START_BLOCK, lasna);
    if (cb[0]) out.reactiveTx = cb[0].transactionHash;
  }
  return out;
}

async function claimView(id) {
  const c = await registry.getClaim(id);
  const stored = claims[String(id)] || {};
  return {
    id,
    text: stored.text || null,
    requester: c.requester,
    claimHash: c.claimHash,
    status: STATUSES[Number(c.status)],
    verdict: VERDICTS[Number(c.verdict)],
    confidenceBps: Number(c.confidenceBps),
    evidenceHash: c.evidenceHash,
    requestedAt: Number(c.requestedAt),
    verdictAt: Number(c.verdictAt),
    ...(await loopEvidence(id)),
  };
}

function send(res, code, body, type = "application/json") {
  res.writeHead(code, { "Content-Type": type, "Access-Control-Allow-Origin": "*" });
  res.end(type === "application/json" ? JSON.stringify(body) : body);
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, PUBLIC_BASE);
    if (req.method === "GET" && url.pathname === "/") {
      return send(res, 200, readFileSync(new URL("./index.html", import.meta.url), "utf8"), "text/html");
    }
    if (req.method === "GET" && url.pathname.startsWith("/claim/")) {
      const id = url.pathname.split("/")[2];
      const stored = claims[id];
      if (!stored) return send(res, 404, { error: "unknown claim" });
      return send(res, 200, { id: Number(id), text: stored.text });
    }
    if (req.method === "GET" && url.pathname === "/api/claims") {
      const count = Number(await registry.claimCount());
      const views = [];
      for (let id = 1; id <= count; id++) views.push(await claimView(id));
      return send(res, 200, {
        registry: REGISTRY, reactive: REACTIVE,
        callbacksRequested: reactive ? Number(await reactive.callbacksRequested()) : null,
        claims: views.reverse(),
      });
    }
    if (req.method === "POST" && url.pathname === "/api/claims") {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const { text } = JSON.parse(raw || "{}");
      if (!text || String(text).trim().length < 8) return send(res, 400, { error: "claim text too short" });
      const clean = String(text).trim().slice(0, 1000);
      const hash = keccak256(toUtf8Bytes(clean));
      const nextId = Number(await registry.claimCount()) + 1;
      const uri = `${PUBLIC_BASE}/claim/${nextId}`;
      claims[String(nextId)] = { text: clean, hash, createdAt: new Date().toISOString() };
      save();
      const tx = await registry.requestCheck(hash, uri);
      const rc = await tx.wait();
      return send(res, 201, { id: nextId, requestTx: rc.hash, claimHash: hash });
    }
    return send(res, 404, { error: "not found" });
  } catch (e) {
    console.error(e);
    return send(res, 500, { error: e.message });
  }
});

server.listen(PORT, () => console.log(`demo server on :${PORT}, registry ${REGISTRY}`));
