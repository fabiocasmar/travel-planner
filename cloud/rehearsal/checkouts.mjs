import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

function version(directory) {
  const git = (...args) => execFileSync('git', ['--no-replace-objects', '--no-optional-locks', ...args],
    { cwd: directory, encoding: 'utf8', stdio: 'pipe' }).trim();
  if (realpathSync(git('rev-parse', '--show-toplevel')) !== directory
      || git('status', '--porcelain', '--untracked-files=normal', '--', 'cloud', 'src', 'scripts')
      || !existsSync(join(directory, 'cloud/private-host.mjs'))) {
    throw new Error('Prepare a clean checkout with the locked cloud dependencies.');
  }
  const read = name => JSON.parse(readFileSync(join(directory, 'cloud', name), 'utf8'));
  try {
    const locked = read('package-lock.json').packages;
    for (const pkg of ['node_modules/firebase-admin', 'node_modules/jose']) {
      const actual = read(pkg + '/package.json').version;
      if (!actual || actual !== locked[pkg].version) throw new Error();
    }
  } catch {
    throw new Error('Install the locked cloud dependencies in each checkout.');
  }
  return { revision: git('rev-parse', 'HEAD'), tree: git('rev-parse', 'HEAD^{tree}') };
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
  const { revision: before, tree: beforeTree } = version(previous);
  const { revision: after, tree: afterTree } = version(candidate);
  if (before === after) throw new Error('The two checkouts must use different commits.');
  if (beforeTree === afterTree) throw new Error('The two checkouts must use different trees.');
  const rules = dir => readFileSync(join(dir, 'cloud/firestore.rules'));
  if (!rules(previous).equals(rules(candidate))) {
    throw new Error('Rehearse changed Firestore rules separately before testing application rollback.');
  }
  return { previous, before, after, beforeTree, afterTree };
}
