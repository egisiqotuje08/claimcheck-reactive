# ClaimCheck Reactive

**AI fact-checking whose verdicts only count when a Reactive contract finalizes them on-chain.**

Built for the Reactive Omni Buildathon (track: Reactive Meets AI).

**Live demo:** https://claimcheck.xawd.my.id
**Repository:** https://github.com/egisiqotuje08/claimcheck-reactive

## V2 (current deployment)

V2 turns the reactive contract into a stateful two-subscription state machine:

- **Two subscriptions:** `ClaimCheckRequested` (registers the claim in an
  on-chain pending set stamped with the origin block) and `VerdictPublished`
  (finalizes via callback and clears the pending entry).
- **Timeout sweep:** every origin event sweeps the pending set; claims older
  than 150 origin blocks are expired through the callback path
  (`expireClaim` → `Expired` / InsufficientEvidence). The registry
  re-enforces a 240 s timestamp timeout, so early expiry is impossible. A
  dead agent can never leave a claim hanging.
- **Dual-model agreement:** the agent evaluates with two independent LLMs
  (glm-5.3 + opus-5.5); disagreement publishes InsufficientEvidence with
  both rationales bound into the evidence hash.
- **Debt guard:** the agent checks the reactive contract's system-contract
  debt every minute, tops up, and calls `coverDebt()` — suspended deliveries
  are dropped by the network, so debt is never allowed to accumulate.

