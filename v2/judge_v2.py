import urllib.request, json, os

key = ""
for line in open(os.path.expanduser("~/ro/agent-llm.env")):
    if line.startswith("LLM_KEY="):
        key = line.split("=", 1)[1].strip().strip('"')

prompt = """You are an independent hackathon judge for the Reactive Network buildathon. Score this entry 0-10 (one decimal) per rubric, strict but fair, then weighted total.

ENTRY: ClaimCheck Reactive V2 - autonomous on-chain fact-checking finalized by Reactive callbacks.
- ClaimRegistry (Base Sepolia) 0xbe94c2a29b4c32635e4e90ed07234ec62fc946db: requestCheck(claimHash, claimUri); agent publishVerdict (Supported/Refuted/InsufficientEvidence + confidence bps + evidence hash); recordVerdict only via Reactive proxy + authorized reactive sender + payload must match published verdict; expireClaim (callback-only) finalizes unanswered claims as InsufficientEvidence after an on-chain 240s timeout re-enforced in the registry.
- ClaimReactive (Lasna) 0xF9389b573ae98c46C22E5362E7B67575B72447D8: STATEFUL two-subscription machine. Subscribes ClaimCheckRequested (registers pending claim stamped with origin block) and VerdictPublished (validates chain/emitter/topic/opcode/ranges, dedupes, clears pending, requestCallbackV_1_0). Every origin event runs a bounded timeout sweep (max 8): pending claims older than 150 origin blocks get expireClaim callbacks. Chain activity is the clock; no keeper.
- Agent: dual-LLM agreement (glm-5.3 + opus-5.5 must agree for Supported/Refuted; disagreement publishes InsufficientEvidence with both rationales in evidence hash), claim-text hash verification against on-chain commitment, and a debt guard that every minute checks system-contract debt, tops up, and calls coverDebt.
EVIDENCE (verified on-chain):
- Claim #1 Expired by Reactive sweep with agent deliberately stopped (requested t, expired t+344s; expiriesRequested=1).
- Claim #9 Supported (dual-model agreement) Recorded via callback; claims #2/#4/#5/#6 Recorded InsufficientEvidence (correct abstention); callbacksRequested=5, claimsTracked>=5; finalization ~1-2s after publication.
- forge test 16/16 pass incl. 2 fuzz tests (256 runs), timeout full-loop, early-expiry rejection, sweep safety; ~95% line coverage on registry.
- Honest failure mode found live: unpaid reactive debt suspends+drops deliveries (4 claims stuck VerdictPublished); mitigation shipped (debt guard top-up+cover, permissionless coverDebt).
- Live demo https://claimcheck.xawd.my.id (submit a claim, watch loop incl. Expired state); 70s video of V1 loop; README+SUBMISSION document addresses, evidence txs, trust model, failure modes, runbook. V1 deployment also live with 5 recorded claims.
RUBRIC (weights): Reactive usage depth 30%, end-to-end completeness 25%, code quality/tests 20%, demo/UX 15%, documentation 10%.
Answer strict JSON: {"reactive":x,"completeness":x,"code":x,"demo":x,"docs":x,"total":x,"rationale":"<=600 chars"}"""

body = json.dumps({
    "model": "infinall/glm-5.3",
    "messages": [{"role": "user", "content": prompt}],
    "temperature": 0,
    "max_tokens": 700,
}).encode()
req = urllib.request.Request(
    "http://127.0.0.1:20127/v1/chat/completions",
    data=body,
    headers={"Content-Type": "application/json", "Authorization": "Bearer " + key},
)
raw = urllib.request.urlopen(req, timeout=240).read().decode()
print(raw[:1600])
