import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { verifyDeployment, writeDeployment } from './snapshot.mjs';

const proxy = 'src/Lattice.sol:Lattice';
const facet = 'lib/diamond-lib/src/facets/DiamondLoupeFacet.sol:DiamondLoupeFacet';
const diamond = '0x' + '12'.repeat(20);
const address = '0x' + '34'.repeat(20);
const blockHash = '0x' + 'ab'.repeat(32);
const selector = '0x7a0ed627';
const cast = (...args) => execFileSync('cast', args, { encoding: 'utf8' }).trim();

function fixture(t) {
  const out = mkdtempSync(join(tmpdir(), 'lattice-snapshot-'));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const sourceCommit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  function artifact(name, code, sourceHash, runtimeFields = {}) {
    const [source, contract] = name.split(':');
    const dir = join(out, basename(source));
    mkdirSync(dir, { recursive: true });
    if (!sourceHash) {
      const bytes = execFileSync('git', source.startsWith('lib/diamond-lib/')
        ? ['-C', 'lib/diamond-lib', 'show', 'HEAD:' + source.slice('lib/diamond-lib/'.length)]
        : ['show', sourceCommit + ':' + source]);
      sourceHash = cast('keccak', '0x' + bytes.toString('hex'));
    }
    writeFileSync(join(dir, contract + '.json'), JSON.stringify({
      metadata: { settings: { compilationTarget: { [source]: contract } }, sources: { [source]: { keccak256: sourceHash } } },
      abi: name === facet ? [{ type: 'function', name: 'facets', inputs: [], outputs: [], stateMutability: 'view' }] : [],
      methodIdentifiers: name === facet ? { 'facets()': selector.slice(2) } : {},
      deployedBytecode: { object: code, ...runtimeFields },
    }));
  }
  artifact(proxy, '0x6001');
  artifact(facet, '0x6002');
  const manifest = { chainId: '31337', blockNumber: '42', blockHash, diamond, sourceCommit, proxy,
    facets: [{ artifact: facet, address, selectors: [selector] }] };
  const encoded = cast('abi-encode', 'f((address,bytes4[])[])', '[(' + address + ',[' + selector + '])]');
  async function rpc(method, params) {
    switch (method) {
      case 'eth_chainId': return '0x7a69';
      case 'eth_getBlockByNumber':
        assert.deepEqual(params, ['0x2a', false]);
        return { hash: blockHash, number: '0x2a' };
      case 'eth_call':
        assert.deepEqual(params, [{ to: diamond, data: selector }, { blockHash, requireCanonical: true }]);
        return encoded;
      case 'eth_getCode':
        assert.deepEqual(params[1], { blockHash, requireCanonical: true });
        assert.ok([diamond, address].includes(params[0]));
        return params[0] === diamond ? '0x6001' : '0x6002';
      default: throw new Error('unexpected RPC ' + method);
    }
  }
  return { out, manifest, artifact, verify: (transport = rpc) => verifyDeployment(manifest, out, transport), rpc };
}

test('binds proxy, all routes and gitlink-pinned sources to one canonical block hash', async t => {
  const { manifest, verify } = fixture(t);
  const { provenance, composition } = await verify();
  assert.deepEqual(composition, { proxy, facets: [{ artifact: facet, selectors: [selector] }] });
  assert.equal(provenance.blockHash, blockHash);
  assert.equal(provenance.sourceCommit, manifest.sourceCommit);
  assert.equal(provenance.proxy.codeHash, cast('keccak', '0x6001'));
  assert.equal(provenance.facets[0].codeHash, cast('keccak', '0x6002'));
});

test('rejects another chain, a reorganized block, a missing loupe or stale code', async t => {
  const { verify, rpc } = fixture(t);
  for (const [method, result, error] of [
    ['eth_chainId', '0x1', /chain/i], ['eth_getBlockByNumber', null, /block/i],
    ['eth_getBlockByNumber', { number: '0x2a', hash: '0x' + '00'.repeat(32) }, /block/i],
    ['eth_getCode', '0x', /runtime/i], ['eth_call', '0x', /loupe/i],
  ]) {
    await assert.rejects(verify((m, p) => m === method ? result : rpc(m, p)), error);
  }
  await assert.rejects(verify((m, p) => m === 'eth_getCode' && p[0] === address ? '0x6009' : rpc(m, p)), /runtime/i);
});

test('explains the OS argument limit for an oversized loupe response', async t => {
  const { verify, rpc } = fixture(t);
  // Exceeds both the per-argument Linux limit and macOS ARG_MAX.
  const oversized = '0x' + '00'.repeat(2 * 1024 * 1024);
  await assert.rejects(verify((method, params) => method === 'eth_call' ? oversized : rpc(method, params)),
    /facets\(\) response exceeds the OS limit.*single cast argument.*offline ABI/);
});

test('requires exact selector ownership, including extra and missing facets or selectors', async t => {
  const { manifest, verify } = fixture(t);
  manifest.facets[0].selectors.push('0x00000000');
  await assert.rejects(verify(), /route/i);
  manifest.facets = [];
  await assert.rejects(verify(), /route/i);
  manifest.facets = [{ address: '0x' + '56'.repeat(20), artifact: facet, selectors: [selector] }];
  await assert.rejects(verify(), /route/i);
});

test('fails closed on stale source provenance, unresolved linking or immutable references', async t => {
  const { verify, artifact } = fixture(t);
  for (const fields of [
    { immutableReferences: { '10': [{ start: 1, length: 32 }] } },
    { linkReferences: { 'Foo.sol': { Foo: [{ start: 1, length: 20 }] } } },
  ]) {
    artifact(facet, '0x6002', undefined, fields);
    await assert.rejects(verify(), /immutable|link/i);
  }
  artifact(facet, '0x6002', '0x' + '00'.repeat(32));
  await assert.rejects(verify(), /source/i);
});


test('writes deployment evidence with the generated ABI and preserves it if verification later fails', async t => {
  const { out, manifest, rpc } = fixture(t);
  const output = join(out, 'verified.ts');
  await writeDeployment(manifest, out, output, rpc);
  const generated = readFileSync(output, 'utf8');
  assert.match(generated, /export const diamondAbi = /);
  assert.match(generated, /export const deployment = /);
  assert.ok(generated.includes(manifest.sourceCommit) && generated.includes(manifest.blockHash));
  manifest.facets[0].selectors = ['0x99999999'];
  await assert.rejects(writeDeployment(manifest, out, output, rpc), /route mismatch/);
  assert.equal(readFileSync(output, 'utf8'), generated);
});
