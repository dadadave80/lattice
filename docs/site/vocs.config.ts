// Lattice documentation site. `script/docs/build.sh` (`make doc`) stages the pages and builds it:
// `forge doc` regenerates the API reference (src/pages/src/) and ./vocs.sidebar.ts, and the guides are
// copied from docs/guides/, the storage Action README, PROGRESS.md and docs/adr/, so each has one source.
import { defineConfig } from 'vocs/config'
import { sidebar as api } from './vocs.sidebar'

type Item = { text: string; link?: string; collapsed?: boolean; items?: Item[] }

const firstLink = (item: Item): string | undefined => item.link ?? item.items?.map(firstLink).find(Boolean)

// One entry per record in docs/adr/; its README lists them too, and script/docs/check-links.sh
// fails when one is missing here.
const decisions: Item = {
  text: 'Design decisions',
  collapsed: true,
  items: [
    { text: 'Index', link: '/adr' },
    { text: '0001 Three-file modules', link: '/adr/0001-three-file-pattern' },
    { text: '0002 ERC-7201 storage', link: '/adr/0002-erc7201-namespaced-storage' },
    { text: '0003 ERC-165 map slots', link: '/adr/0003-precomputed-erc165-slots' },
    { text: '0004 Release salts', link: '/adr/0004-release-deployer-and-salts' },
    { text: '0005 Receive facet', link: '/adr/0005-receive-facet' },
    { text: '0006 Atomic initialization', link: '/adr/0006-atomic-factory-initialization' },
    { text: '0007 Registry trust', link: '/adr/0007-registry-trust-model' },
    { text: '0008 Freeze once live', link: '/adr/0008-freeze-once-live' },
    { text: '0009 Token hook model', link: '/adr/0009-token-extension-hook-model' },
    { text: '0010 Groth16 on BN254', link: '/adr/0010-groth16-bn254' },
    { text: '0011 No utility duplicates', link: '/adr/0011-no-stateless-utility-duplicates' },
    { text: '0012 Bash storage checker', link: '/adr/0012-storage-checker-bash-jq' },
    { text: '0013 Governor grace', link: '/adr/0013-colocated-timelock-enforces-governor-grace' },
    { text: '0014 Shared release deployer', link: '/adr/0014-arachnid-shared-release-deployer' },
    { text: '0015 Canonical Cancun build', link: '/adr/0015-canonical-cancun-build' },
    { text: '0016 Shared initialization', link: '/adr/0016-shared-initialization-identity' },
    { text: '0017 HSS generation recovery', link: '/adr/0017-hss-generation-recovery' },
    { text: '0018 Composition metadata', link: '/adr/0018-compiler-composition-metadata' },
    { text: '0019 Temporary allowances', link: '/adr/0019-shared-temporary-allowances' },
    { text: '0020 Release source freeze', link: '/adr/0020-source-anchored-release-manifests' },
    { text: '0021 Closed ERC-3643 profile', link: '/adr/0021-erc3643-closed-immutable-profile' },
    { text: '0022 Native release libraries', link: '/adr/0022-native-create2-release-libraries' },
    { text: '0023 Frozen source verification', link: '/adr/0023-frozen-input-source-verification' },
    { text: '0024 Upgrade initializer batches', link: '/adr/0024-upgrade-initializer-batches' },
    { text: '0025 Account factory identities', link: '/adr/0025-account-factory-release-identity' },
    { text: '0026 Recipe data and seams', link: '/adr/0026-checked-recipe-data-and-seams' },
    { text: '0027 Governor cut topology', link: '/adr/0027-governor-governed-cut-topology' },
    { text: '0028 ZetaChain recovery options', link: '/adr/0028-zetachain-message-recovery-options' },
    { text: '0029 Hyperbridge native fees', link: '/adr/0029-hyperbridge-native-fee-budgets' },
    { text: '0030 Stargate bus companion', link: '/adr/0030-stargate-bus-companion' },
    { text: '0031 Indexed initializer failures', link: '/adr/0031-indexed-initializer-batch-failures' },
    { text: '0032 Thin FHEVM host library', link: '/adr/0032-thin-fhevm-host-library' },
    { text: '0033 ERC-7984 excludes diamond callers', link: '/adr/0033-erc7984-excludes-diamond-callers' },
    { text: '0034 ENSv2 integration', link: '/adr/0034-ensv2-integration' },
    { text: '0035 Frontend composition ABI', link: '/adr/0035-frontend-composition-abi' },
  ],
}

const guides: Item = {
  text: 'Guides',
  items: [
    { text: 'Quickstart', link: '/' },
    { text: 'Integrate a release', link: '/guides/integrate-lattice' },
    { text: 'Upgrade a diamond', link: '/guides/upgrade-a-diamond' },
    { text: 'Compose your own Diamond', link: '/guides/compose-your-own-diamond' },
    { text: 'Selector compatibility', link: '/guides/selector-compatibility' },
    { text: 'ERC-3643 permissioned token', link: '/guides/erc3643' },
    { text: 'ERC-7984 confidential token', link: '/guides/erc7984' },
    { text: 'ENSv2 integration', link: '/guides/ensv2' },
    { text: 'ShieldedPool circuit requirements', link: '/guides/shielded-pool-circuit' },
    { text: 'Storage-safety Action', link: '/guides/storage-action' },
    { text: 'Hedera', link: '/guides/hedera' },
    { text: 'Grant evidence', link: '/grants' },
    decisions,
  ],
}

// One link per source folder of the generated reference.
const reference = (collapsed: boolean): Item => ({
  text: 'API reference',
  collapsed,
  items: (api as Item[]).map((section) => ({ text: section.text, link: firstLink(section) })),
})

export default defineConfig({
  title: 'Lattice',
  description: 'EIP-2535 Diamond modules with ERC-7201 namespaced storage',
  // GitHub Pages serves the project site under /lattice/.
  basePath: '/lattice',
  renderStrategy: 'full-static',
  socials: [{ icon: 'github', link: 'https://github.com/dadadave80/lattice' }],
  codeHighlight: {
    fallbackLanguage: 'plaintext',
    langs: [
      'ansi', 'bash', 'diff', 'html', 'js', 'json', 'jsx',
      'markdown', 'md', 'mdx', 'plaintext', 'rust', 'sol', 'solidity',
      'toml', 'ts', 'tsx', 'yaml', 'zsh',
    ],
  },
  // The full reference sidebar has ~900 links. Rendering it into every page made the site ~700 MB, so a
  // reference page shows only its own folder; the folder index stays one click away.
  sidebar: Object.fromEntries([
    ['/', [guides, reference(false)]],
    ...(api as Item[]).map((section) => [`/${section.text}`, [guides, reference(true), section]]),
  ]),
})
