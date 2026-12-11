// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {RecipeDiamond} from "@lattice-script/abi/ExportComposition.s.sol";
import {Script} from "forge-std/Script.sol";
import {Vm} from "forge-std/Vm.sol";

/// @notice Execute calldata from the generated TypeScript module and return the unmodified EVM responses.
contract ExerciseComposition is Script {
    function run(string calldata _recipe, bytes[] calldata _calls, string calldata _destination) external {
        RecipeDiamond builder = RecipeDiamond(vm.deployCode("script/abi/ExportComposition.s.sol:RecipeDiamond"));
        address diamond = builder.deploy(_recipe);
        vm.startPrank(address(0xCA11));
        _read(diamond, _calls[0], "read");
        _read(diamond, _calls[1], "loupe");
        vm.recordLogs();
        (bool ok, bytes memory data) = diamond.call(_calls[2]);
        require(ok, "expected successful write");
        vm.serializeBytes("result", "write", data);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        require(logs.length == 1 && logs[0].emitter == diamond, "expected one diamond log");
        vm.serializeBytes32("result", "topics", logs[0].topics);
        vm.serializeBytes("result", "data", logs[0].data);
        (ok, data) = diamond.call(_calls[3]);
        require(!ok, "expected custom revert");
        vm.serializeBytes("result", "revert", data);
        (bool receives,) = diamond.call("");
        vm.stopPrank();
        vm.writeJson(vm.serializeBool("result", "receives", receives), _destination);
    }

    function _read(address _diamond, bytes calldata _payload, string memory _key) private {
        (bool ok, bytes memory data) = _diamond.staticcall(_payload);
        require(ok, "expected successful read");
        vm.serializeBytes("result", _key, data);
    }
}
