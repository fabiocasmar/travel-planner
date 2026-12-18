import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { rehearsal } from '../rehearsal/checkouts.mjs';
import { runtimeEvidence, watchRuntime } from '../rehearsal/runtime.mjs';
import { pathToFileURL } from 'node:url';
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
  git('config', 'core.autocrlf', 'false');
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
  for (const path of ['cloud/access.mjs', 'cloud/library.mjs', 'cloud/plans.mjs', 'cloud/records.mjs',
    'src/domain/ledger.mjs', 'src/domain/trips.mjs', 'src/domain/validation.mjs']) {
    writeFileSync(join(root, path), 'export const release = 1;');
  }
  writeFileSync(join(root, 'cloud/private-host.mjs'), "export * from './itineraries.mjs';");
  writeFileSync(join(root, 'cloud/itineraries.mjs'), "export * from '../src/domain/reservations.mjs';");
  mkdirSync(join(root, 'scripts'), { recursive: true });
  writeFileSync(join(root, 'src/domain/reservations.mjs'), "export * from '../../scripts/mcp-tools.mjs';");
  writeFileSync(join(root, 'scripts/mcp-tools.mjs'), 'export const release = 1;');
  writeFileSync(join(root, 'cloud/unused.mjs'), 'export const unused = true;');
  const commit = rules => {
    writeFileSync(join(root, 'cloud/firestore.rules'), rules);
    git('add', '.');
    git('commit', '-qm', tag);
    return git('rev-parse', 'HEAD');
  };
  return { root, git, commit, revision: commit('initial') };
}

function lineEndingFixture(t, policy = 'auto') {
  const old = checkout(t, 'old'), next = checkout(t, 'next');
  const host = 'cloud/private-host.mjs', dependency = 'cloud/itineraries.mjs';
  for (const version of [old, next]) {
    writeFileSync(join(version.root, host), "export * from './itineraries.mjs';\n// End\n");
    writeFileSync(join(version.root, dependency), 'export const release = ' + (version === old ? 1 : 2) + ';\n');
    if (policy === 'attribute') writeFileSync(join(version.root, '.gitattributes'), '*.mjs text eol=crlf\n');
    version.commit('rules\n');
  }
  if (policy === 'auto') old.git('config', 'core.autocrlf', 'true');
  const files = [host, dependency, ...(policy === 'auto' ? ['cloud/firestore.rules'] : [])];
  for (const name of files) rmSync(join(old.root, name));
  old.git('checkout-index', '--index', '--', ...files);
  assert.equal(old.git('status', '--porcelain'), '');
  assert.ok(readFileSync(join(old.root, host)).includes('\r\n'));
  assert.ok(!readFileSync(join(next.root, host)).includes('\r\n'));
  const run = () => rehearsal(next.root, ['--rollback', old.root]);
  return { old, next, host, dependency, run };
}

for (const policy of ['auto', 'attribute']) {
  test('clean Git CRLF checkout keeps raw loader bytes and counts only changed modules under ' + policy, async t => {
    const { old, next, host, dependency, run } = lineEndingFixture(t, policy);
    const { beforeFiles, afterFiles } = run();
    const finish = watchRuntime(old.root, beforeFiles);
    let loaded;
    try {
      assert.equal((await import(pathToFileURL(join(old.root, host)))).release, 1);
    } finally {
      loaded = finish();
    }
    const proof = runtimeEvidence(beforeFiles, afterFiles, loaded, loaded);
    const hash = bytes => createHash('sha256').update(bytes).digest('hex');
    const entries = loaded.map(name => [name, hash(readFileSync(join(old.root, name)))]);
    assert.equal(proof.beforeRuntime, hash(JSON.stringify(entries)));
    assert.deepEqual(proof.changedModules, [dependency]);
    assert.throws(() => runtimeEvidence(beforeFiles, afterFiles, [host], [host]), /different runtime/);
    writeFileSync(join(next.root, dependency), 'export const release = 1;\n');
    writeFileSync(join(next.root, 'README.md'), 'Updated instructions');
    next.commit('rules\n');
    assert.throws(run, /different runtime/);
  });
}

