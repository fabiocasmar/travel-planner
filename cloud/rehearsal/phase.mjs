// Each phase runs in a fresh Node process, from the selected release root.
// Synthetic fixtures cross restarts through private pipes and the emulator.
import { rehearseOwner } from './owner.mjs';
import { watchRuntime } from './runtime.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const projectId = process.env.GCLOUD_PROJECT;
assert.equal(projectId, 'demo-planner-test');
assert.match(process.env.FIRESTORE_EMULATOR_HOST, /^127\.0\.0\.1:\d+$/);
const stage = process.argv[2];
assert.ok(['seed', 'upgrade', 'interrupt', 'restore', 'rollback'].includes(stage));
const { state, manifest } = JSON.parse(readFileSync(0, 'utf8'));
const finish = watchRuntime(process.cwd(), manifest);
const local = path => pathToFileURL(join(process.cwd(), path));
const { getFirestore } = createRequire(local('cloud/package.json'))('firebase-admin/firestore');
const { initializeApp, deleteApp } = createRequire(local('cloud/package.json'))('firebase-admin/app');
const { createEmulatorAccess } = await import(local('cloud/access.mjs'));
const { createPrivateHost } = await import(local('cloud/private-host.mjs'));
const { baseOf } = await import(local('cloud/plans.mjs'));
const { createTrip, addVisit, fromBackup } = await import(local('src/domain/trips.mjs'));
const app = initializeApp({ projectId });
const access = createEmulatorAccess({ app, verifyIdToken: async uid =>
  ({ uid, email_verified: true, firebase: { sign_in_provider: 'password' } }) });
