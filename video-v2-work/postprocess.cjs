// Post-process raw Playwright webm -> final H.264 mp4 (1280x720, 30fps).
// Segment-budget edit: title trimmed, waits compressed, tour lightly sped,
// so total lands ~80-88s. Reads marks from record-result.json or record2.log.
const fs = require('fs');
const { execFileSync } = require('child_process');
const path = require('path');

const WORK = '/home/hatch/workspace/reactive-omni/claimcheck/video-v2-work';
const OUTDIR = '/home/hatch/workspace/reactive-omni/claimcheck';
const raw = path.join(WORK, 'raw/claimcheck-v2-raw.webm');

function loadMarks() {
  const rj = path.join(WORK, 'record-result.json');
  if (fs.existsSync(rj)) {
    const r = JSON.parse(fs.readFileSync(rj, 'utf8'));
    return { log: r.log, meta: r };
  }
  const lines = fs.readFileSync(path.join(WORK, 'record2.log'), 'utf8').split('\n');
  const log = [];
  for (const ln of lines) {
    const m = ln.match(/^\[([\d.]+)s\] (\S+) (\{.*\})$/);
    if (m) { try { log.push({ t: parseFloat(m[1]), name: m[2], ...JSON.parse(m[3]) }); } catch {} }
  }
  return { log, meta: { newId: 13, finalStatus: 'VerdictPublished', truthStatus: 'VerdictPublished', reachedRecorded: false } };
}
const { log, meta } = loadMarks();
const at = (name) => { const e = log.find(x => x.name === name); return e ? e.t : null; };
const capAt = (re) => { const e = log.find(x => x.name === 'caption' && re.test(x.text || '')); return e ? e.t : null; };

function probeDur(file) {
  try {
    const out = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], { encoding: 'utf8' });
    const v = parseFloat(out.trim());
    if (v > 0) return v;
  } catch {}
  try {
    const out = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=duration', '-of', 'csv=p=0', file], { encoding: 'utf8' });
    const v = parseFloat(out.trim());
    if (v > 0) return v;
  } catch {}
  return (at('closing') || 363) + 3;
}
const dur = probeDur(raw);
console.log('raw duration:', dur.toFixed(1) + 's', 'meta:', JSON.stringify({ newId: meta.newId, finalStatus: meta.finalStatus, truthStatus: meta.truthStatus, reachedRecorded: meta.reachedRecorded }));

const tGoto = at('goto_demo');
const tLoaded = at('claims_loaded');
const tStage1 = capAt(/requestCheck on Base Sepolia/);
const tSubmit = at('submit_clicked');
const tStage2 = capAt(/tracks the pending claim/);
const tStage3 = capAt(/Dual-LLM agent publishes/);
const tStage4 = capAt(/Reactive callback finalizes on-chain$/);
const tWaitDone = at('wait_done');
console.log({ tGoto, tLoaded, tStage1, tSubmit, tStage2, tStage3, tStage4, tWaitDone });

// Segment budgets (seconds of output)
const segs = [];
function seg(from, to, budget, label) {
  if (from == null || to == null || to <= from) return;
  const speed = Math.max(1, (to - from) / budget);
  segs.push({ from, to, speed, label, budget: (to - from) / speed });
}
seg(0, 6, 6, 'title');
seg(tGoto, tLoaded, 2.5, 'load');
seg(tLoaded, tStage1, 15, 'tour');
seg(tStage1, tStage2, 12, 'typing-submit');
seg(tStage2, tStage3, 7, 'wait-agent');
seg(tStage3, (tStage4 != null ? tStage4 + 8 : null), 10, 'verdict');
seg((tStage4 != null ? tStage4 + 8 : null), tWaitDone, 6, 'callback-tail');
seg(tWaitDone, dur, 28, 'finale');
const outEst = segs.reduce((s, x) => s + x.budget, 0);
console.log('segments:', segs.map(s => `${s.label}[${s.from.toFixed(1)}-${s.to.toFixed(1)} @${s.speed.toFixed(2)}x=${s.budget.toFixed(1)}s]`).join(' '), 'est', outEst.toFixed(1) + 's');

const n = segs.length;
let filter = `[0:v]split=${n}${segs.map((_, i) => `[s${i}]`).join('')};`;
segs.forEach((s, i) => { filter += `[s${i}]trim=${s.from.toFixed(2)}:${s.to.toFixed(2)},setpts=(PTS-STARTPTS)/${s.speed.toFixed(3)}[v${i}];`; });
filter += segs.map((_, i) => `[v${i}]`).join('') + `concat=n=${n}:v=1:a=0,fps=30,format=yuv420p[v]`;

const outMp4 = path.join(OUTDIR, 'claimcheck-demo-v2.mp4');
const args = ['-y', '-i', raw, '-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000',
  '-filter_complex', filter, '-map', '[v]', '-map', '1:a',
  '-c:v', 'libx264', '-preset', 'medium', '-crf', '24', '-profile:v', 'high',
  '-c:a', 'aac', '-b:a', '64k', '-shortest', '-movflags', '+faststart', outMp4];
console.log('ffmpeg', args.join(' '));
execFileSync('ffmpeg', args, { stdio: 'inherit' });
const finalDur = probeDur(outMp4);
const sizeMB = fs.statSync(outMp4).size / 1048576;
console.log(`FINAL ${outMp4} dur=${finalDur.toFixed(1)}s size=${sizeMB.toFixed(2)}MB`);

const thumb = path.join(OUTDIR, 'claimcheck-thumb-v2.png');
execFileSync('ffmpeg', ['-y', '-ss', '2.5', '-i', outMp4, '-frames:v', '1', thumb], { stdio: 'inherit' });
console.log(`THUMB ${thumb}`);
fs.writeFileSync(path.join(WORK, 'postprocess-result.json'), JSON.stringify({ rawDur: dur, finalDur, sizeMB, segs, meta: { newId: meta.newId, finalStatus: meta.finalStatus, truthStatus: meta.truthStatus, reachedRecorded: meta.reachedRecorded } }, null, 1));