test('CRLF output changes after verification are blocked before execution', async t => {
  const { old, host, run } = lineEndingFixture(t);
  const { beforeFiles } = run();
  const path = join(old.root, host);
  writeFileSync(path, readFileSync(path, 'utf8').replaceAll('\r\n', '\n'));
  const finish = watchRuntime(old.root, beforeFiles);
  try {
    await assert.rejects(import(pathToFileURL(path)), /Unverified runtime/);
  } finally {
    finish();
  }
});

for (const flag of ['--skip-worktree', '--assume-unchanged']) {
  test('CRLF conversion cannot hide mixed line endings or edited source under ' + flag, t => {
    const { old, host, run } = lineEndingFixture(t);
    old.git('update-index', flag, host);
    const path = join(old.root, host);
    const original = readFileSync(path, 'utf8');
    for (const bad of [original.replace('End', 'Edited'), original.replace('\r\n', '\n'), original.replace('\r\n', '\r\r\n')]) {
      writeFileSync(path, bad);
      assert.throws(run, /clean checkout/);
    }
    old.git('config', 'core.autocrlf', 'false');
    writeFileSync(path, original);
    assert.throws(run, /line endings/);
  });
}

test('explicit text attributes can disallow automatic CRLF conversion', t => {
  const { old, run } = lineEndingFixture(t);
  for (const settings of ['-text', 'text eol=lf']) {
    writeFileSync(join(old.root, '.git/info/attributes'), '*.mjs ' + settings + '\n');
    assert.throws(run, /line endings/);
  }
});

test('untracked and staged files still block a clean checkout even when runtime bytes match HEAD', t => {
  const { old, run } = lineEndingFixture(t);
  const extra = join(old.root, 'cloud/new.mjs');
  writeFileSync(extra, 'export const newModule = 1;');
  assert.throws(run, /clean checkout/);
  rmSync(extra);
  const file = join(old.root, 'cloud/unused.mjs');
  const original = readFileSync(file);
  writeFileSync(file, 'export const changed = true;');
  old.git('add', 'cloud/unused.mjs');
  writeFileSync(file, original);
  assert.throws(run, /clean checkout/);
});

test('different committed line endings alone cannot supply runtime evidence', t => {
  const old = checkout(t, 'old'), next = checkout(t, 'next');
  for (const version of [old, next]) {
    writeFileSync(join(version.root, 'cloud/private-host.mjs'), 'export const release = 1;' + (version === old ? '\n' : '\r\n'));
    version.commit('initial');
  }
  assert.throws(() => rehearsal(next.root, ['--rollback', old.root]), /different runtime/);
});

test('custom filters are refused without executing clean or smudge commands', t => {
  const old = checkout(t, 'old'), next = checkout(t, 'next');
  writeFileSync(join(next.root, 'cloud/private-host.mjs'), 'export const release = 2;');
  next.commit('initial');
  const mark = join(old.root, 'filter-ran');
  writeFileSync(join(old.root, '.git/info/attributes'), '*.mjs filter=probe\n');
  for (const kind of ['clean', 'smudge']) old.git('config', 'filter.probe.' + kind, 'echo probe > filter-ran && cat');
  writeFileSync(join(old.root, 'cloud/private-host.mjs'), 'export const changed = true;');
  assert.throws(() => rehearsal(next.root, ['--rollback', old.root]), /custom filters/);
  assert.equal(existsSync(mark), false);
});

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
  const { beforeFiles, afterFiles, ...labels } = select(first.root);
  const host = ['cloud/private-host.mjs'];
  const { beforeRuntime, afterRuntime, changedModules } = runtimeEvidence(beforeFiles, afterFiles, host, host);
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
  for (const path of ['cloud/tests', 'cloud/rehearsal']) {
    mkdirSync(join(next.root, path), { recursive: true });
    writeFileSync(join(next.root, path, 'fixture.mjs'), 'export const version = 2;');
  }
  writeFileSync(join(next.root, 'cloud/test.mjs'), 'export const version = 2;');
  next.commit('initial');
  assert.throws(run, /different runtime/);

  writeFileSync(join(next.root, 'scripts/fixture.mjs'), 'export const tool = true;');
  mkdirSync(join(next.root, 'src/ui'), { recursive: true });
  writeFileSync(join(next.root, 'src/ui/view.mjs'), 'export const browser = true;');
  next.commit('initial');
  const { beforeFiles, afterFiles } = run();
  const host = ['cloud/private-host.mjs'];
  assert.throws(() => runtimeEvidence(beforeFiles, afterFiles, host, host), /different runtime/);

  // A skipped working file may differ from its committed blob despite a clean git status.
  next.git('update-index', '--assume-unchanged', 'cloud/private-host.mjs');
  writeFileSync(join(next.root, 'cloud/private-host.mjs'), 'export const release = 2;');
  assert.throws(run, /clean checkout/);
});

