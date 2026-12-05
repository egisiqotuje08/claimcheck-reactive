import { readFileSync, writeFileSync } from "node:fs";
const p = "/home/agentuser/ro/claimcheck/agent/agent.mjs";
let s = readFileSync(p, "utf8");
const old = [
  '  const data = await res.json();',
  '  const content = data.choices?.[0]?.message?.content || "";'
].join("\n");
if (!s.includes(old)) { console.error("anchor missing"); process.exit(1); }
const neu = [
  '  const raw = await res.text();',
  '  let data = {}; try { data = JSON.parse(raw); } catch { const m0 = raw.match(/\\{[\\s\\S]*\\}/); if (m0) { try { data = JSON.parse(m0[0]); } catch {} } }',
  '  let content = data.choices?.[0]?.message?.content || "";',
  '  if (!content) { const cm0 = raw.match(/"content"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"/); if (cm0) { try { content = JSON.parse("\\"" + cm0[1] + "\\""); } catch { content = cm0[1]; } } }'
].join("\n");
s = s.replace(old, neu);
writeFileSync(p, s);
console.log("patched ok");
