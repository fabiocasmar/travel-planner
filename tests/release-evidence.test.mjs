import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync, symlinkSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { verifyEvidence, readEvidence } from '../scripts/release-evidence.mjs';
import { verify } from '../scripts/verify.mjs';
import { decision, fixture, hash, manifest, sha, synthetic } from './release-fixture.mjs';

test('a synthetic complete private record requires all predecessors and the exact candidate, never publication', () => {
  const checked = [];
  const result = verifyEvidence(fixture(), manifest, decision, record => { checked.push(record.id); return true; });
  assert.equal(result.predecessors, 37);
  assert.equal(result.publicationApproved, false);
  assert.deepEqual(checked, fixture().records.map(record => record.id));
});

test('each predecessor, the final issue and each of the ten gates are mandatory', () => {
  for (let i = 0; i < 38; i++) {
    const data = fixture();
    data.records.splice(i, 1);
    assert.throws(() => verifyEvidence(data, manifest, decision, () => true));
  }
  assert.equal(Object.keys(synthetic(1).gates).length, 10);
  for (const gate of Object.keys(synthetic(1).gates)) {
    const data = fixture();
    delete data.records[20].gates[gate];
    assert.throws(() => verifyEvidence(data, manifest, decision, () => true), gate);
  }
});

for (const [name, mutate] of [
  ['duplicate issue', data => { data.records[12] = data.records[11]; }],
  ['swapped issue', (_, record) => { record.issue++; }],
  ['reused pull request', (data, _, gates) => { gates.pullRequest.number = data.records[0].gates.pullRequest.number; }],
  ['wrong version', data => { data.version = '1.0.0'; }],
  ['unbound archive digest', data => { data.manifest = hash('altered'); }],
  ['stale candidate tree', data => { data.tree = sha('other'); }],
  ['different release', data => { data.revision = sha('other'); }],
  ['automatic publication', data => { data.publication = 'approved'; }],
  ['conflicting additional status', (_, record) => { record.status = 'failed'; }],
  ['open criteria', (_, record, g) => { g.acceptance.criteria = 'partial'; }],
  ['untested failures', (_, record, g) => { g.acceptance.failures = 'pending'; }],
  ['missing boundary tests', (_, record, g) => delete g.unit.boundaries],
  ['untested integration errors', (_, record, g) => delete g.integration.failures],
  ['missing recovery', (_, record, g) => delete g.endToEnd.recovery],
  ['untested workflow', (_, record, g) => delete g.endToEnd.workflow],
  ['untested edges', (_, record, g) => delete g.endToEnd.edges],
  ['unknown command', (_, record, g) => { g.unit.command = 'npm run test:imaginary'; }],
  ['missing command target', (_, record, g) => { g.integration.command = 'node --test --help'; }],
  ['no tests', (_, record, g) => { g.unit.passed = 0; }],
  ['failed integration', (_, record, g) => { g.integration.failed = 1; }],
  ['skipped journey', (_, record, g) => { g.endToEnd.skipped = 1; }],
  ['unfinished suite', (_, record, g) => { g.regression.verify.todo = 1; }],
  ['skipped mobile', (_, record, g) => { g.regression.mobile.skipped = 1; }],
  ['cancelled cloud tests', (_, record, g) => { g.regression.cloud.cancelled = 1; }],
  ['relabelled regression', (_, record, g) => { g.regression.verify.command = 'npm test'; }],
  ['no review', (_, record, g) => delete g.review],
  ['different reviewer', (_, record, g) => { g.review.model = 'other'; }],
  ['review findings', (_, record, g) => { g.review.findings = 1; }],
  ['stale review', (_, record, g) => { g.review.revision = sha('other'); }],
  ['wrong review tree', (_, record, g) => { g.review.tree = sha('other'); }],
  ['missing approval', (_, record, g) => delete g.pullRequest.approved],
  ['stale approval', (_, record, g) => { g.pullRequest.approved = sha('other'); }],
  ['unlinked PR', (_, record, g) => { g.pullRequest.issue++; }],
  ['draft PR', (_, record, g) => { g.pullRequest.state = 'draft'; }],
  ['CI failure', (_, record, g) => { g.pullRequest.checks.mobile = 'failure'; }],
  ['changed merge', (_, record, g) => { g.pullRequest.mergeTree = sha('other'); }],
  ['stale deployment', (_, record, g) => { g.deployment.revision = sha('other'); }],
  ['failed deployment', (_, record, g) => { g.deployment.result = 'failed'; }],
  ['unknown environment', (_, record, g) => { g.deployment.environment = 'preview'; }],
  ['wrong serving artifact', (_, record, g) => { g.deployment.serving = hash('other'); }],
  ['wrong live build', (_, record, g) => { g.live.serving = hash('other'); }],
  ['failed live workflow', (_, record, g) => { g.live.workflow = 'failed'; }],
  ['unresolved issue', (_, record, g) => { g.closure.state = 'open'; }],
  ['unresolved gate', (_, record, g) => { g.closure.openGates = 1; }],
  ['unsanitized evidence', (_, record, g) => { g.closure.sanitized = false; }],
  ['failed release rollback', data => { data.records.at(-1).gates.live.rollback = 'failed'; }],
  ['missing guest journey', data => delete data.records.at(-1).gates.live.guest],
]) test('the private gate rejects ' + name, () => {
  const data = fixture(), record = data.records[11];
  mutate(data, record, record.gates);
  assert.throws(() => verifyEvidence(data, manifest, decision, () => true));
});

