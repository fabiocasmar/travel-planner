import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { sha256 } from './runtime.mjs';

// Compare the actual package directories, including nested dependencies.
// npm's hidden lock can survive a manual edit or a partially copied install.
function checkPackages(cloud) {
  const read = path => {
    const file = join(cloud, path);
    if (!lstatSync(file).isFile()) throw new Error();
    return JSON.parse(readFileSync(file, 'utf8'));
  };
  const lock = read('package-lock.json').packages;
  if (!lock['node_modules/firebase-admin'] || !lock['node_modules/jose']) throw new Error();
  const missing = new Set(Object.keys(lock).filter(Boolean));
  function inspect(folder, scope = '') {
    const directory = join(cloud, folder);
    if (!lstatSync(directory).isDirectory()) throw new Error();
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      if (!entry.isDirectory()) throw new Error();
      const path = folder + '/' + entry.name;
      if (!scope && entry.name.startsWith('@')) {
        inspect(path, entry.name + '/');
        continue;
      }
      if (!missing.delete(path)) throw new Error();
      const installed = read(path + '/package.json');
      const pinned = lock[path];
      if (typeof pinned.version !== 'string' || !pinned.version || installed.version !== pinned.version
        || installed.name !== (pinned.name ?? scope + entry.name)) throw new Error();
      if (existsSync(join(cloud, path, 'node_modules'))) inspect(path + '/node_modules');
    }
  }
  inspect('node_modules');
  if (missing.size) throw new Error();
}

// Git status can omit changes to files marked assume-unchanged. Inspect the
// actual source bytes on both sides, including the test driver and rules.
function runtimeFiles(directory, git) {
  const entries = git('ls-tree', '-rz', 'HEAD', '--', 'cloud', 'src', 'scripts').split('\0').filter(Boolean);
  const algorithm = git('rev-parse', '--show-object-format');
  const hashes = {};
  for (const entry of entries) {
    const tab = entry.indexOf('\t');
    const header = entry.slice(0, tab);
    const name = entry.slice(tab + 1);
    const config = ['cloud/firestore.rules', 'cloud/package.json', 'cloud/package-lock.json'].includes(name);
    if (!config && !name.endsWith('.mjs')) continue;
    const path = join(directory, name);
    if (!lstatSync(path).isFile() || realpathSync(path) !== path) throw new Error();
    const bytes = readFileSync(path);
    const blob = createHash(algorithm).update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
    if (blob !== header.split(' ')[2]) throw new Error();
    if (config || /^cloud\/(?:tests\/|rehearsal\/|test\.mjs$)/.test(name)) continue;
    if (!/^(?:cloud|src|scripts)\/[a-zA-Z0-9_./-]+\.mjs$/.test(name)) throw new Error();
    hashes[name] = sha256(bytes);
  }
  if (!hashes['cloud/private-host.mjs']) throw new Error();
  return hashes;
}

function version(directory) {
  const git = (...args) => execFileSync('git', ['--no-replace-objects', '--no-optional-locks', ...args],
    { cwd: directory, encoding: 'utf8', stdio: 'pipe' }).trim();
  if (realpathSync(git('rev-parse', '--show-toplevel')) !== directory
      || git('status', '--porcelain', '--untracked-files=normal', '--', 'cloud', 'src', 'scripts')
      || !existsSync(join(directory, 'cloud/private-host.mjs'))) {
    throw new Error('Prepare a clean checkout with the locked cloud dependencies.');
  }
  try {
    checkPackages(join(directory, 'cloud'));
  } catch {
    throw new Error('Install the locked cloud dependencies in each checkout.');
  }
  let files;
  try {
    files = runtimeFiles(directory, git);
  } catch {
    throw new Error('Prepare a clean checkout with all required runtime modules.');
  }
  return { revision: git('rev-parse', 'HEAD'), tree: git('rev-parse', 'HEAD^{tree}'), files };
}

// This command executes server code in both checkouts. A previous release is
// always chosen explicitly by the operator, never by a web request or CI event.
export function rehearsal(root, args) {
  if (!args.length) return null;
  if (args[0] !== '--rollback' || args.length !== 2 || !args[1]) {
    throw new Error('Pass exactly one trusted previous checkout to test:rollback.');
  }
  const previous = realpathSync(args[1]);
  const candidate = realpathSync(root);
  const { revision: before, tree: beforeTree, files: beforeFiles } = version(previous);
  const { revision: after, tree: afterTree, files: afterFiles } = version(candidate);
  if (before === after) throw new Error('The two checkouts must use different commits.');
  if (beforeTree === afterTree) throw new Error('The two checkouts must use different trees.');
  const rules = dir => readFileSync(join(dir, 'cloud/firestore.rules'));
  if (!rules(previous).equals(rules(candidate))) {
    throw new Error('Rehearse changed Firestore rules separately before testing application rollback.');
  }
  const candidates = new Set([...Object.keys(beforeFiles), ...Object.keys(afterFiles)]);
  if (![...candidates].some(name => beforeFiles[name] !== afterFiles[name])) {
    throw new Error('Exercise different runtime modules in the two checkouts.');
  }
  return { previous, before, after, beforeTree, afterTree, beforeFiles, afterFiles };
}
