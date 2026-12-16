import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

function version(directory) {
  const git = (...args) => execFileSync('git', ['--no-optional-locks', ...args],
    { cwd: directory, encoding: 'utf8', stdio: 'pipe' }).trim();
  if (realpathSync(git('rev-parse', '--show-toplevel')) !== directory
      || git('status', '--porcelain', '--untracked-files=normal', '--', 'cloud', 'src', 'scripts')
      || !['cloud/private-host.mjs', 'cloud/node_modules/firebase-admin/package.json',
        'cloud/node_modules/jose/package.json'].every(file => existsSync(join(directory, file)))) {
    throw new Error('Prepare a clean checkout with the locked cloud dependencies.');
  }
  return git('rev-parse', 'HEAD');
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
  const before = version(previous);
  const after = version(candidate);
  if (before === after) throw new Error('The two checkouts must use different commits.');
  const rules = dir => readFileSync(join(dir, 'cloud/firestore.rules'));
  if (!rules(previous).equals(rules(candidate))) {
    throw new Error('Rehearse changed Firestore rules separately before testing application rollback.');
  }
  return { previous, before, after };
}
