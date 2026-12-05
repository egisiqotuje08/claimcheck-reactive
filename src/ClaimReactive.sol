// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { ISystemContract } from "@reactive/src/interfaces/ISystemContract.sol";
import { IReactive } from "@reactive/src/interfaces/IReactive.sol";
import { AbstractReactive } from "@reactive/src/base/AbstractReactive.sol";

/// @title ClaimReactive — stateful Reactive contract (Lasna), V2.
/// @notice Two origin subscriptions drive a small state machine:
///         1. `ClaimCheckRequested` registers the claim as pending, stamped
///            with the origin block it was seen at.
///         2. `VerdictPublished` finalizes the claim via callback and clears
///            it from the pending set.
///         Every origin event also runs a bounded timeout sweep: pending
///         claims older than `TIMEOUT_BLOCKS` origin blocks are expired via
///         callback (`expireClaim`), so a dead or silent AI agent can never
///         leave a claim hanging. The registry re-enforces the timeout
///         against its own timestamps, so this contract cannot expire early.
contract ClaimReactive is AbstractReactive {
    uint256 public constant ORIGIN_CHAIN_ID = 84532; // Base Sepolia
    uint256 public constant REQUEST_TOPIC0 =
        uint256(keccak256("ClaimCheckRequested(uint256,address,bytes32)"));
    uint256 public constant VERDICT_TOPIC0 =
        uint256(keccak256("VerdictPublished(uint256,uint8,uint16,bytes32)"));
    uint64 public constant CALLBACK_GAS_LIMIT = 300_000;
    /// @notice Origin blocks (~2s each on Base) before a pending claim is
    ///         considered abandoned. 150 blocks ≈ 5 minutes; the registry's
    ///         240s timestamp timeout is the binding constraint.
    uint256 public constant TIMEOUT_BLOCKS = 150;
    uint256 public constant MAX_SWEEP = 8;

    address public immutable owner;
    address public registry;
    mapping(uint256 => bool) public processed;
    mapping(uint256 => uint256) public pendingSince; // claim id -> origin block
    uint256[] public pendingIds;
    mapping(uint256 => uint256) private _pendingIndex; // id -> index+1 in pendingIds
    uint256 public callbacksRequested;
    uint256 public expiriesRequested;
    uint256 public claimsTracked;

    event RegistrySet(address indexed registry);
    event ClaimTracked(uint256 indexed id, uint256 originBlock);
    event CallbackRequestedForClaim(uint256 indexed id, uint8 verdict, uint16 confidenceBps);
    event ExpiryRequestedForClaim(uint256 indexed id, uint256 originBlock);

    error NotOwner();

    constructor() payable {
        owner = msg.sender;
    }

    /// @notice Point at the deployed ClaimRegistry and subscribe to both its
    ///         request and verdict events.
    function setRegistry(address registry_) external {
        if (msg.sender != owner) revert NotOwner();
        registry = registry_;
        SYSTEM.subscribe(ORIGIN_CHAIN_ID, registry_, REQUEST_TOPIC0, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
        SYSTEM.subscribe(ORIGIN_CHAIN_ID, registry_, VERDICT_TOPIC0, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
        emit RegistrySet(registry_);
    }

    function pendingCount() external view returns (uint256) {
        return pendingIds.length;
    }

    /// @inheritdoc IReactive
    function react(LogRecord memory log_) external onlySystem {
        // Fall through quietly on anything unexpected: reverting is still billed.
        if (registry == address(0)) return;
        if (log_.chainId != ORIGIN_CHAIN_ID) return;
        if (log_.contractAddress != registry) return;

        if (log_.topic0 == REQUEST_TOPIC0 && log_.opCode == 3) {
            uint256 id = log_.topic1;
            if (!processed[id] && pendingSince[id] == 0) {
                pendingSince[id] = log_.blockNumber;
                _pendingIndex[id] = pendingIds.length + 1;
                pendingIds.push(id);
                claimsTracked++;
                emit ClaimTracked(id, log_.blockNumber);
            }
        } else if (log_.topic0 == VERDICT_TOPIC0 && log_.opCode == 2) {
            uint256 id = log_.topic1;
            if (!processed[id]) {
                (uint8 verdict, uint16 confidenceBps, bytes32 evidenceHash) =
                    abi.decode(log_.data, (uint8, uint16, bytes32));
                if (verdict != 0 && verdict <= 3 && confidenceBps <= 10_000) {
                    processed[id] = true;
                    _untrack(id);
                    callbacksRequested++;
                    bytes memory payload = abi.encodeWithSignature(
                        "recordVerdict(address,uint256,uint8,uint16,bytes32)",
                        address(0), // replaced by the proxy with this contract's address
                        id,
                        verdict,
                        confidenceBps,
                        evidenceHash
                    );
                    SYSTEM.requestCallbackV_1_0(
                        ISystemContract.CallbackConfiguration_V_1_0({
                            chainId: ORIGIN_CHAIN_ID,
                            recipient: registry,
                            gasLimit: CALLBACK_GAS_LIMIT,
                            payload: payload
                        })
                    );
                    emit CallbackRequestedForClaim(id, verdict, confidenceBps);
                }
            }
        }

        _sweepExpired(log_.blockNumber);
    }

    /// @notice Expire up to MAX_SWEEP pending claims whose origin-block age
    ///         exceeds TIMEOUT_BLOCKS. Runs on every origin event, so chain
    ///         activity itself is the clock — no keeper needed.
    function _sweepExpired(uint256 originBlock) internal {
        uint256 swept = 0;
        uint256 i = 0;
        while (i < pendingIds.length && swept < MAX_SWEEP) {
            uint256 id = pendingIds[i];
            uint256 since = pendingSince[id];
            if (since != 0 && originBlock > since + TIMEOUT_BLOCKS && !processed[id]) {
                processed[id] = true;
                expiriesRequested++;
                bytes memory payload = abi.encodeWithSignature(
                    "expireClaim(address,uint256)",
                    address(0), // replaced by the proxy with this contract's address
                    id
                );
                SYSTEM.requestCallbackV_1_0(
                    ISystemContract.CallbackConfiguration_V_1_0({
                        chainId: ORIGIN_CHAIN_ID,
                        recipient: registry,
                        gasLimit: CALLBACK_GAS_LIMIT,
                        payload: payload
                    })
                );
                emit ExpiryRequestedForClaim(id, originBlock);
                _untrack(id); // swap-pop: re-examine index i
                swept++;
            } else {
                i++;
            }
        }
    }

    function _untrack(uint256 id) internal {
        uint256 idxPlus = _pendingIndex[id];
        if (idxPlus == 0) return;
        uint256 idx = idxPlus - 1;
        uint256 last = pendingIds[pendingIds.length - 1];
        pendingIds[idx] = last;
        _pendingIndex[last] = idxPlus;
        pendingIds.pop();
        delete _pendingIndex[id];
        delete pendingSince[id];
    }

    /// @notice Lets anyone settle reactive debt so deliveries keep flowing.
    function coverDebt() external {
        _coverDebt();
    }
}
