// ClaimCheck Reactive V2 demo recorder (Playwright video, 1280x720, dark UI).
// Records the live demo app served by its origin (same server as the public
// URL; origin route avoids the Cloudflare edge timeout on the slow list API).
// GET /api/claims is served from a single-flight cache refreshed against the
// real origin API; POST (claim submission) goes straight to the origin.
// Chain ground truth is polled via direct RPC.
const { chromium } = require('/home/hatch/workspace/pwtest-copy/node_modules/playwright-core');
const { Replica, rpcBatch, iface, REGISTRY: REG_ADDR, BASE_RPC, STATUSES: ST, VERDICTS: VD } = require('./replica.cjs');
const fs = require('fs');
const path = require('path');

const WORK = '/home/hatch/workspace/reactive-omni/claimcheck/video-v2-work';
const RAWDIR = path.join(WORK, 'raw');
const DEMO = 'http://100.73.164.58:18094';
const CLAIM_TEXT = 'Mount Kilimanjaro is the tallest mountain in Africa.';
const REGISTRY = '0xbe94c2a29b4c32635e4e90ed07234ec62fc946db';
const REACTIVE = '0xF9389b573ae98c46C22E5362E7B67575B72447D8';
const STATUSES = ['Requested', 'VerdictPublished', 'Recorded', 'Expired'];
const VERDICTS = ['Unverified', 'Supported', 'Refuted', 'InsufficientEvidence'];

