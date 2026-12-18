// Each phase runs in a fresh Node process, from the selected release root.
// Synthetic fixtures cross restarts through private pipes and the emulator.
import { rehearseOwner } from './owner.mjs';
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
const state = JSON.parse(readFileSync(0, 'utf8'));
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
  assert.deepEqual(editor.trip, owner.trip);
  await request('outsider', undefined, 403);
  await request('signed-out', undefined, 401);
  const files = (scope, input) => ({ action: 'extension', scope, input: { name: 'privateFiles', input } });
  const apply = input => request('editor', { action: 'apply', scope: editor.scope, input });

  if (stage === 'upgrade') {
    assert.deepEqual(baseOf(editor.trip), state.baseline);
    const visit = await apply({ key: 'visit', base: state.baseline,
      operation: { type: 'complete', visitId, actualDate: date } });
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
    state.active = baseOf((await request('owner')).trip);
    assert.equal(state.active.revision, state.baseline.revision + 4);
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
    assert.deepEqual(retry.trip, owner.trip);
    await access.revoke('owner', tripId, 'editor');
    await request('editor', undefined, 403);
    await request('owner', { action: 'signOut', scope: owner.scope });
    await request('owner', undefined, 401);
  }
  process.stdout.write(JSON.stringify(state));
} finally {
  server.closeAllConnections();
  server.close();
  await deleteApp(app);
}
