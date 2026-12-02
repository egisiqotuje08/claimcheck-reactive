// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { ISystemContract } from "@reactive/src/interfaces/ISystemContract.sol";
import { IReactive } from "@reactive/src/interfaces/IReactive.sol";
import { AbstractReactive } from "@reactive/src/base/AbstractReactive.sol";

/// @title ClaimReactive — Reactive contract (Lasna) closing the claim-check loop.
/// @notice Subscribes to `VerdictPublished` on the Base Sepolia ClaimRegistry.
///         For each verdict it re-validates the log (chain, emitter, topic,
///         shape), deduplicates by claim id, and requests a Reactive callback
///         that finalizes the verdict on Base Sepolia. Without this contract
///         the AI verdict never becomes authoritative on-chain state.
contract ClaimReactive is AbstractReactive {
    uint256 public constant ORIGIN_CHAIN_ID = 84532; // Base Sepolia
    uint256 public constant VERDICT_TOPIC0 =
        uint256(keccak256("VerdictPublished(uint256,uint8,uint16,bytes32)"));
    uint64 public constant CALLBACK_GAS_LIMIT = 300_000;

    address public immutable owner;
    address public registry;
    mapping(uint256 => bool) public processed;
    uint256 public callbacksRequested;

    event RegistrySet(address indexed registry);
    event CallbackRequestedForClaim(uint256 indexed id, uint8 verdict, uint16 confidenceBps);

    error NotOwner();
    error RegistryNotSet();

    constructor() payable {
        owner = msg.sender;
    }

    /// @notice Point at the deployed ClaimRegistry and subscribe to its verdicts.
    ///         Deployment order: this contract first, then the registry (which
    ///         needs this address as its authorized callback sender), then here.
    function setRegistry(address registry_) external {
        if (msg.sender != owner) revert NotOwner();
        registry = registry_;
        SYSTEM.subscribe(
            ORIGIN_CHAIN_ID,
            registry_,
            VERDICT_TOPIC0,
            REACTIVE_IGNORE,
            REACTIVE_IGNORE,
            REACTIVE_IGNORE
        );
        emit RegistrySet(registry_);
    }

    /// @inheritdoc IReactive
    function react(LogRecord memory log_) external onlySystem {
        // Fall through quietly on anything that is not our verdict event:
        // reverting here would still be billed.
        if (registry == address(0)) return;
        if (log_.chainId != ORIGIN_CHAIN_ID) return;
        if (log_.contractAddress != registry) return;
        if (log_.topic0 != VERDICT_TOPIC0) return;
        if (log_.opCode != 2) return; // LOG2: topic0 + indexed id

        uint256 id = log_.topic1;
        if (processed[id]) return;

        (uint8 verdict, uint16 confidenceBps, bytes32 evidenceHash) =
            abi.decode(log_.data, (uint8, uint16, bytes32));
        if (verdict == 0 || verdict > 3 || confidenceBps > 10_000) return;

        processed[id] = true;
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

    /// @notice Lets anyone settle reactive debt so deliveries keep flowing.
    function coverDebt() external {
        _coverDebt();
    }
}
