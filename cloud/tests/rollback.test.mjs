import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { rehearsal } from '../rehearsal/checkouts.mjs';

function checkout(t, tag) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'planner-version-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: 'pipe' }).trim();
  git('init', '-q');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', ['fixture', 'users.noreply.github.com'].join('@'));
  git('config', 'commit.gpgsign', 'false');
  const installed = ['firebase-admin', 'jose', '@google-cloud/firestore', 'firebase-admin/node_modules/google-gax'];
  for (const name of installed) {
    const folder = join(root, 'cloud/node_modules', name);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'package.json'), JSON.stringify({ name: name.split('node_modules/').at(-1), version: '1.0.0' }));
  }
  const packages = Object.fromEntries(installed.map(name => ['node_modules/' + name, { version: '1.0.0' }]));
  writeFileSync(join(root, 'cloud/package-lock.json'), JSON.stringify({ packages }));
  writeFileSync(join(root, 'cloud/node_modules/.package-lock.json'), JSON.stringify({ packages }));
  writeFileSync(join(root, '.gitignore'), 'node_modules/\n');
  writeFileSync(join(root, 'cloud/private-host.mjs'), 'throw new Error("Do not execute preflight fixtures");');
  const commit = rules => {
    writeFileSync(join(root, 'cloud/firestore.rules'), rules);
    git('add', '.');
    git('commit', '-qm', tag);
    return git('rev-parse', 'HEAD');
  };
  return { root, git, commit, revision: commit('initial') };
}

test('the normal emulator run never chooses a rollback target implicitly', () => {
  assert.equal(rehearsal('.', []), null);
  for (const args of [['--rollback'], ['--rollback', ''], ['--rollback', '.', '.'], ['--other', '.']]) {
    assert.throws(() => rehearsal('.', args), /exactly one/);
  }
});

test('rollback requires clean, distinct server checkouts under the same rules', t => {
  const first = checkout(t, 'baseline'), next = checkout(t, 'candidate');
  writeFileSync(join(next.root, 'cloud/private-host.mjs'), '// New release');
  next.revision = next.commit('initial');
  const select = previous => rehearsal(next.root, ['--rollback', previous]);
  assert.deepEqual(select(first.root), { previous: first.root, before: first.revision, after: next.revision,
    beforeTree: first.git('rev-parse', 'HEAD^{tree}'), afterTree: next.git('rev-parse', 'HEAD^{tree}') });
  assert.throws(() => select(next.root), /different commits/);
  first.commit('changed');
  assert.throws(() => select(first.root), /changed Firestore rules/);
  writeFileSync(join(first.root, 'cloud/private-host.mjs'), 'changed');
  assert.throws(() => select(first.root), /clean checkout/);
  rmSync(join(next.root, 'cloud/node_modules/jose'), { recursive: true });
  assert.throws(() => select(next.root), /locked cloud dependencies/);
});

test('different commit labels alone do not establish rollback, and installed server packages must match the lock', t => {
  const first = checkout(t, 'baseline'), next = checkout(t, 'empty update');
  const verify = () => rehearsal(next.root, ['--rollback', first.root]);
  assert.throws(verify, /different trees/);
  writeFileSync(join(next.root, 'cloud/private-host.mjs'), '// New release');
  next.commit('initial');
  writeFileSync(join(first.root, 'cloud/node_modules/firebase-admin/package.json'), '{"version":"2.0.0"}');
  assert.throws(verify, /locked cloud dependencies/);
});

test('each checkout independently verifies real scoped and nested packages even with an unchanged hidden lock', t => {
  const old = checkout(t, 'old'), next = checkout(t, 'next');
  writeFileSync(join(next.root, 'cloud/private-host.mjs'), '// Changed');
  next.commit('initial');
  const run = () => rehearsal(next.root, ['--rollback', old.root]);
  for (const { root } of [old, next]) {
    const modules = join(root, 'cloud/node_modules');
    const file = join(modules, '@google-cloud/firestore/package.json');
    const update = (name, version) => writeFileSync(file, JSON.stringify({ name, version }));
    update('@google-cloud/firestore', '1.0.1');
    assert.throws(run, /locked cloud dependencies/);
    update('different', '1.0.0');
    assert.throws(run, /locked cloud dependencies/);
    update('@google-cloud/firestore', '1.0.0');
    const nested = join(modules, 'firebase-admin/node_modules/google-gax/package.json');
    rmSync(nested);
    assert.throws(run, /locked cloud dependencies/);
    writeFileSync(nested, JSON.stringify({ name: 'google-gax', version: '1.0.0' }));
    const extra = join(modules, 'firebase-admin/node_modules/@google-cloud/firestore');
    mkdirSync(extra, { recursive: true });
    writeFileSync(join(extra, 'package.json'), JSON.stringify({ name: '@google-cloud/firestore', version: '1.0.0' }));
    assert.throws(run, /locked cloud dependencies/);
    rmSync(join(modules, 'firebase-admin/node_modules/@google-cloud'), { recursive: true });
    assert.equal(run().before, old.revision);
  }
});
