import { JsonRpcProvider, Contract } from "ethers";

const provider = new JsonRpcProvider("https://sepolia.base.org");
const REGISTRY = "0xbe94c2a29b4c32635e4e90ed07234ec62fc946db";
const abi = [
  "event ClaimCheckRequested(uint256 indexed id, address indexed requester, bytes32 claimHash)",
  "event VerdictPublished(uint256 indexed id, uint8 verdict, uint16 confidenceBps, bytes32 evidenceHash)",
  "event VerdictRecorded(uint256 indexed id, uint8 verdict, uint16 confidenceBps)",
  "event ClaimExpired(uint256 indexed id)",
];
const c = new Contract(REGISTRY, abi, provider);
const latest = await provider.getBlockNumber();
const out = {};
for (let s = 67847108; s <= latest; s += 190) {
  const e = Math.min(s + 189, latest);
  for (const name of ["ClaimCheckRequested", "VerdictPublished", "VerdictRecorded", "ClaimExpired"]) {
    const logs = await c.queryFilter(c.filters[name](), s, e);
    for (const l of logs) {
      const id = Number(l.args[0]);
      out[id] ??= {};
      out[id][name] = l.transactionHash;
    }
  }
}
for (const [id, v] of Object.entries(out)) {
  console.log(id, JSON.stringify(v));
}
