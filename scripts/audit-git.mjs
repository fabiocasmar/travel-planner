// All privacy and distribution checks must inspect the same original
// objects. A graft changes the parent walk even with replacements off.
import { execFileSync } from 'node:child_process';
import { lstatSync } from 'node:fs';
import { devNull } from 'node:os';
import { join } from 'node:path';

export function auditRepository(root) {
  const env = { ...process.env };
  const findings = [];
  function rejectOverrides(keys, message) {
    if (keys.some(key => Object.hasOwn(env, key))) findings.push(message);
    for (const key of keys) delete env[key];
  }
  rejectOverrides(['GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES'],
    'Git object directory override detected. Use an independent full clone.');
  rejectOverrides(['GIT_GRAFT_FILE'], 'Custom Git graft metadata detected. Review the original history.');
  rejectOverrides(['GIT_REPLACE_REF_BASE'], 'Custom Git replacement namespace detected. Review the original history.');
  rejectOverrides(['GIT_DIR', 'GIT_COMMON_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_SHALLOW_FILE', 'GIT_NAMESPACE'],
    'Git repository override detected. Run the audit directly from a clean checkout.');
  env.GIT_GRAFT_FILE = devNull;
  env.GIT_NO_LAZY_FETCH = '1';
  function git(...args) {
    try {
      // Local log settings must not launch a verifier or decorate the
      // NUL-delimited records and raw commit messages used by the audit.
      return execFileSync('git', ['--no-replace-objects', '-c', 'log.showSignature=false', ...args], {
        cwd: root, env, stdio: 'pipe', maxBuffer: 32 * 1024 * 1024,
      });
    } catch {
      throw new Error('Git audit incomplete.');
    }
  }

  // Linked worktrees share their object store and graft file. Resolve
  // the common directory independently of the disabled graft override.
  const common = git('rev-parse', '--path-format=absolute', '--git-common-dir').toString().trimEnd();
  const exists = path => lstatSync(join(common, path), { throwIfNoEntry: false });
  if (!exists('objects')?.isDirectory() || exists('objects/info/alternates')) {
    throw new Error('An independent Git object directory is required.');
  }
  if (exists('info/grafts')) findings.push('Git graft file detected. Review the original history.');
  if (git('for-each-ref', '--count=1', '--format=%(objectname)', 'refs/replace/').length) {
    findings.push('Git replacement references detected. Review the original objects before distribution.');
  }
  return { git, findings };
}

// The author approved retaining these original merge identities. A different
// author, message, parent or tree produces a different object ID. Never
// approve an email pattern, a branch or all commits before a date.
const reviewedMerges = new Set([
  '72fd920d544c0bc72fcbbf0e93e1ee7368b6fdee',
  '9107c67ddfd30a2de60c6e327ebb46afd0a63cb8',
  '13064521ed9812156cb752d96b25712ddd38c9d5',
  'ac3cc0be4ba70a79a8b92cba9d9983b327af848c',
  '1fb8b2a404df855b69b7a82a9b5355d5e0c4d168',
  'de9678b4867f301273ff63048f59d1156d849bf9',
  '078c74cbaf993cbd7d37672a27ab1f08a9bba8f3',
  'f2f52269aa43e07ce1ea2769d293453acda9cb49',
  '4c12cd5a7b297a5aa8c202766dc16be3b7e602ec',
]);

export function reviewedMergeAuthor(oid) {
  return reviewedMerges.has(oid);
}
