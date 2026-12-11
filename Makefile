# Lattice — developer entry points.
#
# Every target mirrors a real workflow (the CI gates in .github/workflows/test.yml, the
# storage-layout guard, the fork suites, the demo loops) — `make ci` locally is the same
# sequence CI runs on a push; a pull request into dev runs `make test-solar` in place of the slow solc jobs. This Makefile deliberately does NOT source .env: forge/cast auto-load
# it themselves, and its secrets (API keys, keyed RPC URLs) must not leak into recipe
# environments.
#
# Common knobs:
#   make test MATCH=CCTPBridgeAdapter     # filter by contract name
#   make test-path PATH_GLOB=test/fork/CCTPUSDCDemoFork.t.sol
#   make demo-cctp-hook KEYSTORE=deplKey              # unattended; password from the macOS Keychain
#   make demo-cctp-hook PRIVATE_KEY=0x<testnet-key>   # any OS; raw testnet key

.DEFAULT_GOAL := help

MATCH ?=
PATH_GLOB ?=
# Trusted ref for `make storage-check`: the layout must also be append-only relative to it.
BASE_REF ?=
ARGS ?=
SCRIPT ?=
ABI_CATALOG_OUTPUT ?= out/errors.json
COMPOSITION ?= erc20
SIG ?= run()
# Script target contract; defaults to the file's basename (DeployX.s.sol -> DeployX). Needed because
# recipe files also hold their recipe-local '*RecipeInit' contract, so forge cannot infer the target.
TC ?= $(notdir $(basename $(basename $(SCRIPT))))
ANVIL_PORT ?= 8545
# Well-known Anvil dev account #0. LOCAL NODE ONLY — publicly known, never a real network.
# Overridable, but the default is intentionally this throwaway key so `deploy-local` needs no secret.
ANVIL_KEY ?= 0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80

# ------------------------------------------------------------------ dependencies

.PHONY: install
install: ## Fetch dependencies (git submodules: diamond-lib, forge-std, …)
	git submodule update --init --recursive

# ---------------------------------------------------------------- build & test

.PHONY: build
build: ## Compile the project
	forge build

.PHONY: test
test: ## Run the test suite (MATCH=<Contract> to filter)
ifeq ($(strip $(MATCH)),)
	forge test
else
	forge test --match-contract '$(MATCH)'
endif

.PHONY: test-v
test-v: ## Verbose test run (MATCH=<Contract> to filter)
ifeq ($(strip $(MATCH)),)
	forge test -vvv
else
	forge test --match-contract '$(MATCH)' -vvv
endif

.PHONY: test-path
test-path: ## Run tests by path (PATH_GLOB=test/fork/Foo.t.sol)
	forge test --match-path '$(PATH_GLOB)'

.PHONY: test-fork
test-fork: ## Run the fork suites (env-gated: SEPOLIA/BASE_SEPOLIA/ARC_TESTNET/MAINNET _RPC_URL, plus HEDERA_TESTNET_RPC_URL + HEDERA_TEST_TOKEN/HEDERA_TEST_ACCOUNT for the Hedera suites; unset lanes skip cleanly)
	forge test --match-path 'test/fork/*'

.PHONY: snapshot
snapshot: ## Regenerate the committed gas snapshots (snapshots/*.json) from test/gas under the CI profile
	@! grep -rlE 'snapshotGas|SnapshotGas|snapshotValue' test src script --exclude-dir=gas || { \
		echo "Gas snapshots are recorded only in test/gas/: move these into a test/gas suite."; exit 1; }
	rm -rf snapshots
	FOUNDRY_PROFILE=ci forge test --match-path 'test/gas/*'

.PHONY: snapshot-check
snapshot-check: snapshot ## Gas gate, as CI runs it: fail when snapshots/ differs from the committed (or staged) files
	@git diff --quiet -- snapshots/ && test -z "$$(git ls-files --others -- snapshots/)" || { git status --short -- snapshots/; \
		git --no-pager diff -- snapshots/; \
		echo "Gas snapshots changed: review the diff (make snapshot regenerates them), then commit snapshots/."; exit 1; }