test('contradictory source, deferred R12 and missing independent verification cannot pass', () => {
  assert.throws(() => verifyEvidence(fixture(), manifest, decision, () => { throw new Error('Unknown merge'); }));
  assert.throws(() => verifyEvidence(fixture(), manifest, { ...decision, blocked: ['R12'] }, () => true));
  assert.throws(() => verifyEvidence(fixture(), manifest, decision));
  assert.throws(() => verifyEvidence(fixture(), { ...manifest, revision: sha('different') }, decision, () => true));
});

test('the private evidence file requires a separate exact digest, strict JSON and a regular file', t => {
  const path = mkdtempSync(join(tmpdir(), 'release-check-'));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  const file = join(path, 'evidence.json');
  const bytes = JSON.stringify(fixture()) + '\n';
  writeFileSync(file, bytes, { mode: 0o600 });
  assert.deepEqual(readEvidence(file, hash(bytes)), fixture());
  assert.throws(() => readEvidence(file, hash(bytes + ' ')));
  if (process.platform !== 'win32') {
    chmodSync(file, 0o644);
    assert.throws(() => readEvidence(file, hash(bytes)));
    chmodSync(file, 0o600);
  }
  const conflicting = bytes.replace('{"schema":1', '{"schema":2,"schema":1');
  writeFileSync(file, conflicting);
  assert.throws(() => readEvidence(file, hash(conflicting)));
  unlinkSync(file);
  writeFileSync(join(path, 'other.json'), bytes);
  symlinkSync('other.json', file);
  assert.throws(() => readEvidence(file, hash(bytes)));
});

test('the release command keeps the deferred gate closed and never echoes private input', async () => {
  const { spawnSync } = await import('node:child_process');
  const privateData = 'fixture-message-never-print';
  for (const args of [['check'], ['publish'], ['check', '--approve'], ['package', '--public']]) {
    const run = spawnSync(process.execPath, ['scripts/release.mjs', ...args], { input: privateData, encoding: 'utf8' });
    assert.equal(run.status, 1);
    assert.equal(run.stdout, '');
    assert.match(run.stderr, /BLOCKED/);
    assert.doesNotMatch(run.stderr, /fixture-message|Error:|stack/);
    if (args.length === 1 && args[0] === 'check') assert.match(run.stderr, /R12/);
  }
});

test('a denied source check cannot be interpreted as approval', () => {
  assert.throws(() => verifyEvidence(fixture(), manifest, decision, () => false));
});

test('strict release verification retains all ordinary checks plus metadata and private evidence', () => {
  const run = args => {
    const calls = [];
    verify(args, (...command) => calls.push(command));
    return calls;
  };
  assert.deepEqual(run(['--release']), [...run([]), ['run', 'privacy', '--', '--metadata', 'dist'], ['run', 'check:release']]);
  assert.throws(() => run(['--release', '--publish']));
});
