import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { npmCommand } from './npm-command.mjs';

// Keep installed tools available via Node's parent-directory resolution.
// Only copy tracked project inputs, never rename or delete a user's examples.
const root = fileURLToPath(new URL('../', import.meta.url));
const files = execFileSync('git', [
  'ls-files', '-z', '--', 'LICENSE', 'README.md', 'RELEASE_NOTES.md', '.nvmrc', 'package*.json', 'cloud/package-lock.json',
  'cloud/rehearsal/archive.mjs', 'cloud/records.mjs', 'docs', 'issues', 'scripts', 'src', 'tests',
], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
const copy = mkdtempSync(join(root, '.product-check-'));
const run = (...args) => execFileSync(...npmCommand(args), {
  cwd: copy, stdio: 'inherit', env: { ...process.env, npm_config_offline: 'true' },
});

function assets() {
  const dist = join(copy, 'dist');
  assert.equal(existsSync(join(dist, 'example.js')), false);
  return readdirSync(dist).sort().map(name => [name, readFileSync(join(dist, name))]);
}

try {
  for (const name of files) {
    const source = join(root, name);
    assert.ok(lstatSync(source).isFile(), 'Only regular tracked files may enter the test directory.');
    const target = join(copy, name);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(source, target);
  }
  assert.equal(existsSync(join(copy, 'examples')), false);
  run('test');
  run('run', 'test:browser');
  run('run', 'build');
  const plain = assets();
  run('run', 'build', '--', '--with-example');
  assert.deepEqual(assets(), plain);
  assert.equal(existsSync(join(copy, 'examples')), false);
  console.log('Product tests passed without examples. The fallback build matches the default build.');
} catch (error) {
  if (!process.env.PLANNER_TEST_RESULTS) throw error;
  // The strict reporter already prints the test file and counts. A
  // child process stack would include the temporary checkout path.
  console.error('Verification without examples failed. Check the reported test files and package inputs.');
  process.exitCode = 1;
} finally {
  rmSync(copy, { recursive: true, force: true });
}
