import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { crc32 } from 'node:zlib';
import { privatePackages } from '../../scripts/release-packages.mjs';
import { sourceCheck } from '../../scripts/release-evidence.mjs';
import { buildClient, examplePaths } from '../../scripts/build.mjs';
import { auditDistribution } from '../../scripts/distribution.mjs';
import { copyDistributionInputs } from '../distribution-fixture.mjs';
import { decision, fixture } from '../release-fixture.mjs';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const license = '72e1982d4fe1c2aab4aec962734c85732062539db0ba9e414f9b22bb9d2eabec';

function checkout(t, parent = tmpdir(), source = process.cwd()) {
  const root = mkdtempSync(join(parent, 'release-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: root, stdio: 'pipe', encoding: 'utf8' }).trim();
  copyDistributionInputs(source, root, ['package.json', 'examples']);
  git('init', '-q');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', ['fixture', 'users.noreply.github.com'].join('@'));
  git('config', 'commit.gpgsign', 'false');
  writeFileSync(join(root, '.nvmrc'), process.versions.node);
  writeFileSync(join(root, '.gitignore'), '.private/\ndist/\n');
  git('add', '.');
  git('commit', '-qm', 'Fixture');
  const before = git('rev-parse', 'HEAD');
  writeFileSync(join(root, 'cloud/synthetic.mjs'), 'export const release = 0;\n');
  git('add', 'cloud/synthetic.mjs');
  git('commit', '-qm', 'Candidate');
  return { root, git, before };
}

test('a release fixture never commits ignored or untracked source and example data', t => {
  const { root, git } = checkout(t);
  writeFileSync(join(root, '.git/info/exclude'), 'src/ignored.log\n');
  writeFileSync(join(root, 'src/ignored.log'), 'Synthetic input');
  writeFileSync(join(root, 'examples/untracked.txt'), 'Synthetic text');
  assert.equal(git('check-ignore', 'src/ignored.log'), 'src/ignored.log');
  const nested = checkout(t, tmpdir(), root);
  assert.equal(nested.git('ls-files', 'src/ignored.log', 'examples/untracked.txt'), '');
  assert.equal(nested.git('ls-files', 'src', 'examples'), git('ls-files', 'src', 'examples'));
});

test('two immutable private archives exactly match a clean build and contain the pinned MIT notice', async t => {
  const { root, git } = checkout(t);
  const { directory, manifest, sha256 } = await privatePackages(root, true);
  assert.equal(manifest.version, '1.0.0-rc.1');
  assert.equal(manifest.revision, git('rev-parse', 'HEAD'));
  assert.equal(manifest.tree, git('rev-parse', 'HEAD^{tree}'));
  assert.equal(manifest.publicationApproved, false);
  assert.equal(sha256, digest(readFileSync(join(directory, 'manifest.json'))));
  assert.equal(manifest.packages.length, 2);
  assert.equal(readdirSync(directory).length, 3);
  for (const [index, pkg] of manifest.packages.entries()) {
    assert.equal(pkg.name, 'travel-planner-1.0.0-rc.1' + (index ? '-example' : '') + '.zip');
    const zip = readFileSync(join(directory, pkg.name));
    assert.equal(pkg.distribution.revision, manifest.revision);
    assert.deepEqual(pkg.distribution.examples.map(item => item.path), index ? examplePaths : []);
    for (const entry of pkg.distribution.examples) assert.equal(entry.sha256, digest(readFileSync(join(root, entry.path))));
    assert.equal(digest(zip), pkg.sha256);
    assert.equal(zip.length, pkg.bytes);
    const raw = await buildClient(root, { withExample: index === 1, write: false });
    const names = [...raw.keys()].sort();
    assert.deepEqual(pkg.distribution.files.map(file => file.name), names);
    let offset = 0;
    for (const name of names) {
      const header = zip.subarray(offset);
      assert.equal(header.readUInt32LE(0), 0x04034b50);
      assert.equal(header.readUInt16LE(8), 0);
      const start = 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
      assert.equal(header.subarray(30, start).toString(), name);
      const content = header.subarray(start, start + header.readUInt32LE(18));
      assert.equal(crc32(content), header.readUInt32LE(14));
      assert.deepEqual(content, Buffer.from(raw.get(name)));
      if (name === 'LICENSE') assert.equal(digest(content), license);
      offset += start + content.length;
    }
    assert.equal(zip.readUInt32LE(offset), 0x02014b50);
    assert.equal(zip.readUInt32LE(zip.length - 22), 0x06054b50);
    assert.equal(zip.readUInt16LE(zip.length - 12), names.length);
    assert.equal(zip.readUInt32LE(zip.length - 6), offset);
  }
  assert.deepEqual((await privatePackages(root, false)).manifest, manifest);
  await assert.rejects(privatePackages(root, true));
  assert.equal(git('status', '--porcelain'), '');
  assert.equal(git('tag'), '');
});

test('both release variants bind the separate staging directory and the scanned revision', async t => {
  const { root, git, before } = checkout(t);
  const revision = git('rev-parse', 'HEAD');
  for (const withExample of [false, true]) {
    const stage = mkdtempSync(join(tmpdir(), 'release-stage-'));
    t.after(() => rmSync(stage, { recursive: true, force: true }));
    await buildClient(root, { withExample: !withExample });
    const raw = await buildClient(root, { withExample, write: false });
    for (const [name, bytes] of raw) writeFileSync(join(stage, name), bytes);
    const report = await auditDistribution(root, withExample, revision, stage);
    assert.equal(report.revision, revision);
    assert.equal(report.examples.length, withExample ? 3 : 0);
    await assert.rejects(auditDistribution(root, withExample, before, stage));
    await buildClient(root, { withExample });
    writeFileSync(join(stage, 'app.js'), 'Damaged staging file');
    await assert.rejects(auditDistribution(root, withExample, revision, stage));
    assert.equal(readFileSync(join(stage, 'app.js'), 'utf8'), 'Damaged staging file');
  }
});

test('private verification rejects tampered files, forged digests, extra material and links without repairing anything', async t => {
  const { root } = checkout(t);
  const { directory, manifest } = await privatePackages(root, true);
  const file = join(directory, manifest.packages[0].name);
  const original = readFileSync(file);
  writeFileSync(file, 'changed');
  manifest.packages[0].sha256 = digest('changed');
  writeFileSync(join(directory, 'manifest.json'), JSON.stringify(manifest));
  await assert.rejects(privatePackages(root, false));
  assert.equal(readFileSync(file, 'utf8'), 'changed');
  writeFileSync(file, original);
  await assert.rejects(privatePackages(root, false));
  manifest.packages[0].sha256 = digest(original);
  writeFileSync(join(directory, 'manifest.json'), JSON.stringify(manifest));
  const extra = join(directory, 'extra.txt');
  writeFileSync(extra, 'extra');
  await assert.rejects(privatePackages(root, false));
  unlinkSync(extra);
  unlinkSync(file);
  symlinkSync(manifest.packages[1].name, file);
  await assert.rejects(privatePackages(root, false));
});

test('a clean Git checkout still rejects a changed license or missing reviewed example', async t => {
  const { root, git } = checkout(t);
  rmSync(join(root, 'examples'), { recursive: true });
  git('commit', '-qam', 'Missing example');
  await assert.rejects(privatePackages(root, true));
  git('restore', '--source=HEAD~1', '--staged', '--worktree', 'examples');
  writeFileSync(join(root, 'LICENSE'), 'Unreviewed text');
  git('commit', '-qam', 'Different license');
  await assert.rejects(privatePackages(root, true));
});

for (const invalid of ['review head', 'same tree', 'side branch']) {
  test('rollback requires an earlier distinct mainline tree · ' + invalid, t => {
    const { root, git } = checkout(t);
    const before = git('rev-parse', 'HEAD');
    const candidate = git('rev-parse', 'HEAD^{tree}');
    writeFileSync(join(root, 'cloud/fixture.mjs'), 'export const version = 1;\n');
    git('add', 'cloud/fixture.mjs');
    const earlier = git('write-tree');
    git('restore', '--source=HEAD', '--staged', '--worktree', 'cloud/fixture.mjs');
    assert.notEqual(earlier, candidate);
    assert.equal(git('rev-parse', before + '^{tree}'), candidate);
    const parent = git('commit-tree', earlier, '-p', before, '-m', 'Previous deployment');
    const side = git('commit-tree', earlier, '-p', before, '-m', 'Feature work');
    const revision = git('commit-tree', candidate, '-p', side, '-m', 'Reviewed change');
    const merge = git('commit-tree', candidate, '-p', parent, '-p', revision, '-m', 'Integration');
    git('update-ref', 'HEAD', merge);
    const inspect = sourceCheck(root, merge);
    const record = { revision, merge, tree: candidate, gates: { deployment: { rollback: parent } } };
    assert.equal(inspect(record), true);
    record.gates.deployment.rollback = { 'review head': revision, 'same tree': before, 'side branch': side }[invalid];
    assert.throws(() => inspect(record), /Missing or conflicting release evidence/);
  });
}

test('release evidence must point to local commit objects with the reviewed trees and a known rollback', t => {
  const { root, git, before } = checkout(t);
  const head = git('rev-parse', 'HEAD');
  const record = { revision: head, merge: head, tree: git('rev-parse', 'HEAD^{tree}'), gates: { deployment: { rollback: before } } };
  const inspect = sourceCheck(root, head);
  inspect(record);
  for (const field of ['revision', 'tree', 'merge']) assert.throws(() => inspect({ ...record, [field]: 'b'.repeat(40) }));
  assert.throws(() => inspect({ ...record, gates: { deployment: { rollback: 'a'.repeat(40) } } }));
  assert.throws(() => sourceCheck(root, before));
});

for (const relation of ['review outside merge', 'merge outside target', 'unrelated rollback', 'later rollback', 'same rollback']) {
  test('release evidence rejects existing commits with matching trees but invalid history · ' + relation, t => {
    const { root, git, before } = checkout(t);
    const target = git('rev-parse', 'HEAD');
    const tree = git('rev-parse', 'HEAD^{tree}');
    // A matching candidate tree cannot substitute for the right history.
    const side = git('commit-tree', tree, '-p', before, '-m', 'Sibling');
    const later = git('commit-tree', tree, '-p', target, '-m', 'After candidate');
    const record = { revision: target, merge: target, tree, gates: { deployment: { rollback: before } } };
    const inspect = sourceCheck(root, target);
    assert.equal(inspect(record), true);
    if (relation === 'review outside merge') record.revision = side;
    if (relation === 'merge outside target') record.merge = side;
    if (relation === 'unrelated rollback') record.gates.deployment.rollback = side;
    if (relation === 'later rollback') record.gates.deployment.rollback = later;
    if (relation === 'same rollback') record.gates.deployment.rollback = target;
    assert.throws(() => inspect(record), /Missing or conflicting release evidence/);
    assert.equal(git('rev-parse', 'HEAD'), target);
  });
}

test('the local CLI binds a synthetic evidence digest to both packages and rejects altered or extra data', async t => {
  // Run in a disposable Git repo. Resolve only the installed, locked tools
  // from the parent checkout, never the parent's refs or evidence.
  const parentStatus = () => execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { encoding: 'utf8' });
  const initialStatus = parentStatus();
  const parent = mkdtempSync(join(tmpdir(), 'planner-release-tools-'));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  symlinkSync(join(process.cwd(), 'node_modules'), join(parent, 'node_modules'), 'junction');
  const { root, git, before } = checkout(t, parent);
  assert.equal(parentStatus(), initialStatus);
  for (const script of ['audit-git', 'build', 'distribution', 'privacy', 'privacy-rules',
    'release', 'release-evidence', 'release-packages']) {
    const name = 'scripts/' + script + '.mjs';
    cpSync(name, join(root, name));
  }
  writeFileSync(join(root, 'docs/release-status.json'), JSON.stringify(decision));
  git('add', 'scripts', 'docs');
  const data = fixture();
  let rollback = before;
  for (const record of data.records) {
    writeFileSync(join(root, 'cloud/synthetic.mjs'), 'export const release = ' + record.issue + ';\n');
    git('add', 'cloud/synthetic.mjs');
    git('commit', '-qm', 'Synthetic ' + record.id);
    const revision = git('rev-parse', 'HEAD'), tree = git('rev-parse', 'HEAD^{tree}');
    Object.assign(record, { revision, tree, merge: revision });
    Object.assign(record.gates.review, { revision, tree });
    Object.assign(record.gates.pullRequest, { head: revision, approved: revision, merged: revision, mergeTree: tree });
    Object.assign(record.gates.deployment, { revision, tree, rollback });
    record.gates.live.revision = revision;
    rollback = revision;
  }
  const command = (action, input = '') => spawnSync(process.execPath, ['scripts/release.mjs', action],
    { cwd: root, input, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: root } });
  const pkg = command('package');
  assert.equal(pkg.status, 0, pkg.stderr);
  const { directory, manifest, sha256 } = await privatePackages(root, false);
  await buildClient(root);
  Object.assign(data, { revision: manifest.revision, tree: manifest.tree, manifest: sha256 });
  const file = join(root, '.private', 'release-evidence.json');
  const bytes = JSON.stringify(data) + '\n';
  writeFileSync(file, bytes, { mode: 0o600 });
  const result = command('check', digest(bytes));
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Publication remains withheld/);
  assert.equal(command('check', digest('wrong')).status, 1);
  const altered = bytes.replace('"failed":0', '"failed":1');
  writeFileSync(file, altered);
  assert.equal(command('check', digest(altered)).status, 1);
  writeFileSync(file, bytes);
  writeFileSync(join(directory, 'unlisted'), 'extra');
  assert.equal(command('check', digest(bytes)).status, 1);
  assert.equal(git('tag'), '');
  assert.equal(git('status', '--porcelain'), '');
  assert.equal(parentStatus(), initialStatus);
});

