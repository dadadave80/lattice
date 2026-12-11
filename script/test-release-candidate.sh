#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
check=$root/script/release/check-candidate.sh
temp=$(mktemp -d)
trap 'rm -rf "$temp"' EXIT
cd "$temp"
git init -q
set_version() { jq -n --arg version "$1" '{".":$version}' > .release-please-manifest.json; }
commit() { git -c user.name=Fixture -c user.email=fixture@example.org -c commit.gpgsign=false commit -qm "$1"; }
reject() { if "$check" HEAD > log 2>&1; then echo "unexpected candidate acceptance" >&2; exit 1; fi; grep -F "$1" log >/dev/null; }
set_version 0.5.0
git add .release-please-manifest.json
commit base
"$check" HEAD
set_version 1.2.3
name='release-1.2.3.json'
reject "missing deployments/$name"
mkdir -p deployments
release=deployments/$name
jq '.publication="release" | .lattice.version="1.2.3" | .lattice.tag="v1.2.3"' \
    "$root/test/fixtures/release-manifests/release.json" > "$release"
reject "initial release requires"
jq '.initialOwner="0xDAdaDA4E8038641212262Fd94E816d4A57CDC751"' "$release" > edited
mv edited "$release"
for chain in 11155111 84532 5042002; do
    reject "missing initial testnet observation deployments/$chain"
    mkdir -p "deployments/$chain"
    jq --slurpfile release "$release" --argjson chain "$chain" '.publication="release" | .chain.id=$chain | .lattice=$release[0].lattice' \
        "$root/test/fixtures/release-manifests/chain.json" > "deployments/$chain/$name"
done
"$check" HEAD
mv "deployments/11155111/$name" saved-chain
ln -s "../../saved-chain" "deployments/11155111/$name"
reject "expected regular chain observation"
rm "deployments/11155111/$name"
mv saved-chain "deployments/11155111/$name"
mv deployments/11155111 saved-chain-dir
ln -s ../saved-chain-dir deployments/11155111
reject "expected regular chain observation"
rm deployments/11155111
mv saved-chain-dir deployments/11155111
cp "deployments/11155111/$name" saved-chain
jq '.publication="fixture"' saved-chain > "deployments/11155111/$name"
reject "publication, chain ID or frozen source differs"
jq '.lattice.commit = "ffffffffffffffffffffffffffffffffffffffff"' saved-chain > "deployments/11155111/$name"
reject "chain ID or frozen source differs"
cp "deployments/84532/$name" "deployments/11155111/$name"
reject "chain ID or frozen source differs"
mv saved-chain "deployments/11155111/$name"
mv "$release" saved-release
ln -s ../saved-release "$release"
reject "missing $release as a regular file"
rm "$release"
mv saved-release "$release"
cp "$release" saved-release
cp "deployments/11155111/$name" "$release"
reject "expected canonical"
cp saved-release "$release"
jq '.lattice.tag="fixture/old"' "$release" > edited
mv edited "$release"
reject "expected canonical"
mv saved-release "$release"
# A successor with a previous canonical manifest uses its own observed chain roster.
git add deployments .release-please-manifest.json
commit previous
set_version 1.3.0
next='release-1.3.0.json'
jq '.lattice.version="1.3.0" | .lattice.tag="v1.3.0"' "$release" > "deployments/$next"
reject "missing per-chain observations"
jq --slurpfile release "deployments/$next" '.lattice=$release[0].lattice' \
    "deployments/84532/$name" > "deployments/84532/$next"
"$check" HEAD
echo "release candidate fixtures passed"
