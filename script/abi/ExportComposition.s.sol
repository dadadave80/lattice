// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {IDiamondLoupe} from "@diamond/interfaces/IDiamondLoupe.sol";
import {Facet, FacetCut} from "@diamond/libraries/DiamondLib.sol";
import {BaseDeploy} from "@lattice-script/base/BaseDeploy.s.sol";
import {DeployERC20} from "@lattice-script/base/tokens/DeployERC20.s.sol";
import {DeployERC20Pausable} from "@lattice-script/base/tokens/DeployERC20Pausable.s.sol";
import {Script} from "forge-std/Script.sol";

/// @title ExportComposition
/// @notice Assemble a recipe locally and record the artifact and selectors of each final route owner.
contract ExportComposition is Script {
    struct Owner {
        string artifact;
        bytes4[] selectors;
    }

    struct Composition {
        string proxy;
        Owner[] facets;
    }

    error ArtifactIdentityMismatch(address deployed, string path);

    /// @notice Writes the local recipe's resolved composition. No address is represented as a public deployment.
    function run(string calldata _recipe, string calldata _destination) external {
        RecipeDiamond builder = RecipeDiamond(vm.deployCode("script/abi/ExportComposition.s.sol:RecipeDiamond"));
        address diamond = builder.deploy(_recipe);
        Facet[] memory routes = IDiamondLoupe(diamond).facets();
        Composition memory result;
        result.proxy = _identity(diamond);
        result.facets = new Owner[](routes.length);
        for (uint256 i; i < routes.length; ++i) {
            result.facets[i] = Owner(_identity(routes[i].facetAddress), routes[i].functionSelectors);
        }
        vm.writeJson(
            vm.serializeJsonType(
                "Composition(string proxy,Owner[] facets)Owner(string artifact,bytes4[] selectors)", abi.encode(result)
            ),
            _destination
        );
    }

    function _identity(address _deployed) private view returns (string memory artifact_) {
        string memory path = vm.getArtifactPathByDeployedCode(_deployed.code);
        if (_deployed.codehash != keccak256(vm.getDeployedCode(path))) {
            revert ArtifactIdentityMismatch(_deployed, path);
        }
        string memory json = vm.readFile(path);
        string memory target = ".metadata.settings.compilationTarget";
        string[] memory sources = vm.parseJsonKeys(json, target);
        if (sources.length != 1) revert ArtifactIdentityMismatch(_deployed, path);
        string memory contractName = vm.parseJsonString(json, string.concat(target, "['", sources[0], "']"));
        return string.concat(sources[0], ":", contractName);
    }
}

/// @notice A local deployment frame with a stable caller for BaseDeploy's factory and CREATE2 salt.
contract RecipeDiamond is BaseDeploy {
    error UnknownComposition(string composition);

    function deploy(string calldata _recipe) external returns (address diamond_) {
        bytes32 recipeId = keccak256(bytes(_recipe));
        if (recipeId == keccak256("erc20")) {
            DeployERC20 recipe = DeployERC20(vm.deployCode("script/base/tokens/DeployERC20.s.sol:DeployERC20"));
            (FacetCut[] memory cuts, address init, bytes memory data) = recipe.buildCuts("Example Token", "EXM");
            return _assemble(cuts, init, data);
        }
        if (recipeId == keccak256("erc20-pausable")) {
            DeployERC20Pausable recipe =
                DeployERC20Pausable(vm.deployCode("script/base/tokens/DeployERC20Pausable.s.sol:DeployERC20Pausable"));
            (FacetCut[] memory cuts, address[] memory inits, bytes[] memory data) =
                recipe.buildCuts("Example Token", "EXM", address(this));
            return _assembleMulti(cuts, inits, data);
        }
        revert UnknownComposition(_recipe);
    }
}
