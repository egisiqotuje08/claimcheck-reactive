// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { Test } from "forge-std/Test.sol";
import { IPayable } from "@reactive/src/interfaces/IPayable.sol";
import { IReactive } from "@reactive/src/interfaces/IReactive.sol";
import { ISystemContract } from "@reactive/src/interfaces/ISystemContract.sol";
import { ClaimRegistry } from "../src/ClaimRegistry.sol";
import { ClaimReactive } from "../src/ClaimReactive.sol";

contract MockSystemV2 {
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

    function depositTo(address account_) external payable { reserves[account_] += msg.value; }
    function reserveOf(address account_) external view returns (uint256) { return reserves[account_]; }
    function debt(address account_) external view returns (uint256) { return debts[account_]; }
    receive() external payable {}
    function subsCount() external view returns (uint256) { return subs.length; }
    function callbacksCount() external view returns (uint256) { return callbacks.length; }
}

contract MockProxyV2 {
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

contract ClaimCheckV2Test is Test {
    address internal constant SYSTEM_ADDR = 0x8888888888888888888888888888888888888888;

    MockSystemV2 internal system;
    MockProxyV2 internal proxy;
    ClaimReactive internal reactive;
    ClaimRegistry internal registry;

    address internal agent = makeAddr("agent");
    address internal user = makeAddr("user");

    function setUp() public {
        system = new MockSystemV2();
        vm.etch(SYSTEM_ADDR, address(system).code);
        system = MockSystemV2(payable(SYSTEM_ADDR));
        proxy = new MockProxyV2();

        reactive = new ClaimReactive{ value: 1 ether }();
        registry = new ClaimRegistry{ value: 1 ether }(
            IPayable(payable(address(proxy))), address(reactive), agent
        );
        reactive.setRegistry(address(registry));
    }

    function _requestLog(uint256 id, uint256 blockNumber) internal view returns (IReactive.LogRecord memory) {
        return IReactive.LogRecord({
            chainId: 84532,
            contractAddress: address(registry),
            topic0: uint256(keccak256("ClaimCheckRequested(uint256,address,bytes32)")),
            topic1: id,
            topic2: uint256(uint160(user)),
            topic3: 0,
            data: abi.encode(keccak256("claim text")),
            blockNumber: blockNumber,
            opCode: 3,
            blockHash: 0,
            txHash: 0,
            logIndex: 0
        });
    }

    function _verdictLog(uint256 id, uint8 verdict, uint16 conf, uint256 blockNumber)
        internal
        view
        returns (IReactive.LogRecord memory)
    {
        return IReactive.LogRecord({
            chainId: 84532,
            contractAddress: address(registry),
            topic0: uint256(keccak256("VerdictPublished(uint256,uint8,uint16,bytes32)")),
            topic1: id,
            topic2: 0,
            topic3: 0,
            data: abi.encode(verdict, conf, keccak256("evidence")),
            blockNumber: blockNumber,
            opCode: 2,
            blockHash: 0,
            txHash: 0,
            logIndex: 0
        });
    }

    function testTwoSubscriptionsRegistered() public view {
        assertEq(system.subsCount(), 2);
        (, , uint256 t0) = system.subs(0);
        (, , uint256 t1) = system.subs(1);
        assertEq(t0, reactive.REQUEST_TOPIC0());
        assertEq(t1, reactive.VERDICT_TOPIC0());
    }

    function testRequestTrackedThenVerdictClearsPending() public {
        vm.prank(user);
        uint256 id = registry.requestCheck(keccak256("claim text"), "https://example.test/claim/1");

        vm.prank(SYSTEM_ADDR);
        reactive.react(_requestLog(id, 100));
        assertEq(reactive.pendingCount(), 1);
        assertEq(reactive.pendingSince(id), 100);
        assertEq(reactive.claimsTracked(), 1);

        vm.prank(agent);
        registry.publishVerdict(id, 1, 9900, keccak256("evidence"));

        vm.prank(SYSTEM_ADDR);
        reactive.react(_verdictLog(id, 1, 9900, 110));
        assertEq(reactive.pendingCount(), 0);
        assertEq(system.callbacksCount(), 1);

        (, address recipient,, bytes memory payload) = system.callbacks(0);
        bool ok = proxy.deliver(address(reactive), address(registry), payload);
        assertTrue(ok);
        assertEq(recipient, address(registry));
        ClaimRegistry.Claim memory c = registry.getClaim(id);
        assertEq(uint8(c.status), uint8(ClaimRegistry.Status.Recorded));
    }

    function testTimeoutExpiryFullLoop() public {
        vm.prank(user);
        uint256 id = registry.requestCheck(keccak256("abandoned claim"), "https://example.test/claim/2");

        vm.prank(SYSTEM_ADDR);
        reactive.react(_requestLog(id, 100));
        assertEq(reactive.pendingCount(), 1);

        // A later origin event (another claim's request) drives the sweep.
        vm.prank(user);
        uint256 id2 = registry.requestCheck(keccak256("second claim"), "https://example.test/claim/3");
        vm.warp(block.timestamp + 241); // registry-side timeout now satisfied
        vm.prank(SYSTEM_ADDR);
        reactive.react(_requestLog(id2, 100 + 151));
        assertEq(reactive.expiriesRequested(), 1);
        assertEq(reactive.pendingCount(), 1); // only id2 remains

        (, , , bytes memory payload) = system.callbacks(0);
        bool ok = proxy.deliver(address(reactive), address(registry), payload);
        assertTrue(ok);

        ClaimRegistry.Claim memory c = registry.getClaim(id);
        assertEq(uint8(c.status), uint8(ClaimRegistry.Status.Expired));
        assertEq(uint8(c.verdict), uint8(ClaimRegistry.Verdict.InsufficientEvidence));
        assertEq(c.confidenceBps, 0);
    }

    function testEarlyExpiryRejectedOnChain() public {
        vm.prank(user);
        uint256 id = registry.requestCheck(keccak256("fresh claim"), "https://example.test/claim/4");
        // Forge a callback delivery before the registry timeout: must fail.
        bytes memory payload = abi.encodeWithSignature("expireClaim(address,uint256)", address(0), id);
        bool ok = proxy.deliver(address(reactive), address(registry), payload);
        assertFalse(ok);
        ClaimRegistry.Claim memory c = registry.getClaim(id);
        assertEq(uint8(c.status), uint8(ClaimRegistry.Status.Requested));
    }

    function testSweepDoesNotExpireAnsweredClaim() public {
        vm.prank(user);
        uint256 id = registry.requestCheck(keccak256("claim text"), "https://example.test/claim/5");
        vm.prank(SYSTEM_ADDR);
        reactive.react(_requestLog(id, 100));
        vm.prank(agent);
        registry.publishVerdict(id, 2, 8750, keccak256("evidence"));
        vm.prank(SYSTEM_ADDR);
        reactive.react(_verdictLog(id, 2, 8750, 120));
        // Far-future event: answered claim must not be expired afterwards.
        vm.prank(SYSTEM_ADDR);
        reactive.react(_requestLog(999, 100 + 10_000));
        assertEq(reactive.expiriesRequested(), 0);
        assertEq(reactive.callbacksRequested(), 1);
    }

    function testFuzzVerdictValidation(uint8 verdict, uint16 conf) public {
        vm.prank(user);
        uint256 id = registry.requestCheck(keccak256("claim text"), "https://example.test/claim/6");
        vm.prank(SYSTEM_ADDR);
        reactive.react(_requestLog(id, 100));
        vm.prank(SYSTEM_ADDR);
        reactive.react(_verdictLog(id, verdict, conf, 110));
        bool valid = verdict >= 1 && verdict <= 3 && conf <= 10_000;
        assertEq(system.callbacksCount(), valid ? 1 : 0);
        assertEq(reactive.processed(id), valid);
    }

    function testFuzzPublishValidation(uint8 verdict, uint16 conf) public {
        vm.prank(user);
        uint256 id = registry.requestCheck(keccak256("claim text"), "https://example.test/claim/7");
        vm.prank(agent);
        if (verdict == 0 || verdict > 3) {
            vm.expectRevert(abi.encodeWithSelector(ClaimRegistry.BadVerdict.selector, verdict));
            registry.publishVerdict(id, verdict, conf, bytes32(uint256(1)));
        } else if (conf > 10_000) {
            vm.expectRevert(abi.encodeWithSelector(ClaimRegistry.BadConfidence.selector, conf));
            registry.publishVerdict(id, verdict, conf, bytes32(uint256(1)));
        } else {
            registry.publishVerdict(id, verdict, conf, bytes32(uint256(1)));
            ClaimRegistry.Claim memory c = registry.getClaim(id);
            assertEq(uint8(c.status), uint8(ClaimRegistry.Status.VerdictPublished));
            assertEq(c.confidenceBps, conf);
        }
    }
}
