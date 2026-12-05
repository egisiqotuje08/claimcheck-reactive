import pathlib

p = pathlib.Path.home() / "ro/claimcheck/agent/agent.mjs"
s = p.read_text()
start = s.index("async function evaluateClaim")
end = s.index("async function handleClaim")
new = pathlib.Path("/tmp/evaluate-dual.js").read_text()
s = s[:start] + new + s[end:]
p.write_text(s)
print("dual-model patch ok")

html = pathlib.Path.home() / "ro/claimcheck/web/index.html"
h = html.read_text()
h = h.replace(
    '["Requested", "VerdictPublished", "Recorded"]',
    '["Requested", "VerdictPublished", "Recorded", "Expired"]',
)
html.write_text(h)
print("expired status ok:", '"Expired"' in h)
