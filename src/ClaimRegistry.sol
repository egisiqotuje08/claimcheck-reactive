// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { IPayable } from "@reactive/src/interfaces/IPayable.sol";
import { AbstractCallback } from "@reactive/src/base/AbstractCallback.sol";

/// @title ClaimRegistry — on-chain claim-check registry (Base Sepolia).
/// @notice Anyone can request a check of a public claim. An off-chain AI agent
///         evaluates the claim and publishes a structured verdict as an event.
///         A Reactive contract on Lasna observes that event and calls back into
///         `recordVerdict`, which finalizes the verdict on-chain. The verdict
///         only becomes authoritative state through the Reactive callback path.
contract ClaimRegistry is AbstractCallback {
    enum Verdict {
        Unverified,
        Supported,
        Refuted,
        InsufficientEvidence
    }

    enum Status {
        Requested,
        VerdictPublished,
        Recorded
    }

    struct Claim {
        address requester;
        bytes32 claimHash;
        string claimUri;
        Status status;
        Verdict verdict;
        uint16 confidenceBps;
        bytes32 evidenceHash;
        uint64 requestedAt;
        uint64 verdictAt;
    }

    address public immutable agent;
    uint256 public claimCount;
    mapping(uint256 => Claim) private _claims;

    event ClaimCheckRequested(uint256 indexed id, address indexed requester, bytes32 claimHash);
    event VerdictPublished(uint256 indexed id, uint8 verdict, uint16 confidenceBps, bytes32 evidenceHash);
    event VerdictRecorded(uint256 indexed id, uint8 verdict, uint16 confidenceBps);

    error NotAgent();
    error UnknownClaim(uint256 id);
    error WrongStatus(uint256 id, Status status);
    error BadVerdict(uint8 verdict);
    error BadConfidence(uint16 confidenceBps);

    constructor(IPayable callbackProxy_, address callbackSender_, address agent_)
        payable
        AbstractCallback(callbackProxy_, callbackSender_)
    {
        agent = agent_;
    }

    /// @notice Request an AI check of a claim. `claimHash` is keccak256 of the
    ///         claim text; `claimUri` points at the full text + evidence bundle.
    function requestCheck(bytes32 claimHash, string calldata claimUri) external returns (uint256 id) {
        id = ++claimCount;
        _claims[id] = Claim({
            requester: msg.sender,
            claimHash: claimHash,
            claimUri: claimUri,
            status: Status.Requested,
            verdict: Verdict.Unverified,
            confidenceBps: 0,
            evidenceHash: bytes32(0),
            requestedAt: uint64(block.timestamp),
            verdictAt: 0
        });
        emit ClaimCheckRequested(id, msg.sender, claimHash);
    }

    /// @notice The AI agent publishes its structured verdict. This emits the
    ///         origin event the Reactive contract subscribes to. The verdict is
    ///         not final until the Reactive callback records it.
    function publishVerdict(uint256 id, uint8 verdict, uint16 confidenceBps, bytes32 evidenceHash) external {
        if (msg.sender != agent) revert NotAgent();
        Claim storage c = _claim(id);
        if (c.status != Status.Requested) revert WrongStatus(id, c.status);
        if (verdict == 0 || verdict > 3) revert BadVerdict(verdict);
        if (confidenceBps > 10_000) revert BadConfidence(confidenceBps);
        c.status = Status.VerdictPublished;
        c.verdict = Verdict(verdict);
        c.confidenceBps = confidenceBps;
        c.evidenceHash = evidenceHash;
        c.verdictAt = uint64(block.timestamp);
        emit VerdictPublished(id, verdict, confidenceBps, evidenceHash);
    }

    /// @notice Reactive callback: finalizes the verdict. Only reachable through
    ///         the Reactive callback proxy from the authorized reactive contract.
    /// @param reactive_ Injected by the proxy: the reactive contract address.
    function recordVerdict(address reactive_, uint256 id, uint8 verdict, uint16 confidenceBps, bytes32 evidenceHash)
        external
        onlyServiceProvider
        onlyCallbackSender(reactive_)
    {
        Claim storage c = _claim(id);
        if (c.status != Status.VerdictPublished) revert WrongStatus(id, c.status);
        // The callback must carry the same verdict the agent published.
        require(uint8(c.verdict) == verdict && c.confidenceBps == confidenceBps && c.evidenceHash == evidenceHash, "verdict mismatch");
        c.status = Status.Recorded;
        emit VerdictRecorded(id, verdict, confidenceBps);
    }

    function getClaim(uint256 id) external view returns (Claim memory) {
        return _claim(id);
    }

    /// @notice Lets anyone settle callback debt so deliveries keep flowing.
    function coverDebt() external {
        _coverDebt();
    }

    function _claim(uint256 id) internal view returns (Claim storage) {
        if (id == 0 || id > claimCount) revert UnknownClaim(id);
        return _claims[id];
    }
}