const server = createServer();
try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const sessions = new Map();
  const host = createPrivateHost({
    enabled: true, origin, access, files: true,
    session: req => sessions.get(req.headers.cookie),
    signOut: req => sessions.delete(req.headers.cookie),
  });
  server.on('request', host.handler);

  if (stage === 'seed') {
    const fresh = createTrip({ title: 'Harbor', startDate: '2037-04-06', endDate: '2037-04-07', currency: 'EUR' });
    const first = fresh.days[0];
    const draft = addVisit(fresh, first.dayId, { name: 'Ferry' });
    const { trip } = await host.plans.migrate('owner', draft);
    const grant = await access.issueInvitation('owner', trip.tripId, { recipientUid: 'editor', role: 'editor' });
    await access.redeemInvitation('editor', trip.tripId, grant.code);
    Object.assign(state, { tripId: trip.tripId, dayId: first.dayId, date: first.date,
      visitId: trip.days[0].visits[0].visitId, baseline: baseOf(trip) });
  }

  const { tripId, visitId, dayId, date } = state;
  const cookies = {};
  for (const token of ['owner', 'editor', 'outsider']) {
    cookies[token] = 'trial=' + randomUUID();
    sessions.set(cookies[token], { token, tripId });
  }
  const request = async (user, body = { action: 'load' }, status = 200, selected = tripId) => {
    const session = sessions.get(cookies[user]);
    if (session) session.tripId = selected;
    const response = await fetch(origin + '/shared/api', {
      method: 'POST', headers: { origin, cookie: cookies[user] ?? '', 'content-type': 'application/json' },
      body: JSON.stringify(body), signal: AbortSignal.timeout(10000),
    });
    assert.equal(response.status, status);
    const result = await response.json();
    if (status !== 200) assert.deepEqual(result, {});
    return result;
  };
  const owner = await request('owner');
  let editor = await request('editor');
  // The fixture predates scoped invitations. Keep the explicit payment
  // rehearsal under a deliberate grant, never a default grant on upgrade.
  if (stage !== 'rollback' && !Object.hasOwn(editor.trip, 'expenses')) {
    assert.equal(editor.trip.currency, undefined);
    assert.equal(editor.trip.reservations, undefined);
    const grant = await access.issueInvitation('owner', tripId, { recipientUid: 'editor', role: 'editor',
      permissions: { spending: true, reservations: true, spendingVersion: 2 } });
    await access.redeemInvitation('editor', tripId, grant.code);
    editor = await request('editor');
  }
  assert.equal(editor.role, 'editor');
  assert.equal(owner.role, 'owner');
  if (['interrupt', 'restore', 'rollback'].includes(stage)) {
    // Applying the poll during upgrade is an owner edit. The editor may see the added
    // stop, but must never inherit permission to undo it.
    assert.equal(owner.trip.undo, 'edit');
    assert.deepEqual(editor.trip, { ...owner.trip, undo: null });
  } else assert.deepEqual(editor.trip, owner.trip);
  await request('outsider', undefined, 403);
  await request('signed-out', undefined, 401);
  const files = (scope, input) => ({ action: 'extension', scope, input: { name: 'privateFiles', input } });
  const apply = input => request('editor', { action: 'apply', scope: editor.scope, input });

  if (stage === 'upgrade') {
    assert.deepEqual(baseOf(editor.trip), state.baseline);
    const completion = { key: 'visit', base: state.baseline,
      operation: { type: 'completeOffline', completions: [{ visitId, actualDate: date }] } };
    const visit = await apply(completion);
    assert.equal(visit.replayed, false);
    assert.equal((await apply(completion)).replayed, true);
    const base = baseOf(visit.trip);
    const { operation } = await request('editor', { action: 'reviewExpense', scope: editor.scope,
      input: { base, dayId, travelerVersion: null, expense: {
        expenseId: randomUUID(), description: 'Lunch', amount: '12.00', payerId: visit.trip.travelers[0].id,
        split: 'payer', shares: [], beneficiaryIds: [], reimburse: false,
      } } });
    state.payment = { key: 'lunch', base, operation };
    const paid = await apply(state.payment);
    assert.equal(paid.replayed, false);
    assert.equal(paid.trip.revision, state.baseline.revision + 2);

    // Restore a prior schedule in the newer release. On rollback the old
    // server must still read both the pending addition and the payment.
    const added = await apply({ key: 'add', base: baseOf(paid.trip),
      operation: { type: 'add', dayId, visit: { name: 'Museum' } } });
    const { createLibrary } = await import(local('cloud/library.mjs'));
    const library = createLibrary({ db: getFirestore(app), access, ownerUid: 'owner', pilotTripId: tripId });
    const call = input => library({ uid: 'owner', token: 'owner' }, { ...input, tripId });
    const { versions: [{ id }] } = await call({ action: 'itineraries' });
    const target = { id, expectedRevision: added.trip.revision };
    const { review } = await call({ ...target, action: 'previewItinerary' });
    await call({ ...target, action: 'restoreItinerary', review, key: 'restore' });
    const saved = (await request('owner')).trip;
    assert.equal(saved.revision, state.baseline.revision + 4);
    const poll = (actor, input) => request(actor, { action: 'poll', scope: actor === 'owner' ? owner.scope : editor.scope, input });
    const { poll: opened } = await poll('owner', { op: 'open', key: randomUUID(), previous: null,
      kind: 'activity', expectedRevision: saved.revision, confirmed: true, labels: ['Garden', 'Square'] });
    await poll('editor', { op: 'vote', id: opened.id, choice: 0, version: 0 });
    await poll('owner', { op: 'close', id: opened.id });
    const choice = { id: opened.id, expectedRevision: saved.revision, dayId: saved.days[1].dayId };
    const outcome = await poll('owner', { op: 'preview', ...choice });
    await poll('owner', { ...choice, op: 'apply', review: outcome.review, key: randomUUID(), confirmed: true });
    state.active = baseOf((await request('owner')).trip);
    assert.equal(state.active.revision, state.baseline.revision + 5);
    const { poll: active } = await poll('owner', { op: 'open', key: randomUUID(), previous: opened.id,
      kind: 'destination', expectedRevision: state.active.revision, confirmed: true, labels: ['Cove', 'Bay'] });
    await poll('editor', { op: 'vote', id: active.id, choice: 1, version: 0 });
    const backup = await request('owner', files(owner.scope, { op: 'saveRecovery', ttlMs: 86400000 }));
    state.fileId = backup.fileId;
    state.checksum = backup.sha256;
  }

  if (stage !== 'seed') {
    const verify = trip => {
      assert.equal(trip.tripId, tripId);
      assert.deepEqual(trip.visitFacts.map(v => [v.visitId, v.actualDate]), [[visitId, date]]);
      assert.deepEqual(trip.expenses.map(e => [e.expenseId, e.dayId, e.amountMinor]),
        [[state.payment.operation.expense.expenseId, dayId, 1200]]);
      assert.equal(trip.currency, 'EUR');
      assert.equal(trip.days[1].visits[0].name, 'Garden');
      assert.doesNotMatch(JSON.stringify(trip), /groupPoll|ballots|Cove|Square/);
    };
    const saved = await request('owner');
    verify(saved.trip);
    assert.deepEqual(saved.trip.pendingVisits, ['Museum']);
    assert.deepEqual(baseOf(saved.trip), state.active);
    const file = await request('owner', files(owner.scope, { op: 'download', fileId: state.fileId }));
    assert.equal(file.sha256, state.checksum);
    verify(fromBackup(JSON.parse(Buffer.from(file.base64, 'base64').toString('utf8'))));
    assert.deepEqual(await request('editor', files(editor.scope, { op: 'list' })), []);
    await request('editor', files(editor.scope, { op: 'download', fileId: state.fileId }), 503);
    assert.equal((await fetch(origin + '/privateFiles/' + state.fileId)).status, 404);
  }
  await rehearseOwner({ stage, state, local, access, request, db: getFirestore(app) });
  if (stage === 'rollback') {
    // The old build must recognize a lost acknowledgement from the newer one.
    const retry = await apply(state.payment);
    assert.equal(retry.replayed, true);
    assert.deepEqual(retry.trip, editor.trip);
    await access.revoke('owner', tripId, 'editor');
    await request('editor', undefined, 403);
    await request('owner', { action: 'signOut', scope: owner.scope });
    await request('owner', undefined, 401);
  }
  process.stdout.write(JSON.stringify({ state, loaded: finish() }));
} finally {
  server.closeAllConnections();
  server.close();
  await deleteApp(app);
}
