import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { runtimeFiles } from './sources.mjs';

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

function version(directory) {
  const git = (...args) => execFileSync('git', ['--no-replace-objects', '--no-optional-locks', '-c', 'core.fsmonitor=false', ...args],
    { cwd: directory, encoding: 'utf8', stdio: 'pipe', env: { ...process.env, GIT_NO_LAZY_FETCH: '1' } }).trim();
  if (realpathSync(git('rev-parse', '--show-toplevel')) !== directory
      || !existsSync(join(directory, 'cloud/private-host.mjs'))) {
    throw new Error('Prepare a clean checkout with the locked cloud dependencies.');
  }
  try {
    checkPackages(join(directory, 'cloud'));
  } catch {
    throw new Error('Install the locked cloud dependencies in each checkout.');
  }
  let sources;
  try {
    sources = runtimeFiles(directory, git);
  } catch {
    throw new Error('Use a clean checkout without custom filters. Check line endings and tracked source files.');
  }
  return { revision: git('rev-parse', 'HEAD'), tree: git('rev-parse', 'HEAD^{tree}'), ...sources };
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
  const { revision: before, tree: beforeTree, files: beforeFiles, rules: beforeRules } = version(previous);
  const { revision: after, tree: afterTree, files: afterFiles, rules: afterRules } = version(candidate);
  if (before === after) throw new Error('The two checkouts must use different commits.');
  if (beforeTree === afterTree) throw new Error('The two checkouts must use different trees.');
  if (beforeRules !== afterRules) {
    throw new Error('Rehearse changed Firestore rules separately before testing application rollback.');
  }
  const candidates = new Set([...Object.keys(beforeFiles), ...Object.keys(afterFiles)]);
  if (![...candidates].some(name => beforeFiles[name]?.content !== afterFiles[name]?.content)) {
    throw new Error('Exercise different runtime modules in the two checkouts.');
  }
  return { previous, before, after, beforeTree, afterTree, beforeFiles, afterFiles };
}
