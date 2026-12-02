// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { Script } from "forge-std/Script.sol";
import { ClaimReactive } from "../src/ClaimReactive.sol";

/// @notice Step 1 (Reactive Lasna): deploy the reactive contract, funded.
contract DeployReactive is Script {
    function run() external returns (ClaimReactive reactive) {
        uint256 pk = vm.envUint("PRIVATE_KEY");
        uint256 fund = vm.envOr("REACTIVE_FUND_WEI", uint256(0.05 ether));
        vm.startBroadcast(pk);
        reactive = new ClaimReactive{ value: fund }();
        vm.stopBroadcast();
    }
}
