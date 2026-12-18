import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { createEmulatorAccess } from '../access.mjs';
import { createCloudTrips, baseOf } from '../plans.mjs';
import { addVisit, createTrip } from '../../src/domain/trips.mjs';
import { makeProposal, previewProposal } from '../../src/domain/proposals.mjs';
import { createMemoryTripStorage } from '../../src/storage/trips.mjs';
import { runRecoveryContract } from '../../tests/shared-recovery.mjs';

const projectId = process.env.GCLOUD_PROJECT;
assert.equal(projectId, 'demo-planner-test');
assert.match(process.env.FIRESTORE_EMULATOR_HOST, /^127\.0\.0\.1:\d+$/);
const app = initializeApp({ projectId }, 'storage-test');
const db = getFirestore(app);
after(() => deleteApp(app));
const access = createEmulatorAccess({ app, verifyIdToken: async uid =>
  ({ uid, email_verified: true, firebase: { sign_in_provider: 'password' } }) });
const plans = createCloudTrips(access);

function outline() {
  const draft = createTrip({ title: 'Planner', startDate: '2034-06-01', endDate: '2034-06-30', currency: 'JPY' });
  return addVisit(draft, draft.days[0].dayId, { name: 'Walk', estimateMinor: 200 });
}

test('the owner can safely repeat a thirty-day migration and another account cannot claim it', async () => {
  const local = outline();
  const { tripId } = local;
  const { trip } = await plans.migrate('owner', local);
  const ref = db.collection('trips').doc(tripId);
  const parts = await ref.collection('parts').get();
  assert.equal(parts.docs.filter(d => d.id.startsWith('day-')).length, 30);
  assert.equal((await ref.get()).get('days'), undefined);
  assert.deepEqual((await plans.migrate('owner', local)).trip, trip);
  assert.equal((await ref.collection('parts').get()).size, parts.size);
  assert.equal((await ref.collection('versions').get()).size, 1);
  await assert.rejects(plans.migrate('stranger', local));
  await assert.rejects(plans.migrate('owner', { ...local, title: 'Changed' }));
  await assert.rejects(plans.load('stranger', tripId));
  const wrong = outline();
  wrong.days[0].visits[0].visitId = wrong.tripId;
  await assert.rejects(plans.migrate('owner', wrong));
  assert.equal((await db.collection('trips').doc(wrong.tripId).get()).exists, false);
});

test('two days, request receipt and active marker commit together, preserving unrelated days', async () => {
  const { trip } = await plans.migrate('owner', outline());
  const { tripId, days: [a,b,c] } = trip;
  const ref = db.collection('trips').doc(tripId);
  const day = d => ref.collection('parts').doc('day-' + d.dayId).get();
  const before = await day(c);
  const command = { key: 'move', base: baseOf(trip), operation: {
    type: 'move', visitId: a.visits[0].visitId, dayId: b.dayId, index: 0,
  } };
  const send = (input, service = plans, actor = 'owner') => service.apply(actor, tripId, input);
  const viewer = await access.issueInvitation('owner', tripId, { recipientUid: 'guest', role: 'viewer' });
  await access.redeemInvitation('guest', tripId, viewer.code);
  await assert.rejects(send(command, plans, 'guest'));
  await assert.rejects(send({ ...command, operation: { ...command.operation, dayId: 'other' } }));
  await assert.rejects(send({ ...command, operation: { ...command.operation, index: '0' } }));
  for (const change of [{ currentVersionId: 'old' }, { factsRevision: 9 }, { routeRevision: 0 }, { revision: 0 }]) {
    await assert.rejects(send({ ...command, base: { ...command.base, ...change } }));
  }
  const interrupted = createCloudTrips({
    withTrip: (token, id, role, work) => access.withTrip(token, id, role, async context => {
      await work(context);
      throw new Error('interrupted');
    }),
  });
  await assert.rejects(send(command, interrupted), /interrupted/);
  assert.deepEqual((await plans.load('guest', tripId)).trip, trip);
  assert.equal((await ref.collection('requests').get()).size, 0);
  const [first, retry] = await Promise.all([send(command), send(command)]);
  assert.deepEqual(first.trip, retry.trip);
  assert.equal(first.trip.routeRevision, trip.routeRevision + 1);
  assert.equal(first.trip.revision, trip.revision + 1);
  assert.equal((await day(a)).data().value.visits.length, 0);
  assert.equal((await day(b)).data().value.visits[0].visitId, a.visits[0].visitId);
  assert.ok(before.updateTime.isEqual((await day(c)).updateTime));
  assert.equal((await ref.get()).data().currentVersionId, first.trip.currentVersionId);
  assert.equal((await ref.collection('versions').get()).size, 2);
  assert.equal((await ref.collection('requests').get()).size, 1);
  await assert.rejects(send({ ...command, operation: { type: 'undo' } }));
  await assert.rejects(send({ ...command, key: 'second' }));
  await access.revoke('owner', tripId, 'guest');
  await assert.rejects(plans.load('guest', tripId));
});

test('the same recovery contract works in local storage and the emulator', async () => {
  const local = createMemoryTripStorage();
  await runRecoveryContract(async trip => local.saveTrip(trip, trip.revision || null));
  await runRecoveryContract(async (trip, previous, operation) => {
    if (!previous) return (await plans.migrate('owner', trip)).trip;
    return (await plans.apply('owner', trip.tripId, {
      key: crypto.randomUUID(), base: baseOf(previous), operation,
    })).trip;
  });
});

