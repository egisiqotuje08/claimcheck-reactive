# ClaimCheck Reactive

**AI fact-checking whose verdicts only count when a Reactive contract finalizes them on-chain.**

Built for the Reactive Omni Buildathon (track: Reactive Meets AI).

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
into `recordVerdict`. A mismatched or replayed verdict is rejected on-chain.

Verdicts: `Supported` (1), `Refuted` (2), `InsufficientEvidence` (3), each with
a confidence in basis points and a keccak256 hash of the evidence bundle
(claim, verdict, rationale, model, timestamp).

## Contracts

| Contract | Chain | Address |
|---|---|---|
| ClaimRegistry | Base Sepolia (84532) | _see deployments.json_ |
| ClaimReactive | Reactive Lasna (5318007) | _see deployments.json_ |
| Callback proxy (Reactive) | Base Sepolia | `0x476F44b11F5C942c58f4c8E3d0300E5710743585` |

## Run it

```bash
# tests (Foundry)
forge test

# deploy (needs testnet ETH on Sepolia/Base Sepolia + lREACT on Lasna)
bash deploy.sh

# agent + demo (Node 22)
npm install
REGISTRY_ADDR=0x... START_BLOCK=<deploy block> node agent/agent.mjs
REGISTRY_ADDR=0x... REACTIVE_ADDR=0x... PUBLIC_BASE=https://your-host node web/server.mjs
```

Testnet gas: Sepolia ETH from any faucet; lREACT by sending Sepolia ETH to the
Reactive faucet `0x9b9BB25f1A81078C544C829c5EB7822d747Cf434` (1 ETH → 100 lREACT).

## Why Reactive

Fact-checking needs an independent finalization step: the agent that produces a
verdict should not be the one that seals it. Reactive Network gives that seal
as an autonomous, event-driven callback — no keeper, no multisig, no trusted
relayer. The registry trusts only the Reactive callback proxy and the exact
reactive contract address; everything else is rejected.

## Layout

- `src/ClaimRegistry.sol` — origin + callback contract (Base Sepolia)
- `src/ClaimReactive.sol` — reactive contract (Lasna)
- `test/ClaimCheck.t.sol` — 9 tests incl. full loop with mocked system/proxy
- `agent/agent.mjs` — LLM evaluation agent (OpenAI-compatible endpoint)
- `web/` — demo server + page with live loop evidence (tx links per stage)

MIT licensed.