test('the guided demo ZIP contains exactly the reviewed bytes and rejects drift', async t => {
  const { root, git, before } = checkout(t);
  const { buildDemo } = await import('../../scripts/build.mjs');
  const { demoArchive } = await import('../../scripts/release-packages.mjs');
  const revision = git('rev-parse', 'HEAD');
  writeFileSync(join(root, '.git/info/exclude'), 'dist-demo/\n');
  const files = await buildDemo(root);
  const archive = await demoArchive(root, revision);
  assert.deepEqual(archive, await demoArchive(root, revision));
  let pos = 0;
  for (const name of ['LICENSE', 'app.js', 'icon.svg', 'index.html', 'landscape.svg', 'styles.css']) {
    assert.equal(archive.readUInt32LE(pos), 0x04034b50);
    const size = archive.readUInt32LE(pos + 18);
    const start = pos + 30 + archive.readUInt16LE(pos + 26);
    assert.equal(archive.toString('utf8', pos + 30, start), name);
    assert.deepEqual(archive.subarray(start, start + size), Buffer.from(files.get(name)));
    pos = start + size;
  }
  assert.equal(archive.readUInt32LE(pos), 0x02014b50);
  assert.equal(archive.readUInt16LE(archive.length - 12), 6);
  await assert.rejects(demoArchive(root, before));
  writeFileSync(join(root, 'dist-demo', 'app.js'), 'changed');
  await assert.rejects(demoArchive(root, revision));
  await buildDemo(root);
  writeFileSync(join(root, 'dist-demo', 'extra.txt'), 'unexpected');
  await assert.rejects(demoArchive(root, revision));
});
