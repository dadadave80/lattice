import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { pathToFileURL } from 'node:url';

const RECEIVE = 'src/Receive.sol:Receive';
const ZERO = '0x00000000';
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;

export function readArtifact(outDir, qualifiedName) {
  if (typeof qualifiedName !== 'string' || !/^[^:\\]+\.sol:[\w$]+$/.test(qualifiedName)) {
    throw new Error(`Expected a fully qualified artifact name, got ${qualifiedName}`);
  }
  const [source, name] = qualifiedName.split(':');
  if (posix.isAbsolute(source) || posix.normalize(source) !== source || source.startsWith('../')) {
    throw new Error(`Invalid artifact source path: ${qualifiedName}`);
  }
  // Foundry adds source-directory components to disambiguate equal artifact basenames.
  const parts = source.split('/');
  let artifact;
  let matchedPath;
  for (let i = parts.length - 1; i >= 0; --i) {
    const path = join(outDir, ...parts.slice(i), name + '.json');
    let candidate;
    try {
      candidate = JSON.parse(readFileSync(path, 'utf8'));
    } catch (cause) {
      if (cause.code === 'ENOENT') continue;
      throw new Error(`Cannot load ${qualifiedName} from ${path}: ${cause.message}`);
    }
    const target = candidate.metadata?.settings?.compilationTarget ?? {};
    if (Object.keys(target).length !== 1 || target[source] !== name) continue;
    if (artifact) throw new Error(`Ambiguous artifact ${qualifiedName}: ${matchedPath} and ${path}. Clean and rebuild.`);
    artifact = candidate;
    matchedPath = path;
  }
  if (!artifact) throw new Error(`No build artifact for compilation target ${qualifiedName} in ${outDir}`);
  if (!Array.isArray(artifact.abi) || !artifact.methodIdentifiers ||
      typeof artifact.methodIdentifiers !== 'object' || Array.isArray(artifact.methodIdentifiers)) {
    throw new Error(`Missing ABI or methodIdentifiers in ${qualifiedName}`);
  }
  return artifact;
}

function canonicalType(parameter) {
  if (parameter.type.startsWith('tuple')) {
    return '(' + parameter.components.map(canonicalType).join(',') + ')' + parameter.type.slice(5);
  }
  return parameter.type;
}

export function signature(item) {
  return item.name + '(' + item.inputs.map(canonicalType).join(',') + ')';
}

function normalizeSelector(raw, source) {
  if (typeof raw !== 'string' || !/^0x[\da-fA-F]{8}$/.test(raw)) {
    throw new Error(`Invalid selector ${raw} in ${source}; expected 0x and eight hex digits`);
  }
  return raw.toLowerCase();
}

function indexFunctions(artifact, source) {
  const signatures = new Map();
  for (const item of artifact.abi.filter(i => i.type === 'function')) {
    const sig = signature(item);
    if (signatures.has(sig)) {
      throw new Error(`Ambiguous ABI for ${sig} in ${source} (selector 0x${artifact.methodIdentifiers[sig]})`);
    }
    signatures.set(sig, item);
  }
  const functions = new Map();
  for (const [sig, raw] of Object.entries(artifact.methodIdentifiers)) {
    const selector = normalizeSelector('0x' + raw, source);
    if (functions.has(selector)) {
      throw new Error(`Ambiguous selector ${selector} in ${source}: ${signature(functions.get(selector))} and ${sig}`);
    }
    const item = signatures.get(sig);
    if (!item) throw new Error(`Missing ABI for selector ${selector} in ${source} (${sig})`);
    functions.set(selector, item);
  }
  for (const sig of signatures.keys()) {
    if (!Object.hasOwn(artifact.methodIdentifiers, sig)) {
      throw new Error(`Missing compiler method identifier for ${sig} in ${source}`);
    }
  }
  return functions;
}

function fillParameterNames(preferred, other) {
  for (const [index, parameter] of preferred.entries()) {
    const candidate = other[index].name;
    if (!parameter.name && candidate && !preferred.some(p => p.name === candidate)) {
      parameter.name = candidate;
    }
    if (parameter.components) fillParameterNames(parameter.components, other[index].components);
  }
}

