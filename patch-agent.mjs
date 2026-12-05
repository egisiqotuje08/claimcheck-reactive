import { readFileSync, writeFileSync } from "node:fs";
const p = "/home/agentuser/ro/claimcheck/agent/agent.mjs";
let s = readFileSync(p, "utf8");
const i = s.indexOf('const vm = content.match');
const j = s.indexOf("const verdict = VERDICT[parsed.verdict];");
if (i < 0 || j < 0) { console.error("anchors missing", i, j); process.exit(1); }
const block = [
  '  const vm = content.match(/"verdict"\\s*:\\s*"(\\w+)"/);',
  '  const cm = content.match(/"confidence_bps"\\s*:\\s*(\\d+)/);',
  '  const rm = content.match(/"rationale"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"/);',
  '  if (!vm || !cm) throw new Error("unparseable LLM output: " + content.slice(0, 160));',
  '  const parsed = { verdict: vm[1], confidence_bps: Number(cm[1]), rationale: rm ? rm[1] : "" };',
  ""
].join("\n");
s = s.slice(0, i) + block + s.slice(j);
writeFileSync(p, s);
console.log("patched ok");
