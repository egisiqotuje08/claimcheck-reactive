// Builds the demo list-API JSON from direct chain reads via batched JSON-RPC
// (fetch transport; ethers only for ABI encode/decode) plus claim texts from
// the origin /claim/:id endpoint. Incremental log scans after first build.
const { Interface, id } = require('/home/hatch/workspace/reactive-omni/node_modules/ethers');
const { execFile } = require('child_process');

const REGISTRY = '0xbe94c2a29b4c32635e4e90ed07234ec62fc946db';
const REACTIVE = '0xF9389b573ae98c46C22E5362E7B67575B72447D8';
const BASE_RPC = 'https://base-sepolia-rpc.publicnode.com';
const LASNA_RPC = 'https://lasna-rpc.rnk.dev/';
const BASE_START = 67847108;
const LASNA_START = 10029041;
const STATUSES = ['Requested', 'VerdictPublished', 'Recorded', 'Expired'];
const VERDICTS = ['Unverified', 'Supported', 'Refuted', 'InsufficientEvidence'];
const ORIGIN = 'http://100.73.164.58:18094';

const iface = new Interface([
  'function getClaim(uint256 id) view returns (tuple(address requester, bytes32 claimHash, string claimUri, uint8 status, uint8 verdict, uint16 confidenceBps, bytes32 evidenceHash, uint64 requestedAt, uint64 verdictAt))',
  'function claimCount() view returns (uint256)',
  'function callbacksRequested() view returns (uint256)',
]);
const TOPIC = {
  requested: id('ClaimCheckRequested(uint256,address,bytes32)'),
  published: id('VerdictPublished(uint256,uint8,uint16,bytes32)'),
  recorded: id('VerdictRecorded(uint256,uint8,uint16)'),
  callback: id('CallbackRequestedForClaim(uint256,uint8,uint16)'),
};

function curlJson(url) {
  return new Promise((resolve) => {
    execFile('curl', ['-s', '--max-time', '30', '-x', 'http://127.0.0.1:18080', url], { maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
      if (err) return resolve(null);
      try { resolve(JSON.parse(stdout)); } catch { resolve(null); }
    });
  });
}

let rpcSeq = 0;
async function rpcBatch(url, calls) {
  // calls: [{method, params}] -> results in order
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const payload = calls.map(c => ({ jsonrpc: '2.0', id: ++rpcSeq, method: c.method, params: c.params }));
      const r = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(60000),
      });
      const d = await r.json();
      const arr = Array.isArray(d) ? d : [d];
      const byId = new Map(arr.map(x => [x.id, x]));
      return payload.map(p => {
        const res = byId.get(p.id);
        if (!res) throw new Error('missing rpc result');
        if (res.error) throw new Error('rpc error: ' + JSON.stringify(res.error).slice(0, 160));
        return res.result;
      });
    } catch (e) {
      if (attempt === 2) throw e;
      await new Promise(r => setTimeout(r, 1500 * (attempt + 1)));
    }
  }
}
const hex = (n) => '0x' + n.toString(16);
function logCalls(address, topic, from, to, chunk = 5000) {
  const calls = [];
  for (let f = from; f <= to; f += chunk) {
    calls.push({ method: 'eth_getLogs', params: [{ address, topics: [topic], fromBlock: hex(f), toBlock: hex(Math.min(f + chunk - 1, to)) }] });
  }
  return calls;
}
const idFromTopic = (t) => parseInt(t, 16);

