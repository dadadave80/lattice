// Use the emitted module for all calldata and ABI decoding. Foundry executes requests in its local EVM.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { signature } from './generate.mjs';

const stage = mkdtempSync('deployments/.abi-integration.');
const spender = '0x000000000000000000000000000000000000beef';
const owner = '0x000000000000000000000000000000000000ca11';
const zero = '0x0000000000000000000000000000000000000000';
const cast = (...args) => execFileSync('cast', args, { encoding: 'utf8' }).trim();
const decode = (...args) => JSON.parse(cast(...args, '--json')).data;

function testDiamond(recipe, abi) {
  function item(type, name) {
    const matches = abi.filter(entry => entry.type === type && entry.name === name);
    assert.equal(matches.length, 1, `${recipe}: expected one ${type} ${name}`);
    return matches[0];
  }
  const method = name => item('function', name);
  const calldata = (name, ...args) => cast('calldata', signature(method(name)), ...args);
  // Outputs may themselves be nested tuples (facets() returns a tuple array).
  function returns(name, data) {
    const entry = method(name);
    const outputs = signature({ name: '', inputs: entry.outputs });
    return decode('decode-abi', signature(entry) + outputs, data);
  }
  const calls = [
    calldata('symbol'), calldata('facets'), calldata('approve', spender, '17'), calldata('approve', zero, '1'),
  ];
  const evidence = stage + '/observed.json';
  execFileSync('forge', ['script', 'test/helpers/ExerciseComposition.s.sol:ExerciseComposition',
    '--sig', 'run(string,bytes[],string)', recipe, '[' + calls.join(',') + ']', evidence, '--non-interactive'],
    { stdio: 'inherit', env: { ...process.env, FOUNDRY_PROFILE: 'ci' } });
  const result = JSON.parse(readFileSync(evidence, 'utf8'));
  const facets = returns('facets', result.loupe)[0];
  const routed = facets.flatMap(([, selectors]) => selectors);
  const routeOwner = name => {
    const selector = cast('sig', signature(method(name)));
    return facets.find(([, selectors]) => selectors.includes(selector))[0];
  };
  // Pausable replaces only the two movement routes; the base facet retains approve.
  assert.equal(routeOwner('transfer'), routeOwner('transferFrom'));
  assert.equal(routeOwner('transfer') === routeOwner('approve'), recipe === 'erc20');
  const direct = JSON.parse(readFileSync('out/Lattice.sol/Lattice.json', 'utf8')).methodIdentifiers;
  const expected = routed.filter(selector => selector !== '0x00000000').concat(Object.values(direct).map(s => '0x' + s));
  const functions = abi.filter(entry => entry.type === 'function').map(entry => cast('sig', signature(entry)));
  assert.deepEqual(functions.sort(), expected.sort(), recipe + ': all callable selectors');
  assert.equal(abi.some(entry => entry.type === 'receive'), result.receives);
  assert.equal(routed.includes('0x00000000'), result.receives);
  assert.equal(abi.some(entry => entry.name === 'pause'), recipe === 'erc20-pausable');
  assert.deepEqual(returns('symbol', result.read), ['EXM']);
  assert.deepEqual(returns('approve', result.write), [true]);

  const event = item('event', 'Approval');
  assert.equal(result.topics[0], cast('sig-event', signature(event)));
  const fields = event.inputs.map(p => p.type + (p.indexed ? ' indexed' : '') + ' ' + p.name);
  const args = decode('decode-event', '--sig', event.name + '(' + fields.join(',') + ')',
    '--topics', result.topics.join(','), result.data);
  assert.deepEqual(args.map(arg => arg.toLowerCase()), [owner, spender, '17']);
  const error = signature(item('error', 'ERC20InvalidSpender'));
  assert.equal(result.revert.slice(0, 10), cast('sig', error));
  assert.deepEqual(decode('decode-error', '--sig', error, result.revert), [zero]);
}

try {
  for (const recipe of ['erc20', 'erc20-pausable']) {
    const output = stage + '/' + recipe + '.ts';
    execFileSync('bash', ['script/abi/recipe.sh', recipe, output], { stdio: 'inherit' });
    const repeated = stage + '/' + recipe + '-again.ts';
    execFileSync('bash', ['script/abi/recipe.sh', recipe, repeated], { stdio: 'inherit' });
    assert.deepEqual(readFileSync(output), readFileSync(repeated), recipe + ': reproducible module');
    const { diamondAbi } = await import(pathToFileURL(resolve(output)));
    testDiamond(recipe, diamondAbi);
    console.log(recipe + ': generated ABI matches live routes and decoded read, write, event and revert');
  }
  copyFileSync('script/abi/consumer.test.ts', stage + '/consumer.ts');
  execFileSync(process.env.TSC || 'tsc', [
    '--noEmit', '--strict', '--target', 'ES2022', '--module', 'esnext', '--moduleResolution', 'bundler',
    stage + '/consumer.ts',
  ], { stdio: 'inherit' });
} finally {
  rmSync(stage, { recursive: true, force: true });
}
