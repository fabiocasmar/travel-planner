import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { requireFields } from '../src/domain/validation.mjs';
import { auditRepository } from './audit-git.mjs';
import { privateCategories } from './privacy-rules.mjs';

const digest = text => createHash('sha256').update(text).digest('hex');
const positive = n => Number.isSafeInteger(n) && n > 0;
const hex = (value, length) => typeof value === 'string' && value.length === length && /^[0-9a-f]+$/.test(value) && !/^0+$/.test(value);
const commit = value => hex(value, 40);

function check(valid) {
  if (!valid) throw new Error('Missing or conflicting release evidence.');
}

// A maintainer supplies the expected SHA-256 separately after reviewing the
// source receipts. A local digest alone cannot authenticate a provider.
export function readEvidence(path, expected) {
  const stat = lstatSync(path);
  check(stat.isFile() && stat.nlink === 1 && stat.size > 0 && stat.size <= 1024 * 1024);
  check(process.platform === 'win32' || (stat.mode & 0o077) === 0);
  const bytes = readFileSync(path);
  check(hex(expected, 64) && digest(bytes) === expected);
  const data = JSON.parse(bytes);
  // Reject duplicate keys, invalid UTF-8, unreviewed whitespace and extra text.
  check(bytes.equals(Buffer.from(JSON.stringify(data) + '\n')) && !privateCategories(bytes.toString()).length);
  return data;
}

function exact(record, values) {
  requireFields(record, Object.keys(values));
  for (const key of Object.keys(values)) check(record[key] === values[key]);
}

const npmTest = /^npm (?:test|run (?:verify|test:(?:browser|mobile|example|without-examples|cloud)))$/;
const nodeTest = /^node --test(?: --test-concurrency=1)?(?: (?:cloud\/)?tests\/[\w./*,{}-]+\.mjs)+$/;

function passing(suite, command, coverage = {}) {
  check(positive(suite.passed) && typeof command === 'string' && command.length <= 256
    && !command.includes('..') && (npmTest.test(command) || nodeTest.test(command)));
  exact(suite, { command, passed: suite.passed, failed: 0, skipped: 0, todo: 0, cancelled: 0, ...coverage });
}

const gates = ['acceptance', 'unit', 'integration', 'endToEnd', 'regression',
  'review', 'pullRequest', 'deployment', 'live', 'closure'];

function verifyRecord(record, ordinal) {
  requireFields(record, ['id', 'issue', 'revision', 'tree', 'merge', 'gates']);
  const { id, issue, revision, tree, merge } = record;
  check(id === 'R' + String(ordinal).padStart(2, '0') && issue === 112 + ordinal);
  check(commit(revision) && commit(tree) && commit(merge));
  requireFields(record.gates, gates);
  const { acceptance, unit, integration, endToEnd, regression, review, pullRequest, deployment, live, closure } = record.gates;
  exact(acceptance, { criteria: 'complete', documented: true, failures: 'passed' });
  passing(unit, unit.command, { boundaries: 'passed' });
  passing(integration, integration.command, { failures: 'passed' });
  passing(endToEnd, endToEnd.command, { workflow: 'passed', edges: 'passed', recovery: 'passed' });
  requireFields(regression, ['verify', 'mobile', 'cloud']);
  passing(regression.verify, 'npm run verify');
  passing(regression.mobile, 'npm run test:mobile');
  passing(regression.cloud, 'npm run test:cloud');
  exact(review, { model: 'Claude Opus 5.5', result: 'clean', revision, tree, findings: 0 });
  const { number, run, checks } = pullRequest;
  check(positive(number) && number > 150 && positive(run));
  exact(pullRequest, { number, issue, head: revision, approved: revision, merged: merge,
    mergeTree: tree, state: 'merged', run, checks });
  exact(checks, { planner: 'success', mobile: 'success', firestore: 'success' });
  const { artifact, rollback } = deployment;
  check(hex(artifact, 64) && commit(rollback) && rollback !== merge);
  exact(deployment, { environment: 'private', result: 'ready', revision: merge, tree, artifact, serving: artifact, rollback });
  exact(live, { workflow: 'passed', regression: 'passed', revision: merge, serving: artifact,
    ...(id === 'R38' && { owner: 'passed', guest: 'passed', offline: 'passed', rollback: 'passed' }) });
  check(positive(closure.comment));
  exact(closure, { issue, state: 'completed', comment: closure.comment, sanitized: true, findings: 0, openGates: 0 });
}

// The check is deliberately offline. It binds reviewed and merged trees to
// local Git objects, with replacements disabled by the distribution audit.
export function sourceCheck(root, target) {
  const { git, findings } = auditRepository(root);
  check(!findings.length && git('rev-parse', 'HEAD').toString().trim() === target);
  // Compare the returned commit directly. An ancestor must be the merge
  // base even when two commits have identical trees.
  const ancestor = (earlier, later) => check(git('merge-base', earlier, later).toString().trim() === earlier);
  return ({ revision, tree, merge, gates }) => {
    for (const hash of [revision, merge]) {
      check(git('rev-parse', '--verify', hash + '^{tree}').toString().trim() === tree);
      check(git('cat-file', '-t', hash).toString().trim() === 'commit');
    }
    ancestor(revision, merge);
    ancestor(merge, target);
    const { rollback } = gates.deployment;
    check(rollback !== merge && git('cat-file', '-t', rollback).toString().trim() === 'commit');
    // A review head is an ancestor of its merge, but redeploying its
    // identical tree cannot roll back the release. Follow deployment
    // history along first parents, excluding the incoming branch.
    check(git('rev-parse', '--verify', rollback + '^{tree}').toString().trim() !== tree);
    const previous = git('rev-list', '--first-parent', merge).toString().trim().split('\n').slice(1);
    check(previous.includes(rollback));
    return true;
  };
}

export function verifyEvidence(data, manifest, decision, inspect) {
  const { version, revision, tree } = manifest;
  exact(decision, { version, blocked: decision.blocked, publication: 'withheld' });
  check(Array.isArray(decision.blocked) && !decision.blocked.length);
  const { records } = data;
  exact(data, { schema: 1, version, revision, tree, manifest: digest(JSON.stringify(manifest)), publication: 'withheld', records });
  check(Array.isArray(records) && records.length === 38);
  const seen = new Map();
  for (const [index, record] of records.entries()) {
    verifyRecord(record, index + 1);
    for (const [key, value] of Object.entries({ pr: record.gates.pullRequest.number, merge: record.merge,
      run: record.gates.pullRequest.run, comment: record.gates.closure.comment })) {
      if (!seen.has(key)) seen.set(key, new Set());
      check(!seen.get(key).has(value));
      seen.get(key).add(value);
    }
  }
  check(records.at(-1).merge === revision && records.at(-1).tree === tree);
  for (const record of records) check(inspect(record) === true);
  return { predecessors: 37, publicationApproved: false };
}
