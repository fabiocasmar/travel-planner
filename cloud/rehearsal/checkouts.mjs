import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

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

// These entry points are exercised by both the restore and rollback phases.
// A change to the harness, tests, browser bundle or documentation proves
// nothing about which server or backup implementation was exercised.
export const runtimeModules = Object.freeze([
  'cloud/access.mjs', 'cloud/library.mjs', 'cloud/plans.mjs', 'cloud/private-host.mjs', 'cloud/records.mjs',
  'src/domain/ledger.mjs', 'src/domain/trips.mjs', 'src/domain/validation.mjs',
]);

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function runtimeFiles(directory, git) {
  const blobs = new Map(git('ls-tree', 'HEAD', '--', ...runtimeModules).split('\n').map(line => {
    const [header, name] = line.split('\t');
    return [name, header.split(' ')[2]];
  }));
  const algorithm = git('rev-parse', '--show-object-format');
  const hashes = {};
  for (const name of runtimeModules) {
    const path = join(directory, name);
    if (!blobs.has(name) || !lstatSync(path).isFile() || realpathSync(path) !== path) throw new Error();
    const bytes = readFileSync(path);
    // Compare the bytes that Node will load even if git status skipped a file.
    const blob = createHash(algorithm).update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
    if (blob !== blobs.get(name)) throw new Error();
    hashes[name] = sha256(bytes);
  }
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
  const { revision: before, tree: beforeTree, files: oldFiles } = version(previous);
  const { revision: after, tree: afterTree, files: newFiles } = version(candidate);
  if (before === after) throw new Error('The two checkouts must use different commits.');
  if (beforeTree === afterTree) throw new Error('The two checkouts must use different trees.');
  const rules = dir => readFileSync(join(dir, 'cloud/firestore.rules'));
  if (!rules(previous).equals(rules(candidate))) {
    throw new Error('Rehearse changed Firestore rules separately before testing application rollback.');
  }
  const changedModules = runtimeModules.filter(name => oldFiles[name] !== newFiles[name]);
  if (!changedModules.length) throw new Error('Exercise different runtime modules in the two checkouts.');
  const beforeRuntime = sha256(JSON.stringify(oldFiles));
  const afterRuntime = sha256(JSON.stringify(newFiles));
  return { previous, before, after, beforeTree, afterTree, beforeRuntime, afterRuntime, changedModules };
}
