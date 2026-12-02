// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { Test } from "forge-std/Test.sol";
import { IPayable } from "@reactive/src/interfaces/IPayable.sol";
import { IReactive } from "@reactive/src/interfaces/IReactive.sol";
import { ISystemContract } from "@reactive/src/interfaces/ISystemContract.sol";
import { ClaimRegistry } from "../src/ClaimRegistry.sol";
import { ClaimReactive } from "../src/ClaimReactive.sol";

/// @notice Minimal stand-in for the Reactive system contract: records
///         subscriptions and callback requests, and can settle payer debt.
contract MockSystem {
    struct Sub { uint256 chainId; address contract_; uint256 topic0; }
    struct Cb { uint256 chainId; address recipient; uint64 gasLimit; bytes payload; }

    Sub[] public subs;
    Cb[] public callbacks;
    mapping(address => uint256) public reserves;
    mapping(address => uint256) public debts;

    function subscribe(uint256 chainId_, address contract_, uint256 topic0_, uint256, uint256, uint256) external {
        subs.push(Sub(chainId_, contract_, topic0_));
    }

    function unsubscribe(uint256, address, uint256, uint256, uint256, uint256) external {}

    function requestCallbackV_1_0(ISystemContract.CallbackConfiguration_V_1_0 memory config_) external {
        callbacks.push(Cb(config_.chainId, config_.recipient, config_.gasLimit, config_.payload));
    }

    function requestCallback(ISystemContract.CallbackVersion, bytes memory) external {}

    function depositTo(address account_) external payable {
        reserves[account_] += msg.value;
    }

    function reserveOf(address account_) external view returns (uint256) {
        return reserves[account_];
    }

    function debt(address account_) external view returns (uint256) {
        return debts[account_];
    }

    receive() external payable {}

    function subsCount() external view returns (uint256) { return subs.length; }
    function callbacksCount() external view returns (uint256) { return callbacks.length; }
}

/// @notice Minimal callback proxy stand-in: forwards calls like the real proxy
///         (injects the reactive address into the first payload word).
contract MockProxy {
    mapping(address => uint256) public reserves;
    mapping(address => uint256) public debts;

    function depositTo(address account_) external payable { reserves[account_] += msg.value; }
    function reserveOf(address account_) external view returns (uint256) { return reserves[account_]; }
    function debt(address account_) external view returns (uint256) { return debts[account_]; }
    receive() external payable {}

    function deliver(address reactive_, address recipient_, bytes calldata payload_) external returns (bool) {
        bytes memory p = payload_;
        assembly { mstore(add(p, 36), reactive_) }
        (bool ok,) = recipient_.call(p);
        return ok;
    }
}

