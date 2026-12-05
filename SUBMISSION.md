# DoraHacks Submission — ClaimCheck Reactive (paste-ready)

## Project name

ClaimCheck Reactive

## Tagline

AI fact-checking whose verdicts only count when a Reactive contract finalizes them on-chain — and whose silence can never leave a claim hanging.

## Track

Reactive Meets AI (Reactive Omni Buildathon)

## Description

AI fact-checkers produce opinions — but who seals them? If the same agent that
writes a verdict can also finalize it, the record is only as trustworthy as
that agent. ClaimCheck splits the two roles with Reactive Network: an LLM
agent may *publish* a verdict, but the verdict becomes authoritative on-chain
state only when an independent Reactive contract on Lasna observes the
publication event and calls back to record it. No keeper, no multisig, no
trusted relayer.

**How it works**

1. Anyone calls `ClaimRegistry.requestCheck(claimHash, claimUri)` on Base
   Sepolia. The claim text is committed by its keccak256 hash.
2. `ClaimReactive` on Reactive Lasna is subscribed to `ClaimCheckRequested`
   and registers the claim in its on-chain pending set, stamped with the
   origin block.
3. An off-chain agent fetches the claim text, verifies it hashes to the
   on-chain commitment, and evaluates it with **two independent LLMs**
   (glm-5.3 and opus-5.5). Both must agree on Supported/Refuted before that
   verdict is published; disagreement or abstention publishes
   `InsufficientEvidence` with both rationales bound into the evidence hash.
   The claim is now `VerdictPublished` — an opinion, not a final record.
4. `ClaimReactive` is also subscribed to `VerdictPublished`. Its `react()`
   re-validates every log (origin chain, emitter, topic0, LOG shape, replay
   dedupe, value ranges), clears the claim from the pending set, and requests
   a callback via `requestCallbackV_1_0`.
5. The Reactive callback proxy delivers `recordVerdict` on Base Sepolia. It
   is guarded by `onlyServiceProvider` + `onlyCallbackSender` and requires
   the callback payload to match the published verdict byte-for-byte. Only
   then does the claim become `Recorded` — final.
6. **Liveness guarantee:** every origin event also runs a bounded timeout
   sweep in `react()`. A claim pending longer than 150 origin blocks is
   expired through the same callback path (`expireClaim`), finalizing it as
   `InsufficientEvidence`. The registry re-enforces the timeout against its
   own on-chain request timestamp (240 s), so the reactive contract cannot
   expire a claim early. A dead or silent AI agent can never leave a claim
   hanging — chain activity itself is the clock, no keeper needed.

The agent structurally cannot finalize its own verdict: direct calls to
`recordVerdict` revert, forged reactive addresses revert, mismatched verdicts
revert, and replays are deduplicated on both chains. Every verdict's evidence
bundle is served by the demo so anyone can recompute the on-chain
`evidenceHash` and audit both models' rationales.

**Why Reactive is load-bearing:** remove the Lasna contract and no claim can
ever reach `Recorded` or `Expired` — finalization *is* the Reactive
callback. The contract is a stateful two-subscription state machine
(pending-set tracking + verdict finalization + timeout sweep), built on real
Reactive primitives (`SYSTEM.subscribe`, `react()`,
`requestCallbackV_1_0`), with debt handling (`coverDebt()` + an agent-side
debt guard that tops up and settles every minute) keeping deliveries live.

**Proven live (V2):** claims #1 (timeout-expired by Reactive sweep after the
agent was deliberately stopped), #2, #4, #5, #6 (InsufficientEvidence —
dual-model abstention on unverifiable claims), and #9 (Supported — both
models agreed) are finalized on-chain. `expiriesRequested = 1`,
`callbacksRequested = 5`, `claimsTracked ≥ 5`. Measured Reactive
finalization latency after publication is ~1–2 seconds. An honest failure
mode we hit and fixed during the buildathon: when the reactive contract's
system-contract debt went unpaid, deliveries were suspended and dropped
(claims #3, #7, #8, #10 remain `VerdictPublished`); the agent now runs a
debt guard that tops up and settles debt every minute, and `coverDebt()` is
permissionless.

**Tests:** 16 Foundry tests pass (9 unit + 7 V2 including timeout-loop,
early-expiry rejection, sweep safety, and 2 fuzz tests at 256 runs each);
line coverage 96.67% on `ClaimReactive`, 95.24% on `ClaimRegistry`.

## Contracts (V2)

- ClaimRegistry (Base Sepolia, 84532): `0xbe94c2a29b4c32635e4e90ed07234ec62fc946db`
- ClaimReactive (Reactive Lasna, 5318007): `0xF9389b573ae98c46C22E5362E7B67575B72447D8`
- Callback proxy (Base Sepolia): `0x476F44b11F5C942c58f4c8E3d0300E5710743585`
- Demo: https://claimcheck.xawd.my.id — submit a claim and watch the loop.

## Evidence (V2, all receipts 0x1)

| Claim | Outcome | Request tx | Publish tx | Callback tx |
|---|---|---|---|---|
| #1 lighthouse green-flash (agent stopped) | **Expired** by Reactive timeout sweep | `0xc8e7d995e6acd7de2902e3b3f7ad09211b3a4e430e2bee1cbb16a162bfa5622f` | — (no agent) | `0xd23dd6e3d7bfd8a68828e66c5c29b05aa4154223eb1ad8b608e6042d45fd839c` |
| #2 Great Wall from Moon | Recorded · InsufficientEvidence 8500 | `0xc9fb92557f63d877a671f5c98963384829483e0ddd9897e9f5800a7609b7b3be` | `0x96bb38879f3d2326236b8ebcddf9a4a04d8af1ac8852cd3412178b639feb885c` | `0x12c6825d922f270d1f7f64b52333d15cc8f2d56d5bf08381a084e99a8c9d9224` |
| #9 Humans landed on the Moon | Recorded · Supported 8500 | `0x2a1cea9fa664b3400fdde961106b6e36c94e1b0e8609337fe572b8bc5cd5d2ba` | `0xeaf607081e633d40af9051634bf13a523608ec75ebb150e669a5f24f3e99f973` | `0x1b3fc22cae17f82808c193cfbddfeed9c151c560361ed5fbb5b9d6db5bfe9c75` |
| #5 Gold symbol Au | Recorded · InsufficientEvidence 8500 | `0x489d0aa8f830da9f6ea594d52353c264b2eaad2875cf6904e6a2669b7137048c` | `0xce9acfe9aa371e726ceb4f9734804d44f0a38bfacd33945a9e1ff15785ca923b` | `0x61900b21aca238b127ee191a642ecacfc373c9cfed10f163311a028fdcea1e3f` |

V1 (single-subscription) deployment with 5 fully-recorded claims remains
live for reference: registry `0x40c21b81ca4e88f596e4ff2aa156a0bfe2bdd2f5`,
reactive `0x990256131a26fb677b04f76aefe58a9fa72516d9`, `callbacksRequested = 5`.

## Video

`claimcheck-demo.mp4` (70 s) shows a live submission finalized by Reactive
callback on the V1 deployment; the V2 demo at the same URL shows the
two-subscription state machine, the Expired state, and dual-model votes.

## Tech

Solidity 0.8.29 (Foundry), reactive-lib-omni (`AbstractReactive`,
`AbstractCallback`), Node.js agent (ethers v6) with dual-LLM agreement
(glm-5.3 + opus-5.5), debt guard, and a dependency-light demo server.
