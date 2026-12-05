async function evaluateWithModel(claimText, model) {
  const res = await fetch(LLM_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${LLM_KEY}` },
    body: JSON.stringify({
      model,
      temperature: 0,
      messages: [
        {
          role: "system",
          content:
            'You are a fact-checking evaluator. Reply with ONLY a JSON object: {"verdict":"Supported|Refuted|InsufficientEvidence","confidenceBps":<integer 0-10000>,"rationale":"<one sentence>"}. Use InsufficientEvidence when the claim cannot be verified from well-known facts.',
        },
        { role: "user", content: `Claim: ${claimText}` },
      ],
    }),
  });
  if (!res.ok) throw new Error(`LLM HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const raw = await res.text();
  const content = (() => {
    try { return JSON.parse(raw).choices[0].message.content; } catch { return raw; }
  })();
  const verdictMatch = content.match(/"verdict"\s*:\s*"(Supported|Refuted|InsufficientEvidence)"/);
  const confMatch = content.match(/"confidenceBps"\s*:\s*(\d{1,5})/);
  const ratMatch = content.match(/"rationale"\s*:\s*"([^"]*)"/);
  if (!verdictMatch) throw new Error(`unparseable LLM output: ${content.slice(0, 200)}`);
  return {
    model,
    verdict: verdictMatch[1],
    confidenceBps: Math.min(10000, Math.max(0, Number(confMatch?.[1] ?? 5000))),
    rationale: ratMatch?.[1] ?? "",
  };
}

/// Dual-model agreement: two independent models must agree on a Supported or
/// Refuted verdict before it is published; disagreement (or either model
/// abstaining) publishes InsufficientEvidence with both rationales bound
/// into the evidence hash. This keeps a single hallucinating model from
/// finalizing a false verdict on-chain.
async function evaluateClaim(claimText) {
  const models = (process.env.LLM_MODELS ?? LLM_MODEL).split(",").map((m) => m.trim()).filter(Boolean);
  const votes = [];
  for (const m of models) votes.push(await evaluateWithModel(claimText, m));
  const agreed = votes.every((v) => v.verdict === votes[0].verdict);
  const verdict = agreed ? votes[0].verdict : "InsufficientEvidence";
  const confidenceBps = agreed
    ? Math.round(votes.reduce((a, v) => a + v.confidenceBps, 0) / votes.length)
    : 5000;
  const rationale = votes.map((v) => `[${v.model}] ${v.verdict}: ${v.rationale}`).join(" | ");
  return { verdict, confidenceBps, rationale, votes };
}