class Replica {
  constructor() {
    this.reqTx = {}; this.pubTx = {}; this.recTx = {}; this.cbTx = {};
    this.texts = {};
    this.baseScannedTo = BASE_START - 1;
    this.lasnaScannedTo = LASNA_START - 1;
  }
  async scanLogs() {
    const [baseHeadHex, lasnaHeadHex] = await Promise.all([
      rpcBatch(BASE_RPC, [{ method: 'eth_blockNumber', params: [] }]).then(r => r[0]),
      rpcBatch(LASNA_RPC, [{ method: 'eth_blockNumber', params: [] }]).then(r => r[0]),
    ]);
    const baseHead = parseInt(baseHeadHex, 16);
    const lasnaHead = parseInt(lasnaHeadHex, 16);
    const baseCalls = [
      ...logCalls(REGISTRY, TOPIC.requested, this.baseScannedTo + 1, baseHead),
      ...logCalls(REGISTRY, TOPIC.published, this.baseScannedTo + 1, baseHead),
      ...logCalls(REGISTRY, TOPIC.recorded, this.baseScannedTo + 1, baseHead),
    ];
    const [baseResults, lasnaResults] = await Promise.all([
      baseCalls.length ? rpcBatch(BASE_RPC, baseCalls) : Promise.resolve([]),
      rpcBatch(LASNA_RPC, logCalls(REACTIVE, TOPIC.callback, this.lasnaScannedTo + 1, lasnaHead)),
    ]);
    const nReq = logCalls(REGISTRY, TOPIC.requested, this.baseScannedTo + 1, baseHead).length;
    const nPub = logCalls(REGISTRY, TOPIC.published, this.baseScannedTo + 1, baseHead).length;
    baseResults.forEach((logs, i) => {
      const target = i < nReq ? this.reqTx : (i < nReq + nPub ? this.pubTx : this.recTx);
      for (const l of logs) target[idFromTopic(l.topics[1])] = l.transactionHash;
    });
    for (const logs of lasnaResults) for (const l of logs) this.cbTx[idFromTopic(l.topics[1])] = l.transactionHash;
    this.baseScannedTo = baseHead;
    this.lasnaScannedTo = lasnaHead;
  }
  async build() {
    await this.scanLogs();
    const [countHex] = await rpcBatch(BASE_RPC, [{ method: 'eth_call', params: [{ to: REGISTRY, data: iface.encodeFunctionData('claimCount', []) }, 'latest'] }]);
    const count = Number(iface.decodeFunctionResult('claimCount', countHex)[0]);
    const [cbHex] = await rpcBatch(LASNA_RPC, [{ method: 'eth_call', params: [{ to: REACTIVE, data: iface.encodeFunctionData('callbacksRequested', []) }, 'latest'] }]);
    const callbacks = Number(iface.decodeFunctionResult('callbacksRequested', cbHex)[0]);
    const ids = Array.from({ length: count }, (_, i) => i + 1);
    const rawClaims = await rpcBatch(BASE_RPC, ids.map(idn => ({
      method: 'eth_call',
      params: [{ to: REGISTRY, data: iface.encodeFunctionData('getClaim', [idn]) }, 'latest'],
    })));
    const missing = ids.filter(idn => !(idn in this.texts));
    if (missing.length) {
      const fetched = await Promise.all(missing.map(async (idn) => {
        const d = await curlJson(`${ORIGIN}/claim/${idn}`);
        return [idn, (d && d.text) || null];
      }));
      for (const [idn, t] of fetched) this.texts[idn] = t;
    }
    const claims = ids.map((idn, i) => {
      const c = iface.decodeFunctionResult('getClaim', rawClaims[i])[0];
      return {
        id: idn,
        text: this.texts[idn] || null,
        requester: c.requester,
        claimHash: c.claimHash,
        status: STATUSES[Number(c.status)],
        verdict: VERDICTS[Number(c.verdict)],
        confidenceBps: Number(c.confidenceBps),
        evidenceHash: c.evidenceHash,
        requestedAt: Number(c.requestedAt),
        verdictAt: Number(c.verdictAt),
        ...(this.reqTx[idn] ? { requestTx: this.reqTx[idn] } : {}),
        ...(this.pubTx[idn] ? { publishTx: this.pubTx[idn] } : {}),
        ...(this.cbTx[idn] ? { reactiveTx: this.cbTx[idn] } : {}),
        ...(this.recTx[idn] ? { callbackTx: this.recTx[idn] } : {}),
      };
    }).reverse();
    return { registry: REGISTRY, reactive: REACTIVE, callbacksRequested: callbacks, claims };
  }
}

module.exports = { Replica, rpcBatch, iface, REGISTRY, BASE_RPC, STATUSES, VERDICTS };

if (require.main === module) {
  (async () => {
    const r = new Replica();
    let t0 = Date.now();
    const d = await r.build();
    console.log('build#1 in', ((Date.now() - t0) / 1000).toFixed(1) + 's', 'callbacks', d.callbacksRequested);
    for (const c of d.claims) console.log('#' + c.id, c.status, c.verdict, 'conf=' + (c.confidenceBps / 100) + '%', JSON.stringify((c.text || '').slice(0, 45)), 'req=' + (c.requestTx ? 'Y' : '-'), 'pub=' + (c.publishTx ? 'Y' : '-'), 'rea=' + (c.reactiveTx ? 'Y' : '-'), 'cb=' + (c.callbackTx ? 'Y' : '-'));
    t0 = Date.now();
    await r.build();
    console.log('build#2 (incremental) in', ((Date.now() - t0) / 1000).toFixed(1) + 's');
    require('fs').writeFileSync('/tmp/replica-api.json', JSON.stringify(d, null, 1));
  })().catch(e => { console.error('REPLICA FAIL', e.message.slice(0, 300)); process.exit(1); });
}
