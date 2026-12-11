// Bind compiler artifacts and the complete loupe table to a single canonical block.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildAbi, readArtifact, writeModule } from './generate.mjs';

const facetsSelector = '0x7a0ed627'; // facets()
const decimal = /^(0|[1-9][0-9]*)$/;
const hash = /^0x[0-9a-f]{64}$/i;
const hex = /^0x(?:[0-9a-f]{2})+$/i;
const keccak = data => execFileSync('cast', ['keccak'], { input: data, encoding: 'utf8' }).trim();
const git = (repo, ...args) => execFileSync('git', ['-C', repo, ...args], { maxBuffer: 32 * 1024 * 1024 });

function address(value) {
  if (typeof value !== 'string' || !/^0x[0-9a-f]{40}$/i.test(value) || /^0x0{40}$/i.test(value)) {
    throw new Error('invalid deployment address: ' + value);
  }
  return value.toLowerCase();
}

// Read committed blobs, descending through the gitlinks in the specified revision. The current
// checkout and build cache may belong to a different revision of the parent or a submodule.
function committedSources(sourceCommit) {
  if (!/^[0-9a-f]{40}$/.test(sourceCommit) || git('.', 'cat-file', '-t', sourceCommit).toString().trim() !== 'commit') {
    throw new Error('expected a full Git source commit');
  }
  const trees = new Map();
  const hashes = new Map();
  function blob(repo, commit, file) {
    const key = repo + ':' + commit;
    if (!trees.has(key)) {
      const entries = new Map();
      for (const line of git(repo, 'ls-tree', '-rz', commit).toString().split('\0').filter(Boolean)) {
        const tab = line.indexOf('\t');
        entries.set(line.slice(tab + 1), line.slice(0, tab).split(' '));
      }
      trees.set(key, entries);
    }
    const entries = trees.get(key);
    const entry = entries.get(file);
    if (entry?.[1] === 'blob') return git(repo, 'cat-file', 'blob', entry[2]);
    for (const [path, [, type, sha]] of entries) {
      if (type === 'commit' && file.startsWith(path + '/')) {
        return blob(join(repo, path), sha, file.slice(path.length + 1));
      }
    }
    throw new Error('missing committed compiler source: ' + file);
  }
  return (file, expected) => {
    if (!hashes.has(file)) {
      hashes.set(file, keccak('0x' + blob('.', sourceCommit, file).toString('hex')));
    }
    if (hashes.get(file) !== expected) throw new Error('compiler source differs from ' + sourceCommit + ': ' + file);
  };
}

function checkedRuntime(fqn, artifact, checkSource) {
  const runtime = artifact.deployedBytecode;
  if (!runtime || !hex.test(runtime.object)) throw new Error('missing or unlinked runtime bytecode for ' + fqn);
  if ([runtime.linkReferences, runtime.immutableReferences, artifact.immutableReferences]
    .some(refs => Object.keys(refs ?? {}).length)) {
    throw new Error('linked or immutable runtime identity cannot be verified: ' + fqn);
  }
  const sources = artifact.metadata?.sources;
  if (!sources || !Object.hasOwn(sources, fqn.split(':')[0])) throw new Error('missing compiler source metadata for ' + fqn);
  for (const [path, metadata] of Object.entries(sources)) checkSource(path, metadata.keccak256);
  return runtime.object.toLowerCase();
}

function routeTable(rows) {
  const entries = new Map();
  const owners = new Set();
  for (const [owner, selectors] of rows) {
    const normalized = address(owner);
    if (owners.has(normalized) || !Array.isArray(selectors) || !selectors.length) {
      throw new Error('duplicate or empty facet route for ' + owner);
    }
    owners.add(normalized);
    for (const value of selectors) {
      if (typeof value !== 'string' || !/^0x[0-9a-f]{8}$/i.test(value)) throw new Error('invalid route selector: ' + value);
      const selector = value.toLowerCase();
      if (entries.has(selector)) throw new Error('duplicate route for ' + selector);
      entries.set(selector, normalized);
    }
  }
  return entries;
}