for (const path of ['cloud/itineraries.mjs', 'src/domain/reservations.mjs', 'scripts/mcp-tools.mjs']) {
  test('a change only in the imported ' + path + ' counts in both the preflight and the loaded graph', async t => {
    const old = checkout(t, 'old'), next = checkout(t, 'next');
    writeFileSync(join(next.root, path), 'export const release = 2;');
    next.commit('initial');
    const { beforeFiles, afterFiles } = rehearsal(next.root, ['--rollback', old.root]);
    async function observe(root, files, expected) {
      const finish = watchRuntime(root, files);
      let loaded;
      try {
        const host = await import(pathToFileURL(join(root, 'cloud/private-host.mjs')));
        assert.equal(host.release, expected);
      } finally {
        loaded = finish();
      }
      assert.ok(loaded.includes(path));
      assert.ok(!loaded.includes('cloud/unused.mjs'));
      return loaded;
    }
    const before = await observe(old.root, beforeFiles, 1);
    const after = await observe(next.root, afterFiles, 2);
    const proof = runtimeEvidence(beforeFiles, afterFiles, before, after);
    assert.deepEqual(proof.changedModules, [path]);
    assert.notEqual(proof.beforeRuntime, proof.afterRuntime);
  });

  test('a change hidden from git status in ' + path + ' fails before any phase can run', t => {
    const old = checkout(t, 'old'), next = checkout(t, 'next');
    writeFileSync(join(next.root, 'cloud/private-host.mjs'), 'export const release = 2;');
    next.commit('initial');
    old.git('update-index', '--assume-unchanged', path);
    writeFileSync(join(old.root, path), 'throw new Error("Executed hidden module");');
    assert.equal(old.git('status', '--porcelain'), '');
    assert.throws(() => rehearsal(next.root, ['--rollback', old.root]), /clean checkout/);
  });
}

test('a module changed after verification is blocked before its body executes', async t => {
  const old = checkout(t, 'old'), next = checkout(t, 'next');
  writeFileSync(join(next.root, 'cloud/private-host.mjs'), 'export const release = 2;');
  next.commit('initial');
  const { beforeFiles } = rehearsal(next.root, ['--rollback', old.root]);
  const finish = watchRuntime(old.root, beforeFiles);
  try {
    writeFileSync(join(old.root, 'src/domain/reservations.mjs'), 'throw new Error("Executed hidden module");');
    await assert.rejects(import(pathToFileURL(join(old.root, 'cloud/private-host.mjs'))), /Unverified runtime/);
  } finally {
    finish();
  }
});

test('unused changes and asymmetric loading cannot establish distinct runtime evidence', async t => {
  const old = checkout(t, 'old'), next = checkout(t, 'next');
  writeFileSync(join(next.root, 'cloud/private-host.mjs'), 'export const release = 2;');
  next.commit('initial');
  const { beforeFiles, afterFiles } = rehearsal(next.root, ['--rollback', old.root]);
  const common = ['cloud/itineraries.mjs'];
  assert.throws(() => runtimeEvidence(beforeFiles, afterFiles, common, [...common, 'cloud/unused.mjs']), /different runtime/);
  assert.throws(() => runtimeEvidence(beforeFiles, afterFiles, common, ['cloud/unknown.mjs']), /Unverified runtime/);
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
