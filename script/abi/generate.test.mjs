import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildAbi, readArtifact, signature } from './generate.mjs';

const proxy = 'src/Lattice.sol:Lattice';
const alpha = 'src/Alpha.sol:Alpha';
const beta = 'src/Beta.sol:Beta';
const receive = 'src/Receive.sol:Receive';
const param = (type, name = '') => ({ type, name });
const fn = (name, inputs = [], outputs = [], stateMutability = 'view') =>
  ({ type: 'function', name, inputs, outputs, stateMutability });
const error = (name, inputs = []) => ({ type: 'error', name, inputs });
const event = (name, inputs = [], anonymous = false) => ({ type: 'event', name, inputs, anonymous });
const fallback = { type: 'fallback', stateMutability: 'payable' };
const payableReceive = { type: 'receive', stateMutability: 'payable' };
const init = fn('initialize', [], [], 'payable');
const quote = fn('quote', [], [param('uint256', 'price')]);
const exportSelectors = fn('exportSelectors', [], [param('bytes')], 'pure');
const route = (artifact, ...selectors) => ({ artifact, selectors });
const selector = (signature) => execFileSync('cast', ['sig', signature], { encoding: 'utf8' }).trim();

function fixture(t, proxyAbi = [fallback, init]) {
  const dir = mkdtempSync(join(tmpdir(), 'composition-abi-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const out = join(dir, 'out');
  function artifact(id, abi, overrides = {}) {
    const [source, name] = id.split(':');
    const file = join(out, basename(source), name + '.json');
    const methodIdentifiers = {};
    for (const item of abi.filter(i => i.type === 'function')) {
      const sig = signature(item);
      methodIdentifiers[sig] = selector(sig).slice(2);
    }
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({
      metadata: { settings: { compilationTarget: { [source]: name } } },
      abi, methodIdentifiers, ...overrides,
    }));
  }
  artifact(proxy, proxyAbi);
  return { artifact, out, dir, build: (...facets) => buildAbi({ proxy, facets }, out) };
}

test('joins a partial cut to full overloaded tuple-array ABIs and preserves native proxy entries', t => {
  const f = fixture(t, [init, fallback, { type: 'constructor', inputs: [], stateMutability: 'nonpayable' }]);
  const legs = { ...param('tuple[][2]', 'legs'), components: [
    param('address', 'who'), { ...param('tuple[]', 'rows'), components: [param('uint8', 'side')] },
  ] };
  const nested = fn('quote', [legs], [legs], 'pure');
  const hidden = fn('quote', [param('address')]);
  const canonical = 'quote((address,(uint8)[])[][2])';
  f.artifact(alpha, [nested, quote, hidden, exportSelectors, fallback]);
  const ids = [selector('quote()'), selector(canonical)];
  assert.equal(signature(nested), canonical);
  const result = f.build(route(alpha, ...ids));
  assert.deepEqual(result.filter(i => i.type === 'function'), [init, nested, quote]);
  assert.deepEqual(result.filter(i => i.type !== 'function'), [fallback]);
  assert.deepEqual(result, f.build(route(alpha, ...ids.reverse())));
});

test('zero selector requires the known Receive artifact and a payable receive entry', t => {
  const f = fixture(t);
  f.artifact(receive, [payableReceive, exportSelectors]);
  assert.deepEqual(f.build().filter(i => i.type === 'receive'), []);
  const result = f.build(route(receive, '0x00000000'));
  assert.deepEqual(result.filter(i => i.type === 'receive'), [payableReceive]);
  assert.deepEqual(result.filter(i => i.type === 'fallback'), [fallback]);
  f.artifact(alpha, [payableReceive]);
  assert.throws(() => f.build(route(alpha, '0x00000000')), /0x00000000.*Alpha/);
  f.artifact(receive, [exportSelectors]);
  assert.throws(() => f.build(route(receive, '0x00000000')), /0x00000000.*Receive/);
});

test('diamond Add, Replace and Remove states resolve fresh metadata for the same selector', t => {
  const f = fixture(t);
  const newQuote = fn('quote', [], [param('bytes32', 'value')], 'pure');
  f.artifact(alpha, [quote, error('OldError')]);
  f.artifact(beta, [newQuote, error('NewError')]);
  const id = selector('quote()');
  const untouched = f.build();
  const added = f.build(route(alpha, id));
  const replaced = f.build(route(beta, id));
  assert.deepEqual(added.find(i => i.name === 'quote'), quote);
  assert.deepEqual(replaced.find(i => i.name === 'quote'), newQuote);
  assert.ok(replaced.some(i => i.name === 'NewError'));
  assert.ok(!replaced.some(i => i.name === 'OldError'));
  assert.deepEqual(f.build(), untouched);
  assert.ok(!untouched.some(i => i.name === 'quote'));
});

test('merges decoding candidates by canonical signature, preserving indexed flags and names', t => {
  const shared = event('Shared', [{ ...param('address', 'proxyOwner'), indexed: true }]);
  const denied = error('Denied', [{ ...param('tuple[]', 'rows'), components: [param('bytes32')] }]);
  const f = fixture(t, [fallback, init, shared, denied]);
  const alphaDenied = error('Denied', [{ ...param('tuple[]', 'items'), components: [param('bytes32', 'id')] }]);
  const alphaFn = fn('a');
  const betaFn = fn('b');
  f.artifact(alpha, [alphaFn, alphaDenied, event('Shared', [{ ...param('address', 'sender'), indexed: true }])]);
  f.artifact(beta, [betaFn, denied, shared]);
  const a = route(alpha, selector('a()'));
  const b = route(beta, selector('b()'));
  const result = f.build(b, a);
  assert.deepEqual(result, f.build(a, b));
  assert.deepEqual(result.filter(i => i.type === 'event'), [shared]);
  const errors = result.filter(i => i.type === 'error');
  assert.equal(errors.length, 1);
  assert.equal(errors[0].inputs[0].name, 'rows');
  assert.equal(errors[0].inputs[0].components[0].name, 'id');
});

test('merging metadata preserves verified input artifacts and avoids duplicate tuple field names', t => {
  const f = fixture(t);
  const shape = (...names) => error('Problem', [{
    ...param('tuple', 'details'), components: names.map(name => param('uint256', name)),
  }]);
  const original = shape('sender', '', '');
  f.artifact(proxy, [init, original]);
  f.artifact(alpha, [quote, shape('who', 'sender', 'amount')]);
  const verified = new Map([proxy, alpha].map(source => [source, readArtifact(f.out, source)]));
  const abi = buildAbi({ proxy, facets: [route(alpha, selector('quote()'))] }, f.out,
    (_outDir, source) => verified.get(source));
  assert.deepEqual(abi.find(i => i.type === 'error'), shape('sender', '', 'amount'));
  assert.deepEqual(verified.get(proxy).abi[1], original);
});

test('incompatible event metadata and colliding error selectors identify both source artifacts', t => {
  const shared = event('E', [{ ...param('uint256'), indexed: true }]);
  const f = fixture(t, [init, shared, error('burn', [param('uint256')])]);
  const id = selector('quote()');
  for (const other of [
    event('E', [{ ...param('uint256'), indexed: false }]),
    event('E', shared.inputs, true),
    error('collate_propagate_storage', [param('bytes16')]),
  ]) {
    f.artifact(alpha, [quote, other]);
    assert.throws(() => f.build(route(alpha, id)), err =>
      err.message.includes(proxy) && err.message.includes(alpha) &&
      err.message.includes(other.type === 'event' ? 'E(uint256)' : '0x42966c68'));
  }
});

test('rejects duplicate, conflicting, unknown and ambiguous selector ownership', t => {
  const f = fixture(t);
  const id = selector('quote()');
  f.artifact(alpha, [quote, init]);
  f.artifact(beta, [quote]);
  const a = route(alpha, id);
  assert.throws(() => f.build(a, route(beta, id)), err =>
    [id, alpha, beta].every(v => err.message.includes(v)));
  assert.throws(() => f.build(a, a), err => err.message.includes(id));
  assert.throws(() => f.build(route(alpha, selector('initialize()'))), err =>
    [alpha, proxy, selector('initialize()')].every(v => err.message.includes(v)));
  assert.throws(() => f.build(route(alpha, '0x11223344')), /0x11223344.*Alpha/);
  assert.throws(() => f.build(route(alpha, 'abcd')), /abcd/);
  f.artifact(alpha, [quote, fn('other')], { methodIdentifiers: { 'quote()': id.slice(2), 'other()': id.slice(2) } });
  assert.throws(() => f.build(a), err => [id, alpha].every(v => err.message.includes(v)));
  f.artifact(alpha, [quote, fn('quote', [], [param('bytes32')], 'pure')]);
  assert.throws(() => f.build(a), err => [id, alpha].every(v => err.message.includes(v)));
  f.artifact(alpha, [], { methodIdentifiers: { 'quote()': id.slice(2) } });
  assert.throws(() => f.build(a), err => [id, alpha].every(v => err.message.includes(v)));
});

test('resolves Foundry-disambiguated artifact paths and rejects duplicate build targets', t => {
  const f = fixture(t);
  const other = 'src/extension/Alpha.sol:Alpha';
  f.artifact(other, [quote]);
  const base = join(f.out, 'Alpha.sol', 'Alpha.json');
  const nested = join(f.out, 'extension', 'Alpha.sol', 'Alpha.json');
  mkdirSync(dirname(nested), { recursive: true });
  writeFileSync(nested, readFileSync(base));
  assert.throws(() => readArtifact(f.out, other), /Ambiguous artifact.*Alpha/);
  f.artifact(alpha, [fn('other')]);
  assert.deepEqual(readArtifact(f.out, other).abi, [quote]);
  assert.deepEqual(readArtifact(f.out, alpha).abi, [fn('other')]);
});

test('CLI validates artifact identity before replacing a generated module', t => {
  const f = fixture(t);
  f.artifact(alpha, [quote]);
  const input = join(f.dir, 'composition.json');
  const output = join(f.dir, 'generated', 'abi', 'diamondAbi.ts');
  const command = fileURLToPath(new URL('./generate.mjs', import.meta.url));
  const invoke = (facets) => {
    writeFileSync(input, JSON.stringify({ proxy, facets }));
    return spawnSync(process.execPath, [command, input, f.out, output], { encoding: 'utf8' });
  };
  const a = route(alpha, selector('quote()'));
  assert.equal(invoke([a]).status, 0);
  const first = readFileSync(output, 'utf8');
  assert.match(first, /export const diamondAbi = \[/);
  assert.match(first, /\] as const;/);
  assert.equal(invoke([a]).status, 0);
  assert.equal(readFileSync(output, 'utf8'), first);
  for (const bad of ['missing/Alpha.sol:Alpha', beta, '../src/Alpha.sol:Alpha']) {
    const failure = invoke([route(bad, selector('quote()'))]);
    assert.notEqual(failure.status, 0);
    assert.ok(failure.stderr.includes(bad));
    assert.equal(readFileSync(output, 'utf8'), first);
  }
});