test('an obsolete proposal cannot replace a new confirmed fact', async () => {
  const { trip } = await plans.migrate('owner', outline());
  const { tripId, days: [a,b] } = trip;
  const visitId = a.visits[0].visitId;
  const proposal = makeProposal(trip, [{ type: 'moveVisit', visitId, dayId: b.dayId }], 'old');
  const preview = await previewProposal(trip, proposal, { canEdit: true, now: Date.now() });
  const { trip: latest } = await plans.apply('owner', tripId, {
    key: 'done', base: baseOf(trip), operation: { type: 'complete', visitId, actualDate: a.date },
  });
  await assert.rejects(plans.apply('owner', tripId, {
    key: 'approve', base: baseOf(latest), operation: { type: 'approve', preview },
  }));
  assert.deepEqual((await plans.load('owner', tripId)).trip, latest);
});

test('malformed editor inputs never create a version or silently substitute a traveler', async () => {
  const local = outline();
  const { dayId, visits: [visit] } = local.days[0];
  Object.assign(visit, { time: '10:00', durationMinutes: 60, fixed: true });
  const { trip } = await plans.migrate('owner', local);
  const send = operation => plans.apply('owner', trip.tripId, { key: 'once', base: baseOf(trip), operation });
  const add = { type: 'add', dayId, visit: { name: 'Overlap', fixed: true, time: '10:15', durationMinutes: 10 } };
  const expense = { expenseId: 'entry', amountMinor: 10, description: 'Entry' };
  for (const changes of [true, [], {}, { mode: null }]) {
    await assert.rejects(send({ type: 'edit', visitId: visit.visitId, changes }));
  }
  for (const patch of [{ payerId: null }, { date: null }, { budgetOwnerId: 0 }, { allocations: 'shared' }]) {
    await assert.rejects(send({ type: 'expense', dayId, expense: { ...expense, ...patch } }));
  }
  await assert.rejects(send(add), /overlap/i);
  assert.deepEqual((await plans.load('owner', trip.tripId)).trip, trip);
  assert.equal((await send({ ...add, confirmed: true })).trip.days[0].visits.length, 2);
});

test('a duplicate domain event reserves the new request key without a second revision', async () => {
  const { trip } = await plans.migrate('owner', outline());
  const day = trip.days[0];
  const operation = { type: 'complete', visitId: day.visits[0].visitId, actualDate: day.date };
  const submit = req => plans.apply('owner', trip.tripId, req);
  const done = (await submit({ key: 'done', base: baseOf(trip), operation })).trip;
  const duplicate = { key: 'repeat', base: baseOf(done), operation };
  assert.equal((await submit(duplicate)).trip.revision, done.revision);
  const other = { type: 'add', dayId: day.dayId, visit: { name: 'Other place' } };
  await assert.rejects(submit({ ...duplicate, operation: other }), /already used/i);
  const changed = await submit({ ...duplicate, key: 'different', operation: other });
  assert.deepEqual((await submit(duplicate)).trip, changed.trip);
});

test('two simultaneous moves on one host use distinct transactions in revision order', async () => {
  const { trip } = await plans.migrate('owner', outline());
  const [first, second] = trip.days;
  const request = { key: 'transfer', base: baseOf(trip),
    operation: { type: 'move', visitId: first.visits[0].visitId, dayId: second.dayId, index: 0 } };
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  let active = 0, maximum = 0, count = 0;
  const host = createCloudTrips({ async withTrip(...args) {
    active++;
    maximum = Math.max(active, maximum);
    try {
      if (++count === 1) {
        started.resolve();
        await release.promise;
      }
      return await access.withTrip(...args);
    } finally { active--; }
  } });
  const submit = () => host.apply('owner', trip.tripId, request);
  const result = submit();
  await started.promise;
  const replay = submit();
  await new Promise(resolve => setImmediate(resolve));
  release.resolve();
  const [saved, duplicate] = await Promise.all([result, replay]);
  assert.equal(maximum, 1);
  assert.equal(count, 2);
  assert.equal(saved.replayed, false);
  assert.equal(duplicate.replayed, true);
  assert.deepEqual(saved.trip, duplicate.trip);
  assert.equal(saved.trip.revision, trip.revision + 1);
});

test('an aborted move only reports success after another host commits the identical receipt', async () => {
  const { trip } = await plans.migrate('owner', outline());
  const [first, second] = trip.days;
  const request = { key: 'transfer', base: baseOf(trip),
    operation: { type: 'move', visitId: first.visits[0].visitId, dayId: second.dayId, index: 0 } };
  const abort = Object.assign(new Error('Transaction aborted'), { code: 10 });
  const attempts = [];
  const other = createCloudTrips({ async withTrip(token, id, mode, work) {
    attempts.push(mode);
    if (mode === 'edit') throw abort;
    return access.withTrip(token, id, mode, work);
  } });
  const submit = (input = request) => other.apply('owner', trip.tripId, input);
  await assert.rejects(submit(), error => error === abort);
  assert.deepEqual(attempts.splice(0), ['edit', 'read']);
  const saved = await plans.apply('owner', trip.tripId, request);
  assert.equal(saved.replayed, false);
  const replay = await submit();
  assert.equal(replay.replayed, true);
  assert.deepEqual(replay.trip, saved.trip);
  assert.deepEqual(attempts.splice(0), ['edit', 'read']);
  await assert.rejects(submit({ ...request, operation: { ...request.operation, dayId: trip.days[2].dayId } }),
    /Request key already used/);
  assert.deepEqual(attempts, ['edit', 'read']);
});
