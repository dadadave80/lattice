#!/usr/bin/env bash
# Materialize the effective recipe locally; only the generated module persists.
set -euo pipefail
cd "$(dirname "$0")/../.."
if [ "$#" -lt 1 ] || [ "$#" -gt 2 ]; then
    echo 'usage: script/abi/recipe.sh {erc20|erc20-pausable} [output.ts]' >&2
    exit 2
fi
recipe=$1
output=${2:-generated/abi/$recipe/diamondAbi.ts}
stage=$(mktemp -d deployments/.abi-recipe.XXXXXX)
trap 'rm -rf "$stage"' EXIT
export FOUNDRY_PROFILE=ci
bash script/check-release-build.sh
forge build --locked script/abi/ExportComposition.s.sol
forge script script/abi/ExportComposition.s.sol:ExportComposition \
    --sig 'run(string,string)' "$recipe" "$stage/composition.json" --non-interactive
node script/abi/generate.mjs "$stage/composition.json" out "$output"
