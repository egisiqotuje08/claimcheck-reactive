// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { IPayable } from "@reactive/src/interfaces/IPayable.sol";
import { AbstractCallback } from "@reactive/src/base/AbstractCallback.sol";

/// @title ClaimRegistry — on-chain claim-check registry (Base Sepolia), V2.
/// @notice Anyone can request a check of a public claim. An off-chain AI agent
///         publishes a structured verdict as an event; a Reactive contract on
///         Lasna observes it and calls back into `recordVerdict`, which
///         finalizes the verdict. V2 adds a liveness guarantee: if the agent
///         never publishes, the Reactive contract's timeout sweep calls
///         `expireClaim` through the same callback path, finalizing the claim
///         as InsufficientEvidence. No keeper or human finalizes anything.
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
        Recorded,
        Expired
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

    /// @notice Seconds after which an unanswered claim may be expired by the
    ///         Reactive timeout sweep (enforced again here, on-chain).
    uint64 public constant CLAIM_TIMEOUT = 240;

    address public immutable agent;
    uint256 public claimCount;
    mapping(uint256 => Claim) private _claims;

    event ClaimCheckRequested(uint256 indexed id, address indexed requester, bytes32 claimHash);
    event VerdictPublished(uint256 indexed id, uint8 verdict, uint16 confidenceBps, bytes32 evidenceHash);
    event VerdictRecorded(uint256 indexed id, uint8 verdict, uint16 confidenceBps);
    event ClaimExpired(uint256 indexed id);

    error NotAgent();
    error UnknownClaim(uint256 id);
    error WrongStatus(uint256 id, Status status);
    error BadVerdict(uint8 verdict);
    error BadConfidence(uint16 confidenceBps);
    error NotTimedOut(uint256 id, uint64 readyAt);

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

    /// @notice Reactive timeout callback: finalizes a claim the agent never
    ///         answered as InsufficientEvidence. The timeout is re-enforced
    ///         here against the on-chain request timestamp, so the reactive
    ///         contract cannot expire a claim early.
    /// @param reactive_ Injected by the proxy: the reactive contract address.
    function expireClaim(address reactive_, uint256 id) external onlyServiceProvider onlyCallbackSender(reactive_) {
        Claim storage c = _claim(id);
        if (c.status != Status.Requested) revert WrongStatus(id, c.status);
        uint64 readyAt = c.requestedAt + CLAIM_TIMEOUT;
        if (block.timestamp < readyAt) revert NotTimedOut(id, readyAt);
        c.status = Status.Expired;
        c.verdict = Verdict.InsufficientEvidence;
        c.confidenceBps = 0;
        c.verdictAt = uint64(block.timestamp);
        emit ClaimExpired(id);
        emit VerdictRecorded(id, uint8(Verdict.InsufficientEvidence), 0);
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
