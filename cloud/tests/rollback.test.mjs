import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { rehearsal, runtimeModules } from '../rehearsal/checkouts.mjs';
import { rehearseOwner } from '../rehearsal/owner.mjs';
import { createTrip, toBackup } from '../../src/domain/trips.mjs';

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
  mkdirSync(join(root, 'src/domain'), { recursive: true });
  for (const path of runtimeModules) {
    writeFileSync(join(root, path), 'throw new Error("Do not execute preflight fixtures");');
  }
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
  writeFileSync(join(next.root, 'cloud/private-host.mjs'), 'export const release = 2;');
  next.revision = next.commit('initial');
  const select = previous => rehearsal(next.root, ['--rollback', previous]);
  const { beforeRuntime, afterRuntime, changedModules, ...labels } = select(first.root);
  assert.match(beforeRuntime, /^[a-f0-9]{64}$/);
  assert.match(afterRuntime, /^[a-f0-9]{64}$/);
  assert.notEqual(beforeRuntime, afterRuntime);
  assert.deepEqual(changedModules, ['cloud/private-host.mjs']);
  assert.deepEqual(labels, { previous: first.root, before: first.revision, after: next.revision,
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
  writeFileSync(join(next.root, 'cloud/private-host.mjs'), 'export const release = 2;');
  next.commit('initial');
  writeFileSync(join(first.root, 'cloud/node_modules/firebase-admin/package.json'), '{"version":"2.0.0"}');
  assert.throws(verify, /locked cloud dependencies/);
});

test('each checkout independently verifies real scoped and nested packages even with an unchanged hidden lock', t => {
  const old = checkout(t, 'old'), next = checkout(t, 'next');
  writeFileSync(join(next.root, 'cloud/private-host.mjs'), 'export const release = 3;');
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

test('documentation, tests, rehearsal tools and browser files cannot stand in for a changed server', t => {
  const old = checkout(t, 'old'), next = checkout(t, 'next');
  const run = () => rehearsal(next.root, ['--rollback', old.root]);
  writeFileSync(join(next.root, 'README.md'), 'New instructions');
  next.commit('initial');
  assert.throws(run, /different runtime/);
  for (const path of ['cloud/tests', 'cloud/rehearsal', 'src/ui', 'scripts']) {
    mkdirSync(join(next.root, path), { recursive: true });
    writeFileSync(join(next.root, path, 'fixture.mjs'), 'export const version = 2;');
  }
  writeFileSync(join(next.root, 'cloud/test.mjs'), 'export const version = 2;');
  next.commit('initial');
  assert.throws(run, /different runtime/);

  // A skipped working file may differ from its committed blob despite a clean git status.
  next.git('update-index', '--assume-unchanged', 'cloud/private-host.mjs');
  writeFileSync(join(next.root, 'cloud/private-host.mjs'), 'export const release = 2;');
  assert.throws(run, /clean checkout/);
});

function archiveFixture() {
  const trips = ['Pier', 'Hills'].map(title => toBackup({ ...createTrip({ title }), revision: 1 }));
  const bytes = JSON.stringify({ kind: 'rehearsal-library', schemaVersion: 1, trips });
  const records = trips.map(({ trip: { tripId, revision } }) => ({ tripId, revision }));
  const ticket = { sha256: createHash('sha256').update(bytes).digest('hex'), records };
  const ids = records.map(row => row.tripId);
  return { tripId: 'pilot', recovery: { ids, guests: [{ scope: 'editor' }], bytes, ticket } };
}

// Stand in for a release whose reader accepts one bad entry. Later checks
// on the batch must never hide the reader's own failure to reject it.
for (const stage of ['rollback', 'interrupt']) {
  for (const problem of ['schema', 'corruption']) {
    test(stage + ' blocks a release reader that silently accepts ' + problem, async () => {
      const source = path => new URL('../../' + path, import.meta.url);
      const reader = `
        import { fromBackup as read, toBackup } from '${source('src/domain/trips.mjs')}';
        export { toBackup };
        export function fromBackup(entry) {
          const problem = entry.schemaVersion > 1 ? 'schema' : !entry.trip.title ? 'corruption' : '';
          if (problem === '${problem}') return { ...entry.trip, revision: 0 };
          return read(entry);
        }`;
      const local = path => path === 'src/domain/trips.mjs'
        ? new URL('data:text/javascript,' + encodeURIComponent(reader)) : source(path);
      const unexpected = () => assert.fail('Reached a data operation before rejecting the reader.');
      await assert.rejects(rehearseOwner({ stage, local, state: archiveFixture(),
        request: unexpected, access: { withTrip: unexpected } }),
        new RegExp('reader accepted ' + problem));
    });
  }
}

test('rollback validates and round-trips the batch with the selected release modules', async () => {
  const source = path => new URL('../../' + path, import.meta.url);
  for (const [module, method] of [
    ['cloud/records.mjs', 'checkTrip'],
    ['src/domain/validation.mjs', 'requireFields'],
    ['src/domain/trips.mjs', 'toBackup'],
  ]) {
    const probe = `export * from '${source(module)}';
      export function ${method}() { throw new Error('Called local ${method}'); }`;
    const local = path => path === module
      ? new URL('data:text/javascript,' + encodeURIComponent(probe)) : source(path);
    await assert.rejects(rehearseOwner({ stage: 'rollback', local, state: archiveFixture() }),
      new RegExp('Called local ' + method));
  }
});