// The proxy gets name precedence, followed by facets in fully qualified name order.
// Within identical wire layouts preserve the first nonempty name at each tuple position.
function mergeDecoders(artifacts) {
  const entries = new Map();
  const errors = new Map();
  for (const [source, artifact] of artifacts) {
    for (const item of artifact.abi.filter(i => i.type === 'event' || i.type === 'error')) {
      const sig = signature(item);
      const key = item.type + ' ' + sig;
      const existing = entries.get(key);
      if (existing) {
        if (item.type === 'event' && (item.anonymous !== existing.item.anonymous ||
            item.inputs.some((p, i) => p.indexed !== existing.item.inputs[i].indexed))) {
          throw new Error(`Incompatible event ${sig} in ${existing.source} and ${source}`);
        }
        fillParameterNames(existing.item.inputs, item.inputs);
        continue;
      }
      if (item.type === 'error') {
        const selector = execFileSync('cast', ['sig', sig], { encoding: 'utf8' }).trim();
        const conflict = errors.get(selector);
        if (conflict) {
          throw new Error(`Error selector ${selector} collides: ${conflict.sig} in ${conflict.source} and ${sig} in ${source}`);
        }
        errors.set(selector, { sig, source });
      }
      entries.set(key, { item: structuredClone(item), source });
    }
  }
  return Array.from(entries.values(), entry => entry.item);
}

export function buildAbi(composition, outDir, load = readArtifact) {
  const { proxy, facets } = composition;
  if (!Array.isArray(facets)) throw new Error('Composition must supply a facets array');
  const proxyArtifact = load(outDir, proxy);
  const artifacts = new Map([[proxy, proxyArtifact]]);
  const functions = new Map();
  const owners = new Map();
  const abi = [];

  function claim(selector, source) {
    if (owners.has(selector)) {
      throw new Error(`Selector ${selector} claimed by both ${owners.get(selector)} and ${source}`);
    }
    owners.set(selector, source);
  }

  for (const [selector, item] of indexFunctions(proxyArtifact, proxy)) {
    claim(selector, proxy);
    abi.push(item);
  }
  for (const item of proxyArtifact.abi.filter(i => i.type === 'receive' || i.type === 'fallback')) {
    if (item.type === 'receive') claim(ZERO, proxy);
    abi.push(item);
  }

  for (const { artifact: source, selectors } of [...facets].sort((a, b) => compare(a.artifact, b.artifact))) {
    if (!Array.isArray(selectors) || selectors.length === 0) {
      throw new Error(`Expected installed selectors for ${source}`);
    }
    if (!artifacts.has(source)) artifacts.set(source, load(outDir, source));
    const artifact = artifacts.get(source);
    if (!functions.has(source)) functions.set(source, indexFunctions(artifact, source));
    for (const raw of selectors) {
      const selector = normalizeSelector(raw, source);
      claim(selector, source);
      if (selector === ZERO) {
        const receives = artifact.abi.filter(i => i.type === 'receive' && i.stateMutability === 'payable');
        if (source !== RECEIVE || receives.length !== 1 || functions.get(source).has(ZERO)) {
          throw new Error(`Unresolved receive route ${ZERO} in ${source}; expected a payable receive in ${RECEIVE}`);
        }
        abi.push(receives[0]);
      } else {
        const item = functions.get(source).get(selector);
        if (!item) throw new Error(`Unresolved selector ${selector} in ${source}`);
        abi.push(item);
      }
    }
  }
  abi.push(...mergeDecoders(artifacts));
  const key = item => item.type + ' ' + (item.name ? signature(item) : '');
  return abi.sort((a, b) => compare(key(a), key(b)));
}

export function writeModule(outputPath, abi, deployment) {
  let contents = 'export const diamondAbi = ' + JSON.stringify(abi, null, 2) + ' as const;\n';
  if (deployment !== undefined) {
    contents += '\nexport const deployment = ' + JSON.stringify(deployment, null, 2) + ' as const;\n';
  }
  mkdirSync(dirname(outputPath), { recursive: true });
  const temporary = outputPath + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(temporary, contents, { flag: 'wx' });
    renameSync(temporary, outputPath);
  } finally {
    rmSync(temporary, { force: true });
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    if (process.argv.length !== 5) throw new Error('Usage: node generate.mjs INPUT_JSON OUT_DIR OUTPUT_TS');
    const [, , inputPath, outDir, outputPath] = process.argv;
    const composition = JSON.parse(readFileSync(inputPath, 'utf8'));
    writeModule(outputPath, buildAbi(composition, outDir));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
