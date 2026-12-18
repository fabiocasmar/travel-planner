import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { buildClient } from '../scripts/build.mjs';
import { inspectDistribution, inventory } from '../scripts/distribution.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
function temporary(t) {
  const directory = mkdtempSync(join(tmpdir(), 'planner-candidate-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

for (const withExample of [false, true]) {
  test('the staged client matches a fresh, read-only build and has a deterministic identity · ' + withExample, async t => {
    const directory = temporary(t);
    const staged = await buildClient(root, { withExample, write: false });
    if (withExample && !existsSync(join(root, 'examples/new-york/template.json'))) {
      await assert.rejects(inspectDistribution(root, directory, true));
      return;
    }
    for (const [file, value] of [...staged].reverse()) writeFileSync(join(directory, file), value);
    const result = await inspectDistribution(root, directory, withExample);
    assert.deepEqual(result.files.map(file => file.name), [...staged.keys()].sort());
    for (const file of result.files) assert.equal(file.sha256, sha(staged.get(file.name)));
    assert.equal(result.sha256, sha(JSON.stringify(result.files)));
    assert.deepEqual(await inspectDistribution(root, directory, withExample), result);
    assert.equal(result.files.length, withExample ? 7 : 6);
    const sensitive = ['fake', 'example.invalid'].join('@');
    for (const [file, value] of [['app.js', 'changed'], ['LICENSE', 'short notice'], ['index.html', sensitive]]) {
      writeFileSync(join(directory, file), value);
      await assert.rejects(inspectDistribution(root, directory, withExample), error => !error.message.includes(sensitive));
      assert.equal(readFileSync(join(directory, file), 'utf8'), value);
      writeFileSync(join(directory, file), staged.get(file));
    }
    const extra = join(directory, '.git');
    mkdirSync(extra);
    await assert.rejects(inspectDistribution(root, directory, withExample));
    rmSync(extra, { recursive: true });
    const license = join(directory, 'LICENSE');
    rmSync(license);
    await assert.rejects(inspectDistribution(root, directory, withExample));
    symlinkSync(join(root, 'LICENSE'), license);
    await assert.rejects(inspectDistribution(root, directory, withExample));
  });
}

test('dependency licenses cover both lockfiles, include the reviewed exception and detect drift', t => {
  const report = inventory(root);
  assert.equal(report, readFileSync(join(root, 'docs/dependencies.md'), 'utf8'));
  assert.match(report, /limiter.*1\.1\.5.*MIT/);
  for (const dependency of ['esbuild', 'ical.js', 'playwright-core', 'firebase-admin', 'jose']) {
    assert.ok(report.includes(dependency));
  }
  const directory = temporary(t);
  mkdirSync(join(directory, 'cloud'));
  for (const name of ['package-lock.json', 'cloud/package-lock.json', 'LICENSE']) cpSync(join(root, name), join(directory, name));
  const name = join(directory, 'cloud/package-lock.json');
  const text = readFileSync(name, 'utf8');
  for (const [dependency, key, value] of [
    ['limiter', 'version', '1.1.6'], ['limiter', 'integrity', 'changed'], ['jose', 'license', null],
    ['jose', 'license', 'unreviewed'], ['jose', 'resolved', 'file:local'],
  ]) {
    const lock = JSON.parse(text);
    lock.packages['node_modules/' + dependency][key] = value;
    writeFileSync(name, JSON.stringify(lock));
    assert.throws(() => inventory(directory));
  }
  writeFileSync(name, text);
  writeFileSync(join(directory, 'LICENSE'), 'MIT License');
  assert.throws(() => inventory(directory));
});
