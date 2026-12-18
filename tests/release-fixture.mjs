// Only fabricated local records for testing the private verifier. Nothing is
// submitted to an issue tracker, reviewer or hosting service.
import { createHash } from 'node:crypto';

const hash = source => createHash('sha256').update(source).digest('hex');
const sha = seed => hash(String(seed)).slice(0, 40);
const manifest = { version: '1.0.0-rc.1', revision: sha('merge38'), tree: sha('tree38'),
  packages: [{ sha256: hash('client') }, { sha256: hash('examples') }] };
const decision = { version: manifest.version, blocked: [], publication: 'withheld' };
const suite = command => ({ command, passed: 8, failed: 0, skipped: 0, todo: 0, cancelled: 0 });

function synthetic(number) {
  const id = 'R' + String(number).padStart(2, '0'), issue = 112 + number;
  const revision = sha('review' + number), tree = sha('tree' + number), merge = sha('merge' + number);
  const artifact = hash('private fixture ' + number);
  return { id, issue, revision, tree, merge, gates: {
    acceptance: { criteria: 'complete', documented: true, failures: 'passed' },
    unit: { ...suite('node --test tests/unit.test.mjs'), boundaries: 'passed' },
    integration: { ...suite('node --test tests/integration.test.mjs'), failures: 'passed' },
    endToEnd: { ...suite('node --test tests/browser/journey.mjs'), workflow: 'passed', edges: 'passed', recovery: 'passed' },
    regression: { verify: suite('npm run verify'), mobile: suite('npm run test:mobile'), cloud: suite('npm run test:cloud') },
    review: { model: 'Claude Opus 5.5', result: 'clean', revision, tree, findings: 0 },
    pullRequest: { number: 1000 + number, issue, head: revision, approved: revision, merged: merge, mergeTree: tree,
      state: 'merged', run: 2000 + number, checks: { planner: 'success', mobile: 'success', firestore: 'success' } },
    deployment: { environment: 'private', result: 'ready', revision: merge, tree, artifact, serving: artifact, rollback: sha('old' + number) },
    live: { workflow: 'passed', regression: 'passed', revision: merge, serving: artifact,
      ...(number === 38 && { owner: 'passed', guest: 'passed', offline: 'passed', rollback: 'passed' }) },
    closure: { issue, state: 'completed', comment: 3000 + number, sanitized: true, findings: 0, openGates: 0 },
  } };
}

function fixture() {
  return { schema: 1, version: manifest.version, revision: manifest.revision, tree: manifest.tree,
    manifest: hash(JSON.stringify(manifest)), publication: 'withheld', records: Array.from({ length: 38 }, (_, i) => synthetic(i + 1)) };
}

export { decision, fixture, hash, manifest, sha, synthetic };
