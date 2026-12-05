#!/usr/bin/env bash
# ClaimCheck deploy pipeline. Run on VPS from ~/ro/claimcheck.
# Reads the testnet key from ~/ro/testnet-wallet.txt (never printed).
set -euo pipefail
export PATH="$HOME/.foundry/bin:$PATH"
cd "$HOME/ro/claimcheck"

PK=$(grep -o 'private_key=[0-9a-fA-Fx]*' "$HOME/ro/testnet-wallet.txt" | cut -d= -f2)
export PRIVATE_KEY="$PK"
ADDR=$(cast wallet address --private-key "$PK")
export AGENT_ADDR="$ADDR"
BASE_RPC="https://sepolia.base.org"
SEPOLIA_RPC="https://ethereum-sepolia-rpc.publicnode.com"
LASNA_RPC="https://lasna-rpc.rnk.dev/"
PROXY="0x476F44b11F5C942c58f4c8E3d0300E5710743585"
FAUCET_SEPOLIA="0x9b9BB25f1A81078C544C829c5EB7822d747Cf434"
FAUCET_BASE="0x2afaFD298b23b62760711756088F75B7409f5967"

bal() { cast balance "$ADDR" --rpc-url "$1" | awk '{print $1}'; }
echo "wallet $ADDR"
echo "sepolia=$(bal $SEPOLIA_RPC) base=$(bal $BASE_RPC) lasna=$(bal $LASNA_RPC)"

# 1) lREACT: swap to >=0.5 lREACT if Lasna balance low (rate 1 ETH -> 100 lREACT).
# Registry deploy sends 0.01 ETH as contract funding, so the Base route needs
# >=0.016 ETH total (0.005 swap + 0.01 registry fund + gas buffer). The Sepolia
# route only swaps when Base already holds >=0.011 ETH or Sepolia can still
# bridge 0.06 after the swap (>=0.09 total); otherwise it fails before swapping.
LASNA_BAL=$(bal $LASNA_RPC)
SEPOLIA_BAL=$(bal $SEPOLIA_RPC)
BASE_BAL=$(bal $BASE_RPC)
if [ "$LASNA_BAL" -lt 500000000000000000 ]; then
  if [ "$SEPOLIA_BAL" -ge 21000000000000000 ] && { [ "$BASE_BAL" -ge 11000000000000000 ] || [ "$SEPOLIA_BAL" -ge 90000000000000000 ]; }; then
    echo "swapping 0.02 Sepolia ETH -> lREACT"
    cast send "$FAUCET_SEPOLIA" "request(address)" "$ADDR" --value 0.02ether \
      --rpc-url "$SEPOLIA_RPC" --private-key "$PK" >/dev/null
  elif [ "$BASE_BAL" -ge 16000000000000000 ]; then
    echo "swapping 0.005 Base Sepolia ETH -> 0.5 lREACT (keeps >=0.011 Base: 0.01 registry fund + gas)"
    cast send "$FAUCET_BASE" "request(address)" "$ADDR" --value 0.005ether \
      --rpc-url "$BASE_RPC" --private-key "$PK" >/dev/null
  else
    echo "INSUFFICIENT GAS: sepolia=$SEPOLIA_BAL base=$BASE_BAL lasna=$LASNA_BAL (need Base>=0.016, or Sepolia>=0.021 with Base>=0.011, or Sepolia>=0.09 to swap+bridge)"
    exit 2
  fi
  for i in $(seq 1 40); do sleep 10; B=$(bal $LASNA_RPC); echo "lasna bal $B"; [ "$B" -ge 500000000000000000 ] && break; done
  LASNA_BAL=$(bal $LASNA_RPC)
  if [ "$LASNA_BAL" -lt 500000000000000000 ]; then
    echo "LREACT NOT ARRIVED YET: lasna=$LASNA_BAL (need >=0.5 lREACT); retry next run, nothing deployed"
    exit 2
  fi
fi

# 2) Base Sepolia ETH: registry deploy needs 0.01 ETH funding + gas, so bridge
# 0.06 from Sepolia whenever Base holds <0.011 and Sepolia can afford it.
BASE_BAL=$(bal $BASE_RPC)
SEPOLIA_BAL=$(bal $SEPOLIA_RPC)
if [ "$BASE_BAL" -lt 11000000000000000 ]; then
  if [ "$SEPOLIA_BAL" -ge 65000000000000000 ]; then
    echo "bridging 0.06 Sepolia ETH -> Base Sepolia (L1StandardBridge)"
    cast send 0xFBb0621F93B73E953cCa532586E80aD23978c456 "bridgeETHTo(address,uint32,bytes)" "$ADDR" 200000 0x \
      --value 0.06ether --rpc-url "$SEPOLIA_RPC" --private-key "$PK" >/dev/null
    for i in $(seq 1 30); do sleep 10; B=$(bal $BASE_RPC); echo "base bal $B"; [ "$B" -ge 20000000000000000 ] && break; done
  else
    echo "INSUFFICIENT BASE GAS: base=$BASE_BAL sepolia=$SEPOLIA_BAL (need Base>=0.011 for registry fund+gas, or Sepolia>=0.065 to bridge)"
    exit 2
  fi
fi

# 3) Deploy ClaimReactive to Lasna
echo "deploying ClaimReactive -> Lasna"
forge script script/DeployReactive.s.sol --rpc-url "$LASNA_RPC" --private-key "$PK" --broadcast 2>&1 | tail -5
REACTIVE=$(python3 -c "import json; d=json.load(open('broadcast/DeployReactive.s.sol/5318007/run-latest.json')); print([t['contractAddress'] for t in d['transactions'] if t.get('contractAddress')][0])")
echo "REACTIVE=$REACTIVE"

# 4) Deploy ClaimRegistry to Base Sepolia
echo "deploying ClaimRegistry -> Base Sepolia"
REACTIVE_ADDR=$REACTIVE forge script script/DeployRegistry.s.sol --rpc-url "$BASE_RPC" --private-key "$PK" --broadcast 2>&1 | tail -5
REGISTRY=$(python3 -c "import json; d=json.load(open('broadcast/DeployRegistry.s.sol/84532/run-latest.json')); print([t['contractAddress'] for t in d['transactions'] if t.get('contractAddress')][0])")
echo "REGISTRY=$REGISTRY"

# 5) Wire subscription
echo "wiring setRegistry"
cast send "$REACTIVE" "setRegistry(address)" "$REGISTRY" --rpc-url "$LASNA_RPC" --private-key "$PK" >/dev/null
echo "wired"

# 6) Record deployment
BASE_BLOCK=$(cast block-number --rpc-url "$BASE_RPC")
LASNA_BLOCK=$(cast block-number --rpc-url "$LASNA_RPC")
cat > deployments.json <<EOF
{"wallet":"$ADDR","reactive":"$REACTIVE","registry":"$REGISTRY","proxy":"$PROXY","baseBlock":$BASE_BLOCK,"lasnaBlock":$LASNA_BLOCK,"deployedAt":"$(date -u +%FT%TZ)"}
EOF
cat deployments.json
echo "DEPLOY DONE $(date '+%H:%M:%S WIB')"
