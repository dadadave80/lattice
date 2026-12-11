#!/usr/bin/env bash
# Check the files a version-changing PR must carry before Release Please can tag it.
set -euo pipefail
base=${1:?usage: check-candidate.sh <base-commit>}
version_filter='."." | strings | select(test("^(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)$"))'
previous=$(git show "$base:.release-please-manifest.json" | jq -er "$version_filter")
version=$(jq -er "$version_filter" .release-please-manifest.json)
[ "$previous" != "$version" ] || exit 0

fail() { echo "release candidate $version: $*" >&2; exit 1; }
name=release-$version.json
release=deployments/$name
# The golden validator walks regular files under deployments without following symlinks.
[ ! -L deployments ] && [ -f "$release" ] && [ ! -L "$release" ] || fail "missing $release as a regular file"
jq -e --arg version "$version" '
    (has("chain") | not) and .publication == "release" and
    .lattice.version == $version and .lattice.tag == ("v" + $version)
' "$release" >/dev/null || fail "expected canonical v$version identities in $release"

# The first schema-v1 release has a reviewed testnet owner and rollout. Later releases
# can change their roster; validate their actual chain IDs and source bindings below.
if ! git cat-file -e "$base:deployments/release-$previous.json" 2>/dev/null; then
    jq -e '(.initialOwner | ascii_downcase) == "0xdadada4e8038641212262fd94e816d4a57cdc751"' "$release" >/dev/null ||
        fail "initial release requires the testnet owner documented in REGISTRY_DEPLOYMENTS.md"
    for chain in 11155111 84532 5042002; do
        [ -f "deployments/$chain/$name" ] || fail "missing initial testnet observation deployments/$chain/$name"
    done
fi

shopt -s nullglob
observations=(deployments/*/"$name")
[ "${#observations[@]}" -gt 0 ] || fail "missing per-chain observations for $name"
for observation in "${observations[@]}"; do
    chain_dir=${observation%/*}
    [ ! -L "$chain_dir" ] && [ -f "$observation" ] && [ ! -L "$observation" ] ||
        fail "expected regular chain observation at $observation"
    jq -e --arg chain "${chain_dir##*/}" --slurpfile release "$release" '
        .publication == "release" and (.chain.id | tostring) == $chain and .lattice == $release[0].lattice
    ' "$observation" >/dev/null || fail "publication, chain ID or frozen source differs in $observation"
done
echo "release candidate $version: found canonical identities and ${#observations[@]} chain observations"