export async function verifyDeployment(manifest, out, rpc) {
  const { chainId, blockNumber, sourceCommit, proxy } = manifest;
  if (![chainId, blockNumber].every(n => typeof n === 'string' && decimal.test(n)) || !hash.test(manifest.blockHash)) {
    throw new Error('expected decimal chainId and blockNumber strings and a 32-byte blockHash');
  }
  const diamond = address(manifest.diamond);
  const blockHash = manifest.blockHash.toLowerCase();
  const block = { blockHash, requireCanonical: true };
  if (BigInt(await rpc('eth_chainId', [])) !== BigInt(chainId)) throw new Error('RPC chain differs from deployment chainId');
  const header = await rpc('eth_getBlockByNumber', ['0x' + BigInt(blockNumber).toString(16), false]);
  if (header?.hash?.toLowerCase() !== blockHash || BigInt(header.number) !== BigInt(blockNumber)) {
    throw new Error('canonical block differs from deployment height or hash');
  }

  let observed;
  try {
    const bytes = await rpc('eth_call', [{ to: diamond, data: facetsSelector }, block]);
    if (!hex.test(bytes)) throw new Error('empty or invalid result');
    const decoded = execFileSync('cast', ['decode-abi', '--json', 'facets()((address,bytes4[])[])', bytes],
      { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
    observed = routeTable(JSON.parse(decoded).data[0]);
  } catch (error) {
    if (error.code === 'E2BIG') {
      throw new Error('The facets() response exceeds the OS limit for a single cast argument. ' +
        'Use a host with a larger limit or reconstruct the composition from executed cuts for an offline ABI.');
    }
    throw new Error('cannot verify the pinned diamond loupe facets(): ' + (error.stderr?.toString().trim() || error.message));
  }
  const expected = routeTable(manifest.facets.map(f => [f.address, f.selectors]));
  for (const selector of new Set([...expected.keys(), ...observed.keys()])) {
    if (expected.get(selector) !== observed.get(selector)) {
      throw new Error('loupe route mismatch for ' + selector + ': expected ' + (expected.get(selector) ?? 'absent')
        + ', observed ' + (observed.get(selector) ?? 'absent'));
    }
  }
  if (!observed.has(facetsSelector)) throw new Error('missing facets() route in the diamond loupe');

  const checkSource = committedSources(sourceCommit);
  const artifacts = new Map();
  async function identity(fqn, owner) {
    const artifact = readArtifact(out, fqn);
    const runtime = checkedRuntime(fqn, artifact, checkSource);
    const deployed = await rpc('eth_getCode', [owner, block]);
    if (typeof deployed !== 'string' || deployed.toLowerCase() !== runtime) {
      throw new Error('runtime bytecode differs at ' + owner + ' for ' + fqn);
    }
    artifacts.set(fqn, artifact);
    return { artifact: fqn, address: owner, codeHash: keccak(runtime) };
  }
  const host = await identity(proxy, diamond);
  const facets = [];
  for (const f of manifest.facets) {
    const owner = address(f.address);
    if (owner === diamond) throw new Error('unexpected self-routed facet: ' + owner);
    const verified = await identity(f.artifact, owner);
    facets.push({ ...verified, selectors: f.selectors.map(s => s.toLowerCase()).sort() });
  }
  facets.sort((a, b) => a.address.localeCompare(b.address, 'en'));
  return {
    artifacts,
    composition: { proxy, facets: facets.map(({ artifact, selectors }) => ({ artifact, selectors })) },
    provenance: { chainId, diamond, blockNumber, blockHash, sourceCommit, proxy: host, facets },
  };
}

export async function writeDeployment(manifest, out, output, transport = rpc) {
  const { artifacts, composition, provenance } = await verifyDeployment(manifest, out, transport);
  const abi = buildAbi(composition, out, (_out, name) => artifacts.get(name));
  writeModule(output, abi, provenance);
}

async function rpc(method, params) {
  const response = await fetch(process.env.RPC_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(method + ' returned HTTP ' + response.status);
  const reply = await response.json();
  if (reply.error || !Object.hasOwn(reply, 'result')) throw new Error(method + ': ' + (reply.error?.message ?? 'missing RPC result'));
  return reply.result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const [input, out, output] = process.argv.slice(2);
    if (!process.env.RPC_URL || process.argv.length !== 5) {
      throw new Error('usage: RPC_URL=... node script/abi/snapshot.mjs DEPLOYMENT.json OUT_DIR OUTPUT.ts');
    }
    await writeDeployment(JSON.parse(readFileSync(input, 'utf8')), out, output);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
