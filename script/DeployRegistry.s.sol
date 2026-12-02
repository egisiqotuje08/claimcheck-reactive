// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { Script } from "forge-std/Script.sol";
import { IPayable } from "@reactive/src/interfaces/IPayable.sol";
import { ClaimRegistry } from "../src/ClaimRegistry.sol";

/// @notice Step 2 (Base Sepolia): deploy the registry/callback contract.
///         Env: PRIVATE_KEY, REACTIVE_ADDR, AGENT_ADDR, CALLBACK_PROXY (optional),
///         REGISTRY_FUND_WEI (optional).
contract DeployRegistry is Script {
    address internal constant BASE_SEPOLIA_PROXY = 0x476F44b11F5C942c58f4c8E3d0300E5710743585;

    function run() external returns (ClaimRegistry registry) {
        uint256 pk = vm.envUint("PRIVATE_KEY");
        address reactive = vm.envAddress("REACTIVE_ADDR");
        address agent = vm.envAddress("AGENT_ADDR");
        address proxy = vm.envOr("CALLBACK_PROXY", BASE_SEPOLIA_PROXY);
        uint256 fund = vm.envOr("REGISTRY_FUND_WEI", uint256(0.01 ether));
        vm.startBroadcast(pk);
        registry = new ClaimRegistry{ value: fund }(IPayable(payable(proxy)), reactive, agent);
        vm.stopBroadcast();
    }
}