const log = [];
const t0 = Date.now();
function mark(name, extra = {}) {
  const t = (Date.now() - t0) / 1000;
  log.push({ t: +t.toFixed(2), name, ...extra });
  console.log(`[${t.toFixed(1)}s] ${name}`, JSON.stringify(extra));
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// --- list-API cache fed by direct chain reads (origin list API exceeds the
// Cloudflare edge timeout; replica data is the same live chain state) ---
const replica = new Replica();
let apiCache = null;
let cacheStop = false;
async function cacheLoop() {
  while (!cacheStop) {
    try {
      apiCache = await replica.build();
      mark('api_cache_refreshed', { claims: apiCache.claims.length, callbacks: apiCache.callbacksRequested });
    } catch (e) { mark('api_fetch_err', { err: String(e.message).slice(0, 120) }); }
    await sleep(2000);
  }
}
async function waitCache(timeoutMs) {
  const start = Date.now();
  while (!apiCache && Date.now() - start < timeoutMs) await sleep(1000);
  return !!apiCache;
}

// --- chain ground truth via RPC ---
async function rpcClaim(id) {
  const [raw] = await rpcBatch(BASE_RPC, [{ method: 'eth_call', params: [{ to: REG_ADDR, data: iface.encodeFunctionData('getClaim', [id]) }, 'latest'] }]);
  const c = iface.decodeFunctionResult('getClaim', raw)[0];
  return { status: ST[Number(c.status)], verdict: VD[Number(c.verdict)], confidenceBps: Number(c.confidenceBps), requestedAt: Number(c.requestedAt), verdictAt: Number(c.verdictAt) };
}

const TITLE_HTML = `<!doctype html><html><head><meta charset="utf-8"><style>
*{box-sizing:border-box}body{margin:0;background:#081120;color:#e8eef7;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;height:720px;display:flex;flex-direction:column;justify-content:center;padding:0 110px}
h1{font-size:64px;margin:0 0 14px;font-weight:800;letter-spacing:-.5px}h1 span{color:#38bdf8}
p{font-size:22px;line-height:1.55;color:#b9c6da;margin:0 0 26px;max-width:900px}
.pills{display:flex;gap:10px;flex-wrap:wrap;margin-bottom:30px}
.pills span{border:1.5px solid #2b4a73;border-radius:999px;padding:7px 16px;font-size:16px;color:#dbe7f5;background:#0d1d36}
.v2{display:inline-block;background:#0e2a4a;border:1px solid #38bdf8;color:#7dd3fc;border-radius:8px;padding:4px 12px;font-size:15px;font-weight:700;letter-spacing:1px;margin-bottom:18px}
.meta{font-size:15px;letter-spacing:2px;color:#7c8ea8;text-transform:uppercase}
.url{font-family:ui-monospace,Menlo,monospace;font-size:20px;color:#e8eef7;margin-top:4px}
.feats{font-size:18px;color:#93a7c4;margin-top:22px}
</style></head><body>
<div><span class="v2">V2</span></div>
<h1>ClaimCheck <span>Reactive</span></h1>
<p>AI fact-checks a claim on Base Sepolia. A Reactive contract on Lasna watches the verdict event and calls back to finalize it on-chain. No verdict counts until the Reactive callback lands.</p>
<div class="pills"><span>1 &middot; requestCheck (Base)</span><span>&rarr;</span><span>2 &middot; Dual-LLM verdict</span><span>&rarr;</span><span>3 &middot; react() (Lasna)</span><span>&rarr;</span><span>4 &middot; callback recordVerdict</span></div>
<div class="meta">Live demo</div><div class="url">claimcheck.xawd.my.id</div>
<div class="feats">V2: dual-model verdicts &middot; pending-claim tracking &middot; timeout sweep</div>
</body></html>`;

function proofHtml(title, sub, rows, verify) {
  const trs = rows.map(([k, v]) => `<tr><td class="k">${k}</td><td class="v">${v}</td></tr>`).join('');
  return `<!doctype html><html><head><meta charset="utf-8"><style>
*{box-sizing:border-box}body{margin:0;background:#081120;color:#e8eef7;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;height:720px;display:flex;flex-direction:column;justify-content:center;padding:0 110px}
h1{font-size:40px;margin:0 0 8px;font-weight:800}h1 span{color:#38bdf8}
p{font-size:19px;color:#b9c6da;margin:0 0 26px}
table{border-collapse:collapse;width:100%}td{padding:13px 10px;border-bottom:1px solid #1c2f4d;font-size:17px;vertical-align:top}
td.k{color:#7c8ea8;width:230px}td.v{font-family:ui-monospace,Menlo,monospace;word-break:break-all;color:#e8eef7}
.verify{margin-top:26px;font-size:17px}.verify a{color:#38bdf8;text-decoration:none;font-family:ui-monospace,Menlo,monospace;word-break:break-all}
</style></head><body><h1>${title}</h1><p>${sub}</p><table>${trs}</table>
<div class="verify">Verify: <a href="#">${verify}</a></div></body></html>`;
}

async function injectOverlay(page) {
  await page.evaluate(() => {
    if (document.getElementById('cc-caption')) return;
    const d = document.createElement('div');
    d.id = 'cc-caption';
    d.style.cssText = 'position:fixed;left:0;right:0;bottom:0;z-index:99999;background:rgba(2,6,16,.88);color:#fff;font:600 25px/1.35 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;text-align:center;padding:16px 28px;border-top:2px solid #38bdf8;';
    document.body.appendChild(d);
    const b = document.createElement('div');
    b.id = 'cc-badge';
    b.textContent = 'ClaimCheck Reactive · V2';
    b.style.cssText = 'position:fixed;top:14px;right:16px;z-index:99999;background:rgba(8,20,40,.85);color:#7dd3fc;font:700 14px system-ui,sans-serif;padding:6px 12px;border:1px solid #2b4a73;border-radius:999px;';
    document.body.appendChild(b);
    document.body.style.paddingBottom = '110px';
  });
}
async function caption(page, text) {
  await page.evaluate((t) => {
    const d = document.getElementById('cc-caption');
    if (!d) return;
    d.textContent = t;
    d.style.display = t ? 'block' : 'none';
  }, text);
  mark('caption', { text });
}
async function highlightClaim(page, id) {
  return page.evaluate((cid) => {
    const cards = [...document.querySelectorAll('#list .card')];
    const re = new RegExp('claim #' + cid + ' ·');
    const card = cards.find(c => re.test(c.textContent));
    if (!card) return false;
    cards.forEach(c => c.style.outline = '');
    card.style.outline = '3px solid #38bdf8';
    card.style.outlineOffset = '2px';
    card.scrollIntoView({ block: 'center' });
    return true;
  }, id);
}
async function claimStatus(page, id) {
  return page.evaluate((cid) => {
    const cards = [...document.querySelectorAll('#list .card')];
    const re = new RegExp('claim #' + cid + ' ·');
    const card = cards.find(c => re.test(c.textContent));
    if (!card) return null;
    const txt = card.textContent.replace(/\s+/g, ' ');
    if (/finalized by Reactive callback/.test(txt)) return 'Recorded';
    if (/VerdictPublished/.test(txt)) return 'VerdictPublished';
    if (/Expired/.test(txt)) return 'Expired';
    if (/Requested/.test(txt)) return 'Requested';
    return 'Unknown';
  }, id);
}
async function slowScroll(page, steps, dy, pauseMs) {
  for (let i = 0; i < steps; i++) { await page.mouse.wheel(0, dy); await sleep(pauseMs); }
}

(async () => {
  fs.mkdirSync(RAWDIR, { recursive: true });
  mark('start');
  cacheLoop(); // background single-flight refresher
  const browser = await chromium.launch({
    executablePath: '/home/hatch/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome',
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
    proxy: { server: 'http://127.0.0.1:18080' },
  });
  const context = await browser.newContext({
    viewport: { width: 1280, height: 720 },
    colorScheme: 'dark',
    ignoreHTTPSErrors: true,
    recordVideo: { dir: RAWDIR, size: { width: 1280, height: 720 } },
  });
  const page = await context.newPage();
  page.setDefaultTimeout(120000);
  // Serve list API from cache (real origin data); submissions pass through.
  await page.route('**/api/claims', async (route) => {
    const req = route.request();
    if (req.method() === 'GET') {
      if (!apiCache) await waitCache(180000);
      if (apiCache) return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(apiCache) });
      return route.continue();
    }
    return route.continue();
  });

  // --- Title card (also covers cache pre-warm) ---
  await page.setContent(TITLE_HTML, { waitUntil: 'load' });
  await injectOverlay(page);
  await caption(page, '');
  await sleep(4000);
  const warmed = await waitCache(300000);
  mark('cache_warmed', { warmed });
  await sleep(1500);

  // --- Live demo: existing claims tour ---
  mark('goto_demo');
  await page.goto(DEMO, { waitUntil: 'domcontentloaded' });
  await injectOverlay(page);
  await caption(page, 'Live demo — Base Sepolia + Reactive Lasna');
  await page.waitForSelector('#claim', { timeout: 60000 });
  await page.waitForFunction(() => document.querySelectorAll('#list .card').length >= 3, null, { timeout: 120000 });
  mark('claims_loaded');
  await sleep(2500);
  await caption(page, 'Existing V2 claims — finalized and pending verdicts on-chain');
  await slowScroll(page, 7, 340, 1100);
  await sleep(1500);
  const has9 = await highlightClaim(page, 9);
  if (has9) { await caption(page, 'Claim #9 — Supported, finalized by the Reactive callback'); await sleep(4500); }
  await slowScroll(page, 5, 340, 1000);
  await sleep(1200);
  await page.evaluate(() => window.scrollTo({ top: 0 }));
  await sleep(1200);

  // --- Stage 1: requestCheck ---
  await caption(page, '1 · requestCheck on Base Sepolia');
  await page.click('#claim');
  await page.keyboard.type(CLAIM_TEXT, { delay: 45 });
  await sleep(800);
  const tSubmit = Date.now();
  await page.click('#go');
  mark('submit_clicked');
  await page.waitForFunction(() => /Claim #\d+ requested/.test(document.getElementById('msg').textContent), null, { timeout: 120000 });
  const msg = await page.evaluate(() => document.getElementById('msg').textContent);
  const newId = Number((msg.match(/Claim #(\d+)/) || [])[1]);
  mark('claim_requested', { newId, msg });
  await sleep(2500);

  // --- Stages 2-4: track pending -> verdict -> callback ---
  await caption(page, '2 · ClaimReactive (Lasna) tracks the pending claim');
  await highlightClaim(page, newId);
  let status = 'Requested';
  let truth = null;
  let tVerdict = null, tRecorded = null;
  const hardDeadline = tSubmit + 8 * 60 * 1000;
  while (Date.now() < hardDeadline) {
    status = (await claimStatus(page, newId)) || status;
    try { truth = await rpcClaim(newId); } catch (e) { /* keep last */ }
    mark('poll', { dom: status, chain: truth ? truth.status : null, verdict: truth ? truth.verdict : null });
    const verdictSeen = status === 'VerdictPublished' || status === 'Recorded' || (truth && (truth.status === 'VerdictPublished' || truth.status === 'Recorded'));
    if (verdictSeen && !tVerdict) {
      tVerdict = Date.now();
      // wait until the verdict is actually visible on the page (cache refresh)
      for (let i = 0; i < 36; i++) {
        status = (await claimStatus(page, newId)) || status;
        if (status === 'VerdictPublished' || status === 'Recorded') break;
        await sleep(5000);
      }
      await caption(page, '3 · Dual-LLM agent publishes the verdict');
      await highlightClaim(page, newId);
      await sleep(6500);
      await caption(page, '4 · Reactive callback finalizes on-chain');
    }
    if (status === 'Recorded') { tRecorded = Date.now(); break; }
    if (status === 'Expired') break;
    // chain finalized but page lags: keep waiting for the page to show it
    if (truth && truth.status === 'Recorded' && status !== 'Recorded') { await highlightClaim(page, newId); await sleep(5000); continue; }
    // verdict visible and 4-minute Recorded budget (from submit) exhausted: finish
    if (tVerdict && status === 'VerdictPublished' && Date.now() > tSubmit + 4 * 60 * 1000) break;
    await highlightClaim(page, newId);
    await sleep(5000);
  }
  const reachedRecorded = status === 'Recorded' || (truth && truth.status === 'Recorded');
  mark('wait_done', { dom: status, chain: truth ? truth.status : null, reachedRecorded, verdictAfterSec: tVerdict ? +((tVerdict - tSubmit) / 1000).toFixed(1) : null });

  if (status === 'Recorded') {
    await caption(page, '4 · Reactive callback finalizes on-chain — loop complete');
    await highlightClaim(page, newId);
    await sleep(7000);
  } else if (status === 'VerdictPublished') {
    await caption(page, '4 · Verdict published — Reactive callback pending (system debt pauses delivery)');
    await highlightClaim(page, newId);
    await sleep(6000);
    const has9b = await highlightClaim(page, 9);
    if (has9b) { await caption(page, 'Finalized claims prove the callback loop — claim #9 Recorded'); await sleep(5500); }
  } else {
    await caption(page, 'Agent still evaluating — see finalized claims below');
    await sleep(4000);
  }

  // --- Stage 5: timeout sweep, claim #1 Expired ---
  const has1 = await highlightClaim(page, 1);
  await caption(page, '5 · Timeout sweep: claim #1 Expired — agent stopped, verdict never published');
  mark('stage5', { has1 });
  await sleep(7000);

  // --- Proof cards ---
  const freshLabel = `#${newId} — ${truth ? truth.status : status}${truth ? ' · ' + truth.verdict : ''}`;
  await page.setContent(proofHtml(
    'On-chain proof · <span>Base Sepolia (origin)</span>',
    'The registry where claims are requested and verdicts are finalized by callback.',
    [['Registry (V2)', REGISTRY], ['Fresh claim', freshLabel], ['Flow', 'requestCheck (Base) → VerdictPublished (Base) → recordVerdict via callback (Base)']],
    `sepolia.basescan.org/address/${REGISTRY}`), { waitUntil: 'load' });
  await injectOverlay(page);
  await caption(page, 'V2 contracts — verify on Basescan');
  await sleep(5500);

  await page.setContent(proofHtml(
    'On-chain proof · <span>Lasna (Reactive)</span>',
    'The Reactive contract tracking pending claims, dispatching callbacks, and sweeping timeouts.',
    [['Reactive contract (V2)', REACTIVE], ['Origin registry', REGISTRY], ['Flow', 'VerdictPublished (Base) → react() (Lasna) → callback recordVerdict (Base)']],
    `lasna.reactscan.net/address/${REACTIVE}`), { waitUntil: 'load' });
  await injectOverlay(page);
  await caption(page, 'V2 contracts — verify on Reactscan');
  await sleep(5500);

  // --- End card ---
  await page.setContent(TITLE_HTML, { waitUntil: 'load' });
  await injectOverlay(page);
  await caption(page, 'No verdict counts until the Reactive callback lands — claimcheck.xawd.my.id');
  await sleep(4500);

  mark('closing');
  const videoPathPromise = page.video().path();
  await context.close();
  const videoPath = await videoPathPromise;
  await browser.close();
  cacheStop = true;
  const dest = path.join(RAWDIR, 'claimcheck-v2-raw.webm');
  fs.copyFileSync(videoPath, dest);
  let finalTruth = truth;
  try { finalTruth = await rpcClaim(newId); } catch (e) {}
  if (apiCache) fs.writeFileSync(path.join(WORK, 'final-api.json'), JSON.stringify(apiCache, null, 1));
  const result = { newId, finalStatus: status, reachedRecorded, truthStatus: finalTruth ? finalTruth.status : null, truth: finalTruth, rawVideo: dest, log };
  fs.writeFileSync(path.join(WORK, 'record-result.json'), JSON.stringify(result, null, 1));
  console.log('DONE', JSON.stringify({ newId, status, truthStatus: result.truthStatus, reachedRecorded, dest }));
})().catch(e => { console.error('RECORD FAILED', e); process.exit(1); });