.PHONY: invariant-deep
invariant-deep: ## Deep invariant campaign over test/invariant (profile deep: 1,000 runs, depth 200; not a CI gate)
	FOUNDRY_PROFILE=deep forge test --match-path 'test/invariant/*'

.PHONY: mutation
mutation: ## Local Gambit mutation run on ERC4626Lib, StrategyManagerLib, AccessManagerLib, LatticeRegistry, LatticeFactory (needs gambit; not in CI; MUTANTS=/TARGETS= filter)
	./script/mutation-test.sh

.PHONY: clean
clean: ## Remove build artifacts (do this before trusting any gate after agents/tools touched the tree)
	forge clean

# ---------------------------------------------------------------------- format

.PHONY: fmt
fmt: ## Format Solidity sources
	forge fmt

.PHONY: fmt-check
fmt-check: ## Formatting gate (what CI runs)
	forge fmt --check

# ------------------------------------------------------------------- CI mirror
# The same gates as .github/workflows/test.yml, in the same configuration
# (FOUNDRY_PROFILE=ci: optimizer_runs=1_000_000, via_ir=false).

.PHONY: sizes
sizes: ## EIP-170 size gate under the CI profile (skips test/script)
	FOUNDRY_PROFILE=ci forge build --locked --sizes --skip test script

.PHONY: release-build-check
release-build-check: ## Canonical compiler/EVM/metadata settings and locked dependency identity
	./script/test-check-release-build.sh
	./script/check-release-build.sh

.PHONY: release-manifests
release-manifests: ## Compare two clean current builds, validate schemas/status and rebuild any published goldens
	./script/check-release-manifests.sh

.PHONY: release-notes
release-notes: ## Markdown shared-contract diff (PREVIOUS=<manifest|->, CURRENT=<manifest>)
	./script/release-notes.sh "$(PREVIOUS)" "$(CURRENT)"

.PHONY: release-manifest
release-manifest: ## Offline identities (VERSION, TAG, OWNER, PUBLICATION=fixture|release, DESTINATION required)
	./script/release-manifest.sh generate "$(VERSION)" "$(TAG)" "$(OWNER)" "$(PUBLICATION)" "$(DESTINATION)"

.PHONY: release-status
release-status: ## Observe deployed code/curation at a pinned block (MANIFEST, RPC_URL, DESTINATION required)
	./script/release-status.sh "$(MANIFEST)" "$(RPC_URL)" "$(DESTINATION)"

.PHONY: release-verify
release-verify: ## Verify frozen shared sources on Sourcify (MANIFEST, CHAIN_MANIFEST, BUILD_INPUTS, RPC_URL required)
	./script/release-verify.sh "$(MANIFEST)" "$(CHAIN_MANIFEST)" "$(BUILD_INPUTS)" "$(RPC_URL)"

.PHONY: via-ir
via-ir: ## IR-pipeline parity build (catches stack-too-deep / IR-only errors)
	forge build --via-ir --skip test script

.PHONY: erc3643-profile-check erc3643-profile-update
erc3643-profile-check: ## Build and check closed ERC-3643 admission fingerprints, then exercise mutation fixtures
	./script/erc3643-profile.sh --check
	./script/test-erc3643-profile.sh

erc3643-profile-update: ## Regenerate the reviewed ERC-3643 host/facet/route fingerprints after source changes
	./script/erc3643-profile.sh --update

.PHONY: storage-check
storage-check: ## ERC-7201 storage-layout guard: every annotated struct vs the committed baseline (BASE_REF=origin/dev also checks append-only vs that ref, as CI does vs the PR base)
	./script/upgrades/check-storage-layout.sh $(if $(BASE_REF),--baseline-ref '$(BASE_REF)')
	./script/upgrades/storage-registry.sh --check

.PHONY: license-check
license-check: ## License notices: SPDX on every .sol, license texts present, external interfaces attributed + listed in lib/VENDORED.md
	./script/test-check-licenses.sh
	./script/check-licenses.sh

.PHONY: readme-check
readme-check: ## README Modules catalog lists every src/ contract, and names only contracts that exist
	./script/test-check-readme-catalog.sh
	./script/check-readme-catalog.sh

