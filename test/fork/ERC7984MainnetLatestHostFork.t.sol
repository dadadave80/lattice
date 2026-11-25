// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {IVersioned} from "@lattice-test/fork/ERC7984SepoliaFork.t.sol";
import {CoprocessorConfig, FHEVMLib} from "@lattice/privacy/libraries/FHEVMLib.sol";
import {Test} from "forge-std/Test.sol";

contract ERC7984MainnetLatestHostFork is Test {
    /// @dev A failed assertion means the live Zama host no longer matches what FHEVMLib and these tests pin.
    ///      Review the change before responding: a moved host needs a reviewed FHEVMLib chain-table change
    ///      (ADR 0032), while a same-address upgrade or an HCU policy change may need a different response.
    ///      This check must not depend on access to historical blocks.
    function test_Fork_LatestHostMatchesChainTable() public {
        if (bytes(vm.envOr("MAINNET_RPC_URL", string(""))).length == 0) {
            vm.skip(true);
            return;
        }
        vm.createSelectFork("mainnet");
        CoprocessorConfig memory cfg = FHEVMLib.hostsFor(block.chainid);
        assertGt(cfg.acl.code.length, 0, "ACL code missing");
        assertGt(cfg.executor.code.length, 0, "executor code missing");
        assertGt(cfg.kmsVerifier.code.length, 0, "KMS verifier code missing");
        assertEq(IVersioned(cfg.acl).getVersion(), "ACL v0.4.0", "ACL version drift");
        assertEq(IVersioned(cfg.executor).getVersion(), "FHEVMExecutor v0.5.0", "executor version drift");
    }
}