V2 contracts: registry `0xbe94c2a29b4c32635e4e90ed07234ec62fc946db` (Base
Sepolia), reactive `0xF9389b573ae98c46C22E5362E7B67575B72447D8` (Lasna).
Live proof: claim #1 expired by sweep with the agent stopped
(`expiriesRequested = 1`), claim #9 Supported by dual-model agreement and
recorded by callback, claims #2/#4/#5/#6 recorded as InsufficientEvidence.
Tests: 16/16 Foundry (incl. fuzz, 256 runs each), ~95% line coverage on the
registry. Known failure mode, found live: unpaid reactive debt suspends and
drops deliveries (V2 claims #3/#7/#8/#10 stuck at `VerdictPublished`); the
debt guard + permissionless `coverDebt()` are the mitigation. The V1
deployment described below remains live with 5 recorded claims.

## The problem

AI fact-checkers produce opinions, but who seals them? If the same agent that
writes a verdict can also finalize it, the record is only as trustworthy as
that agent. ClaimCheck splits the two roles: an LLM agent may *publish* a
verdict, but the verdict becomes authoritative on-chain state only when an
independent Reactive contract on Lasna observes the publication event and
calls back to record it. No keeper, no multisig, no trusted relayer.

## The loop

```
User ──requestCheck(claimHash, claimUri)──▶ ClaimRegistry (Base Sepolia)
                                                │ ClaimCheckRequested
                                                ▼
                                     AI agent (off-chain, LLM)
                                     evaluates the claim, publishes
                                     verdict + confidence + evidence hash
                                                │ VerdictPublished
                                                ▼
                                     ClaimReactive (Reactive Lasna)
                                     react() validates the log:
                                     origin chain, emitter, topic0,
                                     opCode == 2, replay dedupe
                                                │ requestCallbackV_1_0
                                                ▼
                                     ClaimRegistry.recordVerdict
                                     (onlyServiceProvider + onlyCallbackSender,
                                      verdict must match the published one)
                                                │
                                                ▼
                                     Status: Recorded — final
```

The AI can publish an opinion, but the claim is **not** finalized until the
Reactive contract on Lasna observes the `VerdictPublished` event and calls back
into `recordVerdict`. A mismatched or replayed verdict is rejected on-chain:
`recordVerdict` is reachable only through the Reactive callback proxy
(`onlyServiceProvider`) from the exact authorized reactive contract
(`onlyCallbackSender`), and the callback payload must match the published
verdict, confidence, and evidence hash byte-for-byte.

Verdicts: `Supported` (1), `Refuted` (2), `InsufficientEvidence` (3), each with
a confidence in basis points and a keccak256 hash of the evidence bundle
(claim id, verdict, confidence, rationale, model, timestamp). The agent
verifies that the claim text fetched from `claimUri` hashes to the on-chain
`claimHash` before evaluating it, so the text it judges is the text that was
committed.

## Contracts (live testnet deployment)

| Contract | Chain | Address |
|---|---|---|
| ClaimRegistry | Base Sepolia (84532) | `0x40c21b81ca4e88f596e4ff2aa156a0bfe2bdd2f5` |
| ClaimReactive | Reactive Lasna (5318007) | `0x990256131a26fb677b04f76aefe58a9fa72516d9` |
| Callback proxy (Reactive) | Base Sepolia | `0x476F44b11F5C942c58f4c8E3d0300E5710743585` |

## Live evidence — three completed loops

Every claim below traversed all four stages. `callbacksRequested` on Lasna is
3 and all three claims read `status = Recorded (2)` on Base Sepolia.

| Claim | Text | Final verdict | 1 · requestCheck | 2 · VerdictPublished | 3 · react() (Lasna) | 4 · recordVerdict callback |
|---|---|---|---|---|---|---|
| #1 | “The Eiffel Tower is located in Paris, France.” | **Supported** (99.99%) | [0xe867bf49…eec6db](https://sepolia.basescan.org/tx/0xe867bf494752e2d5bba04398a9c6a00cb773ea7ea3ad832ad0ec2efd5feec6db) | [0xcbd88d82…62d9f9](https://sepolia.basescan.org/tx/0xcbd88d821033e0d577f12b19bade3a24a490cd1818ef8d5a7763d4858362d9f9) | [0x27773dea…53bb1f](https://lasna.reactscan.net/tx/0x27773deaf7430f164a03a028dd4c4a7c37b5c58b304c70cf4c0926f81753bb1f) | [0x5a571494…9f1b40](https://sepolia.basescan.org/tx/0x5a571494510e1148e48d243d9041f5298b5ce002fba5a77bc946f2599f9f1b40) |
| #2 | “The Moon is made entirely of green cheese.” | **Refuted** (100.00%) | [0xa0442c18…53cba0](https://sepolia.basescan.org/tx/0xa0442c187ce2eac8e490a8b36169c8121d6fb4241679e412fdd01fd97253cba0) | [0xede99b36…c7d8d4](https://sepolia.basescan.org/tx/0xede99b36c2b5cfef583fd52055faccbfd46858de6175048e5158c1c901c7d8d4) | [0x2a2531dd…70214c](https://lasna.reactscan.net/tx/0x2a2531dd918fc056a210036f8e04957cf7d4693d35a635b2a297cbb90670214c) | [0x6b3c079b…66b5cb](https://sepolia.basescan.org/tx/0x6b3c079bcee70d00b6d2ed9be0d1851e58d4af2ad7c8b11677fa1a040c66b5cb) |
| #3 | “Water is composed of two hydrogen atoms and one oxygen atom.” | **Supported** (100.00%) | [0xca0c3f9a…6fa46a](https://sepolia.basescan.org/tx/0xca0c3f9ae2321622b93abbc004ebd4d6fea3bf20e78aa3c68369940ff26fa46a) | [0x07d8ff85…aad61d](https://sepolia.basescan.org/tx/0x07d8ff852205923ea1a99940bd6c20a5e51cdcbb59cf2509d40ec0e338aad61d) | [0xeda43ac1…c13f3a](https://lasna.reactscan.net/tx/0xeda43ac10ecd3d4ba8b8c1c0ebb3dbaed8fd3b717fc48cd77e78cd93a2c13f3a) | [0xa6f46d41…699847](https://sepolia.basescan.org/tx/0xa6f46d4114a8d67dda5b79e9b196ed9681426d2a412c5eea81d36123e7699847) |

Explorers: Base Sepolia txs on https://sepolia.basescan.org, Lasna txs on
https://lasna.reactscan.net. The demo page shows the same four tx links per
claim, read live from chain.

Measured latencies from block timestamps (Base Sepolia + Lasna headers;
cross-chain clock skew is ±2 s):

| Claim | request → AI publish | publish → Recorded (Reactive finalization) | total |
|---|---|---|---|
| #1 | 1074 s (agent cold start) | 1 s (5 Base blocks) | 1075 s |
| #2 | 8 s | 1 s (4 Base blocks) | 9 s |
| #3 | 12 s | 1 s (5 Base blocks) | 13 s |

The Reactive leg itself finalizes in ~1–2 s; end-to-end latency is dominated
by LLM evaluation. The demo health line exposes balances and debt on both
chains so a stalled loop is visible before submitting.

### Auditing the AI judgement

For every verdict the agent persists an evidence bundle and the demo serves
it at `/evidence/<id>`:

```json
{
  "claimId": 4,
  "verdict": 1,
  "confidenceBps": 9900,
  "rationale": "…decisive facts…",
  "model": "<model id returned by the LLM endpoint>",
  "ts": "2026-12-05T16:40:00.000Z",
  "evidenceHash": "0x…",
  "claimHash": "0x…",
  "publishTx": "0x…"
}
```

Recompute `keccak256(JSON.stringify({claimId, verdict, confidenceBps,
rationale, model, ts}))` (field order as shown) and compare with the
on-chain `evidenceHash` from `getClaim(id)` — they must match. The agent
calls an OpenAI-compatible endpoint (`LLM_URL`/`LLM_MODEL`); the concrete
model id that produced each verdict is recorded in its bundle. Claims #1–#3
predate bundle persistence: their hashes are commitments only, and bundle
exposure applies from the next claim onward.

Deployment provenance: contracts were deployed with `deploy.sh` from this
repository (master). Contract logic is unchanged since deployment; the only
later contract-source edit is an explanatory comment on the LOG2 guard.
Verify with `git log -- src/` after pulling.

## How Reactive is used

- **Subscription:** `ClaimReactive.setRegistry` calls
  `SYSTEM.subscribe(84532, registry, VERDICT_TOPIC0, REACTIVE_IGNORE ×3)` —
  the reactive contract is woken by the system contract for every
  `VerdictPublished` log on Base Sepolia, not by any off-chain poller.
- **Validation in `react()`:** origin chain id, emitter address, topic0, and
  `opCode == 2` (LOG2) are re-checked; foreign logs return silently (a revert
  would still be billed); claim ids are deduplicated via `processed[id]`;
  verdict/confidence ranges are re-validated before any callback is spent.
- **Callback:** `SYSTEM.requestCallbackV_1_0` targets
  `ClaimRegistry.recordVerdict` on Base Sepolia with a 300k gas limit. The
  proxy injects the reactive contract's address into the payload, and the
  registry accepts it only if it equals the immutable authorized sender.
- **Debt handling:** both contracts expose `coverDebt()` so anyone can settle
  Reactive/callback debt and keep deliveries flowing.

## Run it

```bash
# tests (Foundry) — 9 tests incl. full loop with mocked system/proxy
forge test

# deploy (needs testnet ETH on Base Sepolia + lREACT on Lasna)
bash deploy.sh   # 1) ClaimReactive on Lasna  2) ClaimRegistry on Base Sepolia
                 # 3) setRegistry() subscribes the reactive contract

# agent + demo (Node 22)
npm install
REGISTRY_ADDR=0x40c21b81ca4e88f596e4ff2aa156a0bfe2bdd2f5 REACTIVE_ADDR=0x990256131a26fb677b04f76aefe58a9fa72516d9 START_BLOCK=<deploy block> node agent/agent.mjs
REGISTRY_ADDR=0x40c21b81ca4e88f596e4ff2aa156a0bfe2bdd2f5 REACTIVE_ADDR=0x990256131a26fb677b04f76aefe58a9fa72516d9 PUBLIC_BASE=https://your-host node web/server.mjs
```

Environment:

| Variable | Used by | Meaning |
|---|---|---|
| `REGISTRY_ADDR` | agent, web | ClaimRegistry address (Base Sepolia) |
| `REACTIVE_ADDR` | web | ClaimReactive address (Lasna) |
| `START_BLOCK` / `LASNA_START_BLOCK` | agent, web | First block scanned for events |
| `BASE_SEPOLIA_RPC` / `LASNA_RPC` | agent, web | RPC endpoints (public defaults built in) |
| `LLM_URL` / `LLM_MODEL` | agent | OpenAI-compatible chat-completions endpoint + model |
| `PRIVATE_KEY` | agent, web | Signer key (preferred). Falls back to `testnet-wallet.txt` outside the repo |
| `DEMO_PRIVATE_KEY` | web | Dedicated demo key for `requestCheck` only — keep separate from the agent key so a demo-key compromise cannot publish verdicts |
| `REACTIVE_ADDR` | agent | Enables the Lasna debt guard (top-up + `coverDebt()`) |
| `DEBT_CHECK_MS` / `REACTIVE_TARGET_LREACT` | agent | Debt-guard interval (default 60 s) and reactive balance target (default 0.05) |
| `PUBLIC_BASE` | web | Public base URL used to build `claimUri`s |
| `PORT` | web | Demo HTTP port (default 18094) |

The agent and demo server sign with the operator's testnet key: set
`PRIVATE_KEY` in the environment, or keep `testnet-wallet.txt`
(`private_key=...`) two directories above `agent/`/`web/` — outside the repo
and covered by `.gitignore`. **Never commit the key file.** The registry's
`agent` address must match that key. Testnet gas: Base Sepolia ETH from any
faucet; lREACT by sending Sepolia ETH to the Reactive faucet
`0x9b9BB25f1A81078C544C829c5EB7822d747Cf434` (1 ETH → 100 lREACT).

### Operations runbook — keep the loop live

The Lasna system contract suspends deliveries to a reactive contract with
unpaid debt (`IPayable.debt`), and `coverDebt()` pays that debt from the
reactive contract's own balance. The agent's debt guard handles this
automatically when `REACTIVE_ADDR` is set; manually:

```bash
LASNA_RPC=https://lasna-rpc.rnk.dev/
REACTIVE=0x990256131a26fb677b04f76aefe58a9fa72516d9
SYSTEM=0x8888888888888888888888888888888888888888

cast call $SYSTEM "debt(address)(uint256)" $REACTIVE --rpc-url $LASNA_RPC   # must be 0
cast balance $REACTIVE --rpc-url $LASNA_RPC                                  # keep >= 0.05 lREACT (~3 loops; 0.2 for a judging window)
cast send $REACTIVE --value 0.2ether --rpc-url $LASNA_RPC --private-key $PRIVATE_KEY
cast send $REACTIVE "coverDebt()" --rpc-url $LASNA_RPC --private-key $PRIVATE_KEY
cast call $SYSTEM "debt(address)(uint256)" $REACTIVE --rpc-url $LASNA_RPC   # verify 0
```

On Base Sepolia, keep `ClaimRegistry` funded with testnet ETH for callback
fees (`cast balance 0x40c21b81ca4e88f596e4ff2aa156a0bfe2bdd2f5`); the callback
proxy's `debt(registry)` must likewise stay 0. The demo page auto-refreshes
every 8 s and labels each claim's current loop stage, so a fresh submission
can be watched closing end-to-end without manual reloads.

## Security properties

- The AI agent cannot finalize its own verdict: `publishVerdict` only moves a
  claim to `VerdictPublished`; finalization requires the Lasna callback path.
- Direct calls to `recordVerdict` revert (`onlyServiceProvider`); forged
  reactive addresses revert (`onlyCallbackSender`); mismatched verdict,
  confidence, or evidence hash reverts. All three are covered by tests.
- Replayed `VerdictPublished` logs cannot double-finalize: `processed[id]`
  dedupe on Lasna plus the `VerdictPublished` status gate on Base Sepolia.
- Only the configured `agent` address can publish verdicts; anyone can
  request a check and anyone can `coverDebt()`.

## Trust model & operations

- **What the agent is trusted for:** the *content* of its verdict (it is the
  configured `agent` address). ClaimCheck does not claim the LLM is
  infallible — it claims the LLM cannot seal its own opinion. Keys are
  separated by role: the agent key can only `publishVerdict`; the demo
  server signs `requestCheck` with a dedicated `DEMO_PRIVATE_KEY` (the
  request path is permissionless, so the demo key needs no privilege). The
  three seeded claims were requested from the operator wallet before this
  split; new demo claims use the demo key.
- **What Reactive guarantees:** finalization integrity. A verdict becomes
  `Recorded` only if the Lasna contract observed the exact
  `VerdictPublished` log and the callback payload matches it byte-for-byte.
  Anyone can verify the four transactions per claim in the evidence table
  above; no step requires trusting the operator's server.
- **What anyone can do:** request a check, read every claim and verdict,
  settle debt via `coverDebt()` on either contract.
- **Keeping the loop live:** the reactive contract pays Lasna delivery fees
  from its own balance (~0.015 lREACT per loop at current Lasna gas prices)
  and the registry pays callback fees from its Base Sepolia balance. Fund
  `ClaimReactive` with lREACT and call `coverDebt()` if
  `system.debt(reactive)` is non-zero; fund `ClaimRegistry` with Base Sepolia
  ETH likewise. Measured finalization latency after publication: ~1–2 s
  (4–5 Base blocks); agent evaluation latency: seconds once warm.

## Failure modes & recovery

- **Agent down / LLM error:** the claim stays `Requested`; the agent retries
  on its next poll (failed claims are un-marked). No funds move and no
  verdict is half-recorded. Restart the agent and the claim completes.
- **Lasna debt suspension:** if `ClaimReactive` cannot pay delivery fees, the
  system contract accrues `debt(reactive)` and deliveries pause. The agent's
  debt guard tops up and calls `coverDebt()` automatically; the runbook
  above does it manually. The claim remains `VerdictPublished` meanwhile —
  visible on the demo health line — and finalizes once debt clears, because
  the subscription stays registered and `processed[id]` is only set when
  `react()` actually executes.
- **Callback delivery failure:** the callback gas limit (300k) is ~3.6× the
  observed `recordVerdict` cost (~82k), and the payload is validated before
  the callback is requested, so the realistic failure mode is debt, handled
  above. A permanently undeliverable callback would leave the claim at
  `VerdictPublished` (never falsely `Recorded`): the registry's status gate
  and the Lasna dedupe make double-finalization impossible, and recovery is
  a fresh `requestCheck` for the same claim text. Finalization integrity is
  never traded for liveness.
- **Replayed or forged logs:** ignored on Lasna (chain/emitter/topic/LOG2/
  dedupe checks) and rejected on Base Sepolia (`onlyServiceProvider`,
  `onlyCallbackSender`, exact-match require). Covered by tests.

## Roadmap

- **Multi-agent quorum:** several independent agents publish verdicts; the
  reactive contract finalizes only on a quorum (e.g. 2-of-3 agreeing
  verdicts), removing single-agent trust in verdict content.
- **Evidence availability:** pin bundles to content-addressed storage and
  reference the CID from `claimUri`.
- **Mainnet:** same contracts on Base mainnet + Reactive mainnet once
  available; per-claim fees via `requestCheck` value.

## Layout

- `src/ClaimRegistry.sol` — origin + callback contract (Base Sepolia)
- `src/ClaimReactive.sol` — reactive contract (Lasna)
- `test/ClaimCheck.t.sol` — 9 tests incl. full loop with mocked system/proxy
- `agent/agent.mjs` — LLM evaluation agent (OpenAI-compatible endpoint)
- `web/` — demo server + page with live loop evidence (tx links per stage)

MIT licensed.