.PHONY: scripts-check
scripts-check: ## Regression tests for the CI helper scripts (closing-keyword parser, fork-lane runner, storage-layout checker), and every fork suite in one scheduled lane
	./script/test-closing-issues.sh
	./script/test-fork-lanes.sh
	./script/fork-lanes.sh check
	./script/test-storage-layout.sh
	./script/test-storage-registry.sh
	./script/test-error-event-catalog.sh
	./script/test-release-manifest.sh
	./script/test-release-notes.sh
	./script/test-release-verification.sh
	./script/recipes/test-export.sh
	./script/recipes/test-catalog.sh
	./script/test-coverage.sh

.PHONY: recipes
recipes: ## Export all checked canonical recipe data to out/recipes.json, locally without RPC
	./script/recipes.sh

.PHONY: diamond-abi
diamond-abi: ## Generate a typed frontend ABI for COMPOSITION (erc20 or erc20-pausable)
	bash script/abi/recipe.sh "$(COMPOSITION)"

.PHONY: diamond-abi-check
diamond-abi-check: ## Check ABI generation, snapshot verification, TypeScript inference and local EVM behavior
	node --test script/abi/*.test.mjs
	node script/abi/test-recipes.mjs

.PHONY: abi-catalog
abi-catalog: ## Clean source build and checked error/event/assembly catalog (out/errors.json)
	FOUNDRY_PROFILE=ci forge build src lib/diamond-lib/src --locked --force --skip test script
	./script/error-event-catalog.sh out '$(ABI_CATALOG_OUTPUT)'

.PHONY: storage-update
storage-update: ## Regenerate the storage-layout baseline (review the diff: appends only for live namespaces; see CONTRIBUTING.md)
	./script/upgrades/check-storage-layout.sh --update
	./script/upgrades/storage-registry.sh --update

.PHONY: test-ci
test-ci: ## Full test suite under the CI profile (snapshots/ is left to snapshot-check, as in CI)
	FOUNDRY_PROFILE=ci FORGE_SNAPSHOT_EMIT=false forge test

# Suites that assert solc 0.8.36 output and cannot pass under another compiler: release bytecode and
# linked-library identity, the solc AST (interface-routing catalog) and the closed ERC-3643 host fingerprints.
# The one skipped test pins solc's devdoc folding. All of them run under solc in `make test-ci` and in CI
# on pushes and on pull requests into main. A new test that needs solc output fails the pull-request lane until it is listed here.
SOLAR_SKIP := \
	composability/RecipeConsistencyMutationTest \
	composability/RecipeInterfaceRoutingTest \
	composability/RecipeSeamCorrelationTest \
	composability/RecipeSeamOracleTest \
	composability/RecipeUpgradeabilityCoreTest \
	composability/RecipeUpgradeabilityCrosschainTest \
	composability/RecipeUpgradeabilityModulesTest \
	composability/RecipeUpgradeabilityOraclesTest \
	composability/RecipeUpgradeabilityTokensTest \
	composability/ReleasedRecipeGuardsTest \
	gas/ERC3643GasTest \
	integration/ReleasePipelineTest \
	invariant/ERC3643AccountingInvariant \
	unit/AccountReleaseTest \
	unit/DeployReleaseTest \
	unit/ERC3643ProfileTest \
	unit/ERC3643RecoveryTest \
	unit/ERC3643TemporaryApprovalTest \
	unit/ERC3643TokenBoundsTest \
	unit/ERC3643TokenEventsTest \
	unit/ERC3643TokenTest \
	unit/ReleaseManifestTest
SOLAR_SKIP_TEST := test_BareMarkerConsumesFollowingTagUnlessLast
comma := ,
space := $(subst ,, )

.PHONY: test-solar
test-solar: ## Test suite compiled by Solar from a clean out/, as CI runs it on pull requests into dev (skips the suites that need solc output; ARGS=-vvv)
	FOUNDRY_PROFILE=ci FOUNDRY_SOLC=solar FORGE_SNAPSHOT_EMIT=false forge test --force \
		--no-match-path 'test/{$(subst $(space),$(comma),$(strip $(SOLAR_SKIP)))}.t.sol' \
		--no-match-test '$(SOLAR_SKIP_TEST)' $(ARGS)

.PHONY: ci
ci: fmt-check license-check scripts-check readme-check release-build-check sizes erc3643-profile-check via-ir storage-check test-ci snapshot-check abi-catalog recipes diamond-abi-check ## CI's push gates, locally, in CI order (a pull request into dev tests with test-solar instead)

.PHONY: slither
slither: ## Static analysis gate, as CI runs it (slither.config.json + triaged slither.db.json; fails on High)
	@command -v slither >/dev/null 2>&1 || { echo "slither not installed (pipx install slither-analyzer==0.11.6)"; exit 1; }
	./script/slither-db.py --check
	FOUNDRY_PROFILE=ci slither . --fail-high

.PHONY: slither-triage
slither-triage: ## Accept new Slither results one by one into slither.db.json, then normalize it (each entry needs a reason)
	@command -v slither >/dev/null 2>&1 || { echo "slither not installed (pipx install slither-analyzer==0.11.6)"; exit 1; }
	FOUNDRY_PROFILE=ci slither . --triage-mode
	./script/slither-db.py

# -------------------------------------------------------------- docs & coverage

.PHONY: doc
doc: ## Build and link-check the docs site (forge doc + Vocs -> docs/site/dist/public; needs Node.js >= 22.15; not part of `make ci`)
	./script/docs/build.sh

.PHONY: doc-serve
doc-serve: ## Stage the docs site and serve it on the Vocs dev server (pages under /lattice/)
	./script/docs/build.sh --serve

# Coverage uses unoptimized/instrumented bytecode. Keep deployed-code identity and size assertions native,
# and use the exact same literal selectors for the native partition and instrumented complement.
COVERAGE_NATIVE_CONTRACTS := ^(ERC3643GasTest|ERC3643TemporaryGasTest|ERC3643AccountingInvariant|ERC3643ProfileTest|ERC3643RecoveryTest|ERC3643TemporaryApprovalTest|ERC3643TokenBoundsTest|ERC3643TokenEventsTest|ERC3643TokenTest)$$
COVERAGE_NATIVE_TESTS := ^(test_Immutable_ERC3643|test_Immutable_ERC3643TemporaryApproval|test_AllFacetsUnderEip170Limit)\(\)$$

.PHONY: coverage
coverage: ## Canonical hash/size tests, then src/ coverage of their exact complement (fork suites excluded; ARGS adds reports)
	@echo "coverage: validate and persist the canonical compiler artifacts before instrumentation"
	FOUNDRY_PROFILE=ci FORGE_SNAPSHOT_EMIT=false ./script/check-release-build.sh
	FOUNDRY_PROFILE=ci FORGE_SNAPSHOT_EMIT=false forge build --locked
	@echo "coverage: run bytecode-sensitive suites natively, preserving production hash checks"
	FOUNDRY_PROFILE=ci FORGE_SNAPSHOT_EMIT=false forge test --no-match-path 'test/fork/*' \
		--match-contract '$(COVERAGE_NATIVE_CONTRACTS)'
	@echo "coverage: run the disjoint bytecode-sensitive mixed-suite methods natively"
	FOUNDRY_PROFILE=ci FORGE_SNAPSHOT_EMIT=false forge test --no-match-path 'test/fork/*' \
		--no-match-contract '$(COVERAGE_NATIVE_CONTRACTS)' --match-test '$(COVERAGE_NATIVE_TESTS)'
	@echo "coverage: instrument the exact remaining tests; all src/ lines remain in the denominator"
	FOUNDRY_PROFILE=ci FORGE_SNAPSHOT_EMIT=false forge coverage --report summary --no-match-path 'test/fork/*' \
		--no-match-coverage '(test|script)/' --no-match-contract '$(COVERAGE_NATIVE_CONTRACTS)' \
		--no-match-test '$(COVERAGE_NATIVE_TESTS)' $(ARGS)

# --------------------------------------------------------------------- local node
# `deploy-local` signs with the well-known Anvil key (ANVIL_KEY) against the local
# node ONLY, promptless. (Keep keystore settings like ETH_KEYSTORE_ACCOUNT out of .env —
# forge auto-loads it and an ambient keystore hijacks vm.startBroadcast away from
# --private-key.) Pass the script and, if its entrypoint isn't run(), its signature/args:
#   make deploy-local SCRIPT=script/base/security/DeployEmergencyStop.s.sol
#   make deploy-local SCRIPT=path SIG='run(address)' ARGS='0xabc…'

.PHONY: anvil
anvil: ## Start a local Anvil node
	anvil --port $(ANVIL_PORT)

.PHONY: deploy-local
deploy-local: ## Deploy SCRIPT to local Anvil (SCRIPT=… [SIG='run()'] [ARGS='…'])
	@test -n '$(SCRIPT)' || { echo "set SCRIPT=<path/to/Deploy*.s.sol> (and SIG/ARGS if run() takes params)"; exit 2; }
	forge script $(SCRIPT) --tc '$(TC)' --sig '$(SIG)' $(ARGS) \
		--rpc-url http://localhost:$(ANVIL_PORT) --private-key $(ANVIL_KEY) --broadcast

# ----------------------------------------------------------------------- demos
# Every demo target takes keystore auth either way:
#   KEYSTORE=<name>              foundry keystore, ANY OS. On macOS the password is fetched from
#                                the Keychain item 'foundry-<name>' into a 0600 temp file deleted
#                                on exit — UNATTENDED, zero prompts. One-time setup per keystore:
#                                  security add-generic-password -a "$USER" -s foundry-<name> -w
#                                On other OSes it runs ATTENDED: forge/cast prompt for the
#                                keystore password at each signing step.
#   PRIVATE_KEY=0x<key>          ANY OS, unattended: forwarded as FORGE_AUTH='--private-key …'.
#                                Testnet keys only — the key is visible in local process args.
#   FORGE_AUTH='--account <ks>'  ATTENDED: forwarded verbatim; forge prompts per signing step.
#                                (Add --password-file <f> yourself for a manual unattended run.)
#   make demo-governance  KEYSTORE=<name> ARGS='<vault> <ens-name> <actor>'
#   make demo-cctp        KEYSTORE=<name>      # Arc-hub loop: both destinations; ARGS='<dest>' filters
#   make demo-cctp-hook   KEYSTORE=<name>      # hook showcase; ARGS='<actor> <beneficiary>' optional
#   make demo-cctp-receipt KEYSTORE=<name>     # direct USDC delivery + position-style receipt NFT
#   make demo-cctp-roundtrip KEYSTORE=<name>   # USDC Arc -> Base -> Arc; ARGS='<actor>' optional
#   make deploy-cctp      KEYSTORE=<name>      # deploy your OWN stack — serves ALL CCTP demos
# The hook demo (Arc -> Base Sepolia) showcases CCTP v2 HOOKS: one attested message both moves USDC
# and auto-credits a beneficiary in a CCTPHookVault; the round trip moves USDC Arc -> Base -> Arc
# through Lattice diamonds on both ends. Deployment is SEPARATE from the demos: anyone with a funded
# signer can run them against the canonical live stack (README evidence contracts; round-trip-ready);
# deploy-cctp deploys ONE fresh stack (Arc hub registered for BOTH destinations + Base diamond with
# the Arc return leg + vault) that all three CCTP demos then run against.

# Expands to the auth wrapper: the keystore helper when KEYSTORE is set, else FORGE_AUTH built from
# PRIVATE_KEY, else nothing (an ambient FORGE_AUTH passes through) — every demo recipe is then a
# single `$(AUTH_WRAP) <script> $(ARGS)` line and new demos cannot drift from the pattern.
# PRIVATE_KEY counts ONLY when given on the make command line: GNU make imports shell-exported env
# vars as make variables, and an ambient `export PRIVATE_KEY=…` (common for other EVM tooling, and
# possibly a MAINNET key) must never silently become the signer — the same ambient-auth hijack class
# the header bans for ETH_KEYSTORE_ACCOUNT. Precedence: KEYSTORE > PRIVATE_KEY > your FORGE_AUTH.
CLI_PRIVATE_KEY = $(if $(filter command line,$(origin PRIVATE_KEY)),$(PRIVATE_KEY))
AUTH_WRAP = $(if $(KEYSTORE),script/config/keychain-auth.sh "$(KEYSTORE)",$(if $(CLI_PRIVATE_KEY),FORGE_AUTH='--private-key $(CLI_PRIVATE_KEY)',))

# Grant walkthrough: RPC accepts a Foundry alias or URL. Local time travel is explicit.
RPC ?= http://127.0.0.1:$(ANVIL_PORT)
LOCAL ?= 0
VERIFY ?= 1
VERIFIER ?= sourcify
VERIFIER_URL ?=
POLL_INTERVAL ?= 5
WAIT_TIMEOUT ?= 3600
example-ens-grant-m2: export RPC_URL = $(RPC)
example-ens-grant-m2: export LOCAL := $(LOCAL)
example-ens-grant-m2: export VERIFY := $(VERIFY)
example-ens-grant-m2: export VERIFIER := $(VERIFIER)
example-ens-grant-m2: export VERIFIER_URL := $(VERIFIER_URL)
example-ens-grant-m2: export POLL_INTERVAL := $(POLL_INTERVAL)
example-ens-grant-m2: export WAIT_TIMEOUT := $(WAIT_TIMEOUT)

.PHONY: example-ens-grant-m2 test-grant-runner
example-ens-grant-m2: ## Deploy and run the complete example: RPC=<alias|URL> KEYSTORE=<name> (LOCAL=1 for Anvil)
	@$(AUTH_WRAP) examples/governance-upgradeable-diamond/run.sh

test-grant-runner: ## Check M2 runner authentication, RPC timing, and transaction failures
	@bash examples/governance-upgradeable-diamond/test-run.sh

.PHONY: check-atomic-deploy
check-atomic-deploy: ## Prove recipe deploys create + initialize proxies in one tx (needs `make anvil`)
	@RPC_URL=http://127.0.0.1:$(ANVIL_PORT) bash script/deploy/check-atomic-deploy.sh

.PHONY: demo-governance
demo-governance: ## Governance demo loop — KEYSTORE=/PRIVATE_KEY= ARGS='<vault> <ens> <actor>'
	@$(AUTH_WRAP) script/config/governance-demo-loop.sh $(ARGS)

.PHONY: demo-cctp
demo-cctp: ## CCTP Arc-hub demo loop — KEYSTORE=/PRIVATE_KEY=; ARGS='<dest>' filters
	@$(AUTH_WRAP) script/config/cctp-usdc-demo-loop.sh $(ARGS)

.PHONY: deploy-cctp
deploy-cctp: ## Deploy ONE CCTP demo stack (Arc hub + Base diamond + vault) serving all three CCTP demos — KEYSTORE=/PRIVATE_KEY=
	@$(AUTH_WRAP) script/config/cctp-hook-demo.sh --deploy-only $(ARGS)

.PHONY: demo-cctp-hook
demo-cctp-hook: ## CCTP v2 hook demo vs the live stack (Arc->Base auto-credit) — KEYSTORE=/PRIVATE_KEY=
	@$(AUTH_WRAP) script/config/cctp-hook-demo.sh $(ARGS)

.PHONY: deploy-cctp-receipt
deploy-cctp-receipt: ## Deploy a receipt NFT against an existing Base CCTP diamond — KEYSTORE=/PRIVATE_KEY=
	@$(AUTH_WRAP) script/config/cctp-hook-receipt-demo.sh --deploy-only $(ARGS)

.PHONY: demo-cctp-receipt
demo-cctp-receipt: ## CCTP receipt NFT demo — Arc->Base USDC delivery + on-chain receipt
	@$(AUTH_WRAP) script/config/cctp-hook-receipt-demo.sh $(ARGS)

.PHONY: demo-cctp-roundtrip
demo-cctp-roundtrip: ## USDC round trip Arc -> Base -> Arc through Lattice diamonds both ways — KEYSTORE=/PRIVATE_KEY=
	@$(AUTH_WRAP) script/config/cctp-roundtrip-demo.sh $(ARGS)

.PHONY: demo
demo: ## Interactive CCTP demo tester — pick direction, amount, auth (KEYSTORE=/PRIVATE_KEY= pre-seed the auth)
	@$(AUTH_WRAP) script/config/cctp-demo-interactive.sh

# ------------------------------------------------------------------------ help

.PHONY: help
help: ## List targets
	@grep -hE '^[a-zA-Z0-9_-]+:.*## ' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  \033[36m%-18s\033[0m %s\n", $$1, $$2}'
