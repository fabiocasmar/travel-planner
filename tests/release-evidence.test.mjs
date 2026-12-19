import assert from 'node:assert/strict';
import { chmodSync, cpSync, globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, symlinkSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { verifyEvidence, readEvidence } from '../scripts/release-evidence.mjs';
import { verify } from '../scripts/verify.mjs';
import { decision, fixture, hash, manifest, sha, synthetic } from './release-fixture.mjs';

test('both installation entry points keep the two flat archives separate', () => {
  for (const name of ['README.md', 'RELEASE_NOTES.md']) {
    const text = readFileSync(new URL('../' + name, import.meta.url), 'utf8').replace(/\s+/g, ' ');
    assert.match(text, /each ZIP into its own new empty directory/i);
    assert.match(text, /no enclosing folder/i);
  }
});

test('the release checklist keeps the issue locator independent of private repository accounts', () => {
  const checklist = readFileSync(new URL('../docs/release-checklist.md', import.meta.url), 'utf8');
  assert.ok(/issue 150/i.test(checklist));
  assert.ok(/PR numbers must be greater than 150/i.test(checklist));
  assert.ok(checklist.split('\n').some(line => line.startsWith('| `pullRequest`') && line.includes('greater than 150')));
  assert.equal(/github\.com[/:][^/\s]+\/[^/\s]+\/(?:issues|pull)\//i.test(checklist), false);
});

test('the release checklist requires independent evidence for both backup readers', () => {
  const checklist = readFileSync(new URL('../docs/release-checklist.md', import.meta.url), 'utf8');
  const rollback = checklist.split('**Rollback**')[1].split('### Input contract')[0].replace(/\s+/g, ' ');
  for (const item of ['distinct runtime SHA-256 fingerprints', 'changed runtime modules',
    'loaded module counts', 'both backup readers', 'unsupported and corrupt', 'private deployment',
    'restore the operator’s private database backup in isolation', 'before switching traffic',
    'Stop if the restore fails']) {
    assert.ok(rollback.includes(item), item);
  }
});

test('a synthetic complete private record requires all predecessors and the exact candidate, never publication', () => {
  const checked = [];
  const result = verifyEvidence(fixture(), manifest, decision, record => { checked.push(record.id); return true; });
  assert.equal(result.predecessors, 37);
  assert.equal(result.publicationApproved, false);
  assert.deepEqual(checked, fixture().records.map(record => record.id));
});

test('the first number after the roadmap issue range is accepted as a PR', () => {
  const data = fixture();
  data.records[0].gates.pullRequest.number = 151;
  assert.equal(verifyEvidence(data, manifest, decision, () => true).predecessors, 37);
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
  ['last roadmap issue used as a PR', (_, record, gates) => { gates.pullRequest.number = 150; }],
  ['earlier unrelated PR', (_, record, gates) => { gates.pullRequest.number = 112; }],
  ['reused pull request', (data, _, gates) => { gates.pullRequest.number = data.records[0].gates.pullRequest.number; }],
  ['reused merge', (data, record, gates) => {
    const merge = data.records[0].merge;
    record.merge = gates.pullRequest.merged = gates.deployment.revision = gates.live.revision = merge;
  }],
  ['reused CI run', (data, _, gates) => { gates.pullRequest.run = data.records[0].gates.pullRequest.run; }],
  ['reused closure comment', (data, _, gates) => { gates.closure.comment = data.records[0].gates.closure.comment; }],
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

test('any tracked issue blocks the release command before it reads private evidence', async t => {
  const { spawnSync } = await import('node:child_process');
  const root = mkdtempSync(join(tmpdir(), 'release-blockers-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const folder of ['scripts', 'src']) {
    cpSync(new URL('../' + folder, import.meta.url), join(root, folder), { recursive: true });
  }
  // The example-free checkout resolves its tools from the parent install.
  const modules = fileURLToPath(new URL('../', import.meta.resolve('esbuild/package.json')));
  symlinkSync(modules, join(root, 'node_modules'), 'junction');
  mkdirSync(join(root, 'docs'));
  const unresolved = 'Resolve every tracked issue before release.';
  const invalid = 'Check the tracked release decision and every unresolved gate.';
  for (const [value, message] of [
    [{ ...decision, blocked: ['R12'] }, unresolved],
    [{ ...decision, blocked: ['R27'] }, unresolved],
    [{ ...decision, blocked: ['R12', 'R37'] }, unresolved],
    [{ ...decision, blocked: 'R12' }, invalid],
    [{ ...decision, blocked: null }, invalid],
    [{ ...decision, publication: 'public' }, invalid],
    [{ version: decision.version, publication: 'withheld' }, invalid],
    [{ version: decision.version, blocked: [] }, invalid],
  ]) {
    writeFileSync(join(root, 'docs/release-status.json'), JSON.stringify(value));
    const run = spawnSync(process.execPath, ['scripts/release.mjs', 'check'],
      { cwd: root, input: 'private-test-value', encoding: 'utf8' });
    assert.equal(run.status, 1);
    assert.equal(run.stdout, '');
    assert.equal(run.stderr.trim(), 'BLOCKED. ' + message);
  }
});

test('the candidate clears the tracked deferral while keeping publication withheld', () => {
  const status = JSON.parse(readFileSync(new URL('../docs/release-status.json', import.meta.url), 'utf8'));
  const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.deepEqual(status, { version, blocked: [], publication: 'withheld' });
});

test('the release command still requires independent evidence and never echoes private input', async () => {
  const { spawnSync } = await import('node:child_process');
  const privateData = 'fixture-message-never-print';
  for (const args of [['check'], ['publish'], ['check', '--approve'], ['package', '--public']]) {
    const run = spawnSync(process.execPath, ['scripts/release.mjs', ...args], { input: privateData, encoding: 'utf8' });
    assert.equal(run.status, 1);
    assert.equal(run.stdout, '');
    assert.match(run.stderr, /BLOCKED/);
    assert.doesNotMatch(run.stderr, /fixture-message|Error:|stack/);
    if (args.length === 1 && args[0] === 'check') assert.match(run.stderr, /private evidence file and its separately reviewed SHA-256/);
  }
});

test('a denied source check cannot be interpreted as approval', () => {
  assert.throws(() => verifyEvidence(fixture(), manifest, decision, () => false));
});

function passingRun(command) {
  const passed = n => ({ success: true, tests: n, passed: n, failed: 0, cancelled: 0, skipped: 0, todo: 0 });
  const summary = pattern => {
    const files = globSync(pattern).map(file => ({ file, ...passed(1) }));
    return { ...passed(files.length), withoutExamples: command[1] === 'test:without-examples', files };
  };
  const name = command[1] ?? command[0];
  if (name === 'test') return [summary('tests/*.test.mjs')];
  if (name === 'test:browser') return [summary('tests/browser/*.mjs')];
  if (name === 'test:example') return [summary('tests/examples/*.mjs')];
  if (name === 'test:without-examples') return [summary('tests/*.test.mjs'), summary('tests/browser/*.mjs')];
}

test('strict release verification retains all ordinary checks plus metadata and private evidence', () => {
  const run = args => {
    const calls = [];
    verify(args, (...command) => {
      calls.push(command);
      return passingRun(command);
    });
    return calls;
  };
  const ordinary = run([]);
  if (ordinary.some(command => command[1] === 'test:example')) {
    assert.deepEqual(run(['--release']), [...ordinary, ['run', 'privacy', '--', '--metadata', 'dist'], ['run', 'check:release']]);
  } else assert.throws(() => run(['--release']), /test results/i);
  assert.throws(() => run(['--release', '--publish']));
});

for (const [failure, change] of [
  ['skipped', results => { results[0].skipped = 1; }],
  ['todo', results => { results[1].files[0].todo = 1; }],
  ['cancelled', results => { results[0].cancelled = 1; }],
  ['failed', results => { results[1].failed = 1; }],
  ['missing suite', results => results.pop()],
  ['wrong example scope', results => { results[1].withoutExamples = false; }],
  ['duplicate suite', results => results.push(results[0])],
  ['missing file', results => results[1].files.pop()],
  ['repeated file', results => { results[0].files[1] = results[0].files[0]; }],
  ['zero tests', results => { results[0].tests = results[0].passed = 0; }],
  ['inconsistent count', results => { results[0].tests++; results[0].passed++; }],
  ['incomplete report', results => { delete results[1].cancelled; }],
]) test('strict verification stops before private evidence on a nested ' + failure, () => {
  const calls = [];
  assert.throws(() => verify(['--release'], (...command) => {
    calls.push(command);
    const reports = passingRun(command);
    if (command[1] === 'test:without-examples') change(reports);
    return reports;
  }), /test results/i);
  assert.deepEqual(calls.at(-1), ['run', 'test:without-examples']);
});

test('strict verification rejects a zero exit without a result report', () => {
  assert.throws(() => verify(['--release'], () => undefined), /test results/i);
});