contract ClaimCheckTest is Test {
    address internal constant SYSTEM_ADDR = 0x8888888888888888888888888888888888888888;

    MockSystem internal system;
    MockProxy internal proxy;
    ClaimReactive internal reactive;
    ClaimRegistry internal registry;

    address internal agent = makeAddr("agent");
    address internal user = makeAddr("user");

    function setUp() public {
        system = new MockSystem();
        vm.etch(SYSTEM_ADDR, address(system).code);
        system = MockSystem(payable(SYSTEM_ADDR));
        proxy = new MockProxy();

        reactive = new ClaimReactive{ value: 1 ether }();
        registry = new ClaimRegistry{ value: 1 ether }(
            IPayable(payable(address(proxy))), address(reactive), agent
        );
        reactive.setRegistry(address(registry));
    }

    function _requestAndPublish() internal returns (uint256 id) {
        vm.prank(user);
        id = registry.requestCheck(keccak256("claim text"), "https://example.test/claim/1");
        vm.prank(agent);
        registry.publishVerdict(id, 2, 8750, keccak256("evidence"));
    }

    function _verdictLog(uint256 id) internal view returns (IReactive.LogRecord memory) {
        return IReactive.LogRecord({
            chainId: 84532,
            contractAddress: address(registry),
            topic0: uint256(keccak256("VerdictPublished(uint256,uint8,uint16,bytes32)")),
            topic1: id,
            topic2: 0,
            topic3: 0,
            data: abi.encode(uint8(2), uint16(8750), keccak256("evidence")),
            blockNumber: 1,
            opCode: 2,
            blockHash: 0,
            txHash: 0,
            logIndex: 0
        });
    }

    function testSubscriptionRegistered() public view {
        assertEq(system.subsCount(), 1);
        (uint256 chainId, address contract_, uint256 topic0) = system.subs(0);
        assertEq(chainId, 84532);
        assertEq(contract_, address(registry));
        assertEq(topic0, reactive.VERDICT_TOPIC0());
    }

    function testFullLoopRecordsVerdict() public {
        uint256 id = _requestAndPublish();

        vm.prank(SYSTEM_ADDR);
        reactive.react(_verdictLog(id));
        assertEq(system.callbacksCount(), 1);
        (uint256 chainId, address recipient,, bytes memory payload) = system.callbacks(0);
        assertEq(chainId, 84532);
        assertEq(recipient, address(registry));

        bool ok = proxy.deliver(address(reactive), address(registry), payload);
        assertTrue(ok);

        ClaimRegistry.Claim memory c = registry.getClaim(id);
        assertEq(uint8(c.status), uint8(ClaimRegistry.Status.Recorded));
        assertEq(uint8(c.verdict), 2);
        assertEq(c.confidenceBps, 8750);
    }

    function testReactDeduplicates() public {
        uint256 id = _requestAndPublish();
        vm.prank(SYSTEM_ADDR);
        reactive.react(_verdictLog(id));
        vm.prank(SYSTEM_ADDR);
        reactive.react(_verdictLog(id));
        assertEq(system.callbacksCount(), 1);
        assertEq(reactive.callbacksRequested(), 1);
    }

    function testReactIgnoresForeignLogs() public {
        uint256 id = _requestAndPublish();
        IReactive.LogRecord memory log_ = _verdictLog(id);
        log_.contractAddress = makeAddr("impostor");
        vm.prank(SYSTEM_ADDR);
        reactive.react(log_);
        log_ = _verdictLog(id);
        log_.chainId = 1;
        vm.prank(SYSTEM_ADDR);
        reactive.react(log_);
        log_ = _verdictLog(id);
        log_.opCode = 3;
        vm.prank(SYSTEM_ADDR);
        reactive.react(log_);
        assertEq(system.callbacksCount(), 0);
    }

    function testReactOnlySystem() public {
        uint256 id = _requestAndPublish();
        vm.prank(user);
        vm.expectRevert();
        reactive.react(_verdictLog(id));
    }

    function testPublishOnlyAgent() public {
        vm.prank(user);
        uint256 id = registry.requestCheck(keccak256("x"), "u");
        vm.prank(user);
        vm.expectRevert(ClaimRegistry.NotAgent.selector);
        registry.publishVerdict(id, 1, 9000, bytes32(uint256(1)));
    }

    function testRecordVerdictRejectsDirectCall() public {
        uint256 id = _requestAndPublish();
        // Direct call (not through proxy) must revert.
        vm.expectRevert();
        registry.recordVerdict(address(reactive), id, 2, 8750, keccak256("evidence"));
        // Forged reactive address through proxy must revert.
        bytes memory payload = abi.encodeWithSignature(
            "recordVerdict(address,uint256,uint8,uint16,bytes32)",
            address(0), id, uint8(2), uint16(8750), keccak256("evidence")
        );
        bool ok = proxy.deliver(makeAddr("forged"), address(registry), payload);
        assertFalse(ok);
    }

    function testRecordVerdictRejectsMismatchedVerdict() public {
        uint256 id = _requestAndPublish();
        bytes memory payload = abi.encodeWithSignature(
            "recordVerdict(address,uint256,uint8,uint16,bytes32)",
            address(0), id, uint8(1), uint16(8750), keccak256("evidence")
        );
        bool ok = proxy.deliver(address(reactive), address(registry), payload);
        assertFalse(ok);
        ClaimRegistry.Claim memory c = registry.getClaim(id);
        assertEq(uint8(c.status), uint8(ClaimRegistry.Status.VerdictPublished));
    }

    function testPublishValidation() public {
        vm.prank(user);
        uint256 id = registry.requestCheck(keccak256("x"), "u");
        vm.startPrank(agent);
        vm.expectRevert(abi.encodeWithSelector(ClaimRegistry.BadVerdict.selector, uint8(0)));
        registry.publishVerdict(id, 0, 9000, bytes32(uint256(1)));
        vm.expectRevert(abi.encodeWithSelector(ClaimRegistry.BadConfidence.selector, uint16(10001)));
        registry.publishVerdict(id, 1, 10001, bytes32(uint256(1)));
        vm.stopPrank();
    }
}
