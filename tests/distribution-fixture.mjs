import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, lstatSync, mkdirSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';

export function copyDistributionInputs(source, destination, extra = []) {
  // The no-example suite runs in a nested copy without its own index.
  // Use the top-level tracked names, but read the copy being tested.
  const inputs = ['LICENSE', 'src', 'scripts', 'cloud/package-lock.json', 'package-lock.json', 'docs/dependencies.md', ...extra];
  const names = execFileSync('git', ['ls-files', '--full-name', '-z', '--', ...inputs.map(path => ':(top)' + path)],
    { cwd: source, encoding: 'utf8' }).split('\0').filter(Boolean);
  assert.ok(names.includes('LICENSE') && names.some(path => path.startsWith('src/')));
  for (const path of names) {
    const from = join(source, path), to = join(destination, path);
    assert.ok(lstatSync(from).isFile() && realpathSync(from) === join(realpathSync(source), path));
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(from, to);
  }
}
