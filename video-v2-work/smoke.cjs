// Smoke test: proxy-aware Chromium load of the live demo (no claim submission).
const { chromium } = require('/home/hatch/workspace/pwtest-copy/node_modules/playwright-core');
(async () => {
  const proxyEnv = process.env.https_proxy || process.env.HTTPS_PROXY || '';
  let proxyOpt;
  if (proxyEnv) {
    const u = new URL(proxyEnv);
    proxyOpt = { server: `${u.protocol}//${u.host}` };
    if (u.username) proxyOpt.username = decodeURIComponent(u.username);
    if (u.password) proxyOpt.password = decodeURIComponent(u.password);
  }
  console.log('proxy:', proxyOpt ? proxyOpt.server : '(none)');
  const b = await chromium.launch({
    executablePath: '/home/hatch/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome',
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
    ...(proxyOpt ? { proxy: proxyOpt } : {}),
  });
  const ctx = await b.newContext({ viewport: { width: 1280, height: 720 }, colorScheme: 'dark' });
  const p = await ctx.newPage();
  const t0 = Date.now();
  await p.goto('https://claimcheck.xawd.my.id', { waitUntil: 'domcontentloaded', timeout: 90000 });
  console.log('domcontentloaded in', ((Date.now() - t0) / 1000).toFixed(1) + 's');
  await p.waitForFunction(() => document.querySelectorAll('#list .card').length >= 3, null, { timeout: 240000 });
  console.log('cards loaded in', ((Date.now() - t0) / 1000).toFixed(1) + 's');
  const info = await p.evaluate(() => {
    const cards = [...document.querySelectorAll('#list .card')];
    return {
      count: cards.length,
      health: cards[0] ? cards[0].textContent.replace(/\s+/g, ' ').slice(0, 260) : '',
      claims: cards.map(c => {
        const m = c.textContent.match(/claim #(\d+) ·/);
        if (!m) return '(health/other)';
        const s = /finalized by Reactive callback/.test(c.textContent) ? 'Recorded' : (/Expired/.test(c.textContent) ? 'Expired' : (/VerdictPublished/.test(c.textContent) ? 'VerdictPublished' : 'Requested'));
        const v = (c.querySelector('.badge') || {}).textContent || '';
        return '#' + m[1] + ' ' + s + ' ' + v;
      }),
    };
  });
  console.log(JSON.stringify(info, null, 1));
  await p.screenshot({ path: '/home/hatch/workspace/reactive-omni/claimcheck/video-v2-work/frames/smoke-top.png' });
  await p.evaluate(() => { const cards = [...document.querySelectorAll('#list .card')]; const c = cards.find(x => /claim #1 ·/.test(x.textContent)); if (c) c.scrollIntoView({ block: 'center' }); });
  await p.waitForTimeout(800);
  await p.screenshot({ path: '/home/hatch/workspace/reactive-omni/claimcheck/video-v2-work/frames/smoke-claim1.png' });
  await b.close();
  console.log('SMOKE OK');
})().catch(e => { console.error('SMOKE FAIL', e.message); process.exit(1); });
