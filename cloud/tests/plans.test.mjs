import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { createEmulatorAccess } from '../access.mjs';
import { createCloudTrips, baseOf } from '../plans.mjs';
import { configureRoute } from '../../src/domain/routes.mjs';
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
  assert.deepEqual((await plans.load('owner', tripId)).trip, trip);
  assert.equal((await plans.load('guest', tripId)).trip.days[0].visits[0].name, 'Walk');
  assert.equal((await ref.collection('requests').get()).size, 0);
  const history = token => plans.history(token, tripId, { topic: 'itinerary', before: null });
  assert.deepEqual((await history('guest')).entries.map(row => row.revision), [1]);
  const [first, retry] = await Promise.all([send(command), send(command)]);
  const log = await history('guest');
  assert.deepEqual(log.entries.map(row => row.revision), [2, 1]);
  assert.equal(log.entries[0].author, 'owner');
  assert.equal(log.entries[0].changes[0].operation, 'moved');
  assert.equal(log.entries[0].changes[0].day, 2);
  assert.deepEqual(await history('owner'), { ...log, topics: ['all', 'itinerary', 'spending', 'reservations', 'private'] });
  assert.doesNotMatch(JSON.stringify(log), /Walk|guest|versionId|visitId|tripId|@/);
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
  await assert.rejects(history('guest'));
  await assert.rejects(plans.load('guest', tripId));
});

test('the same recovery contract works in local storage and the emulator', async () => {
  const local = createMemoryTripStorage();
  await runRecoveryContract(async trip => local.saveTrip(trip, trip.revision || null));
  await runRecoveryContract(async (trip, previous, operation) => {
    if (!previous) return (await plans.migrate('owner', trip)).trip;
    if (operation.type === 'expense') {
      const { expenseId, description } = operation.expense;
      operation = (await plans.reviewExpense('owner', trip.tripId, {
        base: baseOf(previous), dayId: operation.dayId, travelerVersion: null,
        expense: { expenseId, description, amount: '0.75', payerId: previous.participants[0].id,
          split: 'payer', shares: [], beneficiaryIds: [], reimburse: false },
      })).operation;
    }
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

test('a restricted editor cannot restore a fare, including a known zero, or undo a priced addition', async () => {
  for (const amount of [0, 500]) {
    const local = outline();
    const { dayId, visits: [visit] } = local.days[0];
    const plan = configureRoute(local, {
      days: [{ dayId, origin: 'Port' }],
      legs: [{ dayId, fromId: null, toId: visit.visitId, mode: 'walking', minutes: 10,
        walkingMinutes: 10, estimateMinor: amount }],
    });
    const { trip } = await plans.migrate('owner', plan);
    const { tripId } = trip;
    for (const recipientUid of ['finance', 'route']) {
      const grant = await access.issueInvitation('owner', tripId, { recipientUid, role: 'editor',
        permissions: { spending: recipientUid === 'finance', reservations: false } });
      await access.redeemInvitation(recipientUid, tripId, grant.code);
    }
    const load = async () => (await plans.load('owner', tripId)).trip;
    const edit = { type: 'edit', visitId: visit.visitId, changes: { location: 'New spot' } };
    const send = async (actor, operation) => plans.apply(actor, tripId, {
      key: crypto.randomUUID(), base: baseOf(await load()), operation,
    });
    await send('finance', edit);
    assert.equal((await load()).routeData.legs.length, 0);
    const undo = { type: 'undo' };
    assert.equal((await plans.load('route', tripId)).trip.undo, null);
    await assert.rejects(send('route', undo), /Undo is unavailable|access denied/);
    await send('finance', undo);
    assert.equal((await load()).routeData.legs[0].estimateMinor, amount);
    await assert.rejects(send('route', edit), /protected details/);
    assert.equal((await load()).routeData.legs[0].estimateMinor, amount);
    await send('finance', { type: 'add', dayId, visit: { name: 'Extra stop', estimateMinor: amount } });
    assert.equal((await plans.load('route', tripId)).trip.undo, null);
    await assert.rejects(send('route', undo), /Undo is unavailable|access denied/);
    await send('owner', undo);
    const moved = await send('route', { type: 'move', visitId: visit.visitId, dayId: trip.days[1].dayId });
    assert.equal(moved.trip.undo, 'edit');
    await send('route', undo);
    assert.deepEqual((await load()).days, trip.days);
    assert.deepEqual((await load()).routeData, trip.routeData);
  }
});

test('equal totals cannot mask an undo that swaps estimates between two activities', async () => {
  const source = outline();
  const local = addVisit(source, source.days[0].dayId, { name: 'Museum', estimateMinor: 300 });
  const { trip } = await plans.migrate('owner', local);
  const { tripId } = trip;
  const invitation = await access.issueInvitation('owner', tripId, { recipientUid: 'route', role: 'editor' });
  await access.redeemInvitation('route', tripId, invitation.code);
  const [walk, museum] = trip.days[0].visits;
  const proposal = makeProposal(trip, [
    { type: 'editVisit', visitId: walk.visitId, changes: { estimateMinor: 300 } },
    { type: 'editVisit', visitId: museum.visitId, changes: { estimateMinor: 200 } },
  ], 'swap');
  const preview = await plans.preview('owner', tripId, proposal);
  const { trip: updated } = await plans.apply('owner', tripId, {
    key: 'approve-swap', base: baseOf(trip), operation: { type: 'approve', preview },
  });
  assert.deepEqual(updated.days[0].visits.map(visit => visit.estimateMinor), [300, 200]);
  assert.equal((await plans.load('route', tripId)).trip.undo, null);
  const undo = { key: 'undo-swap', base: baseOf(updated), operation: { type: 'undo' } };
  await assert.rejects(plans.apply('route', tripId, undo), /Undo is unavailable|access denied/);
  assert.deepEqual((await plans.load('owner', tripId)).trip, updated);
  assert.deepEqual((await plans.apply('owner', tripId, undo)).trip.days, trip.days);
});

test('activity history rejects a tainted record without blocking owner revocation', async () => {
  const { trip: { tripId } } = await plans.migrate('owner', outline());
  const invite = await access.issueInvitation('owner', tripId, { recipientUid: 'visitor', role: 'viewer' });
  await access.redeemInvitation('visitor', tripId, invite.code);
  const marker = db.doc('tripAccess/' + tripId);
  await marker.update({ activity: JSON.stringify([{ email: 'Unexpected field' }]) });
  await assert.rejects(plans.history('visitor', tripId, { topic: 'all', before: null }));
  await access.revoke('owner', tripId, 'visitor');
  await assert.rejects(plans.load('visitor', tripId));
  const log = await plans.history('owner', tripId, { topic: 'all', before: null });
  assert.deepEqual(log.entries.map(row => row.changes), [
    [{ item: 'access', operation: 'revoked' }, { item: 'history', operation: 'omitted' }],
  ]);
});

test('activity history identifies the reviewed stop after a same-day reorder', async () => {
  const source = outline();
  const local = addVisit(source, source.days[0].dayId, { name: 'Second stop' });
  const { trip } = await plans.migrate('owner', local);
  const { tripId, days: [day] } = trip;
  const visitId = day.visits[0].visitId;
  const proposal = makeProposal(trip, [{ type: 'moveVisit', visitId, dayId: day.dayId, index: 1 }], 'swap');
  const preview = await plans.preview('owner', tripId, proposal);
  const { trip: updated } = await plans.apply('owner', tripId, {
    key: 'reviewed-move', base: baseOf(trip), operation: { type: 'approve', preview },
  });
  assert.equal(updated.days[0].visits[1].visitId, visitId);
  const history = async () => (await plans.history('owner', tripId, { topic: 'all', before: null })).entries[0].changes;
  assert.deepEqual(await history(), [{ item: 'visit', operation: 'approved', day: 1, number: 2 }]);
  await plans.apply('owner', tripId, { key: 'undo', base: baseOf(updated), operation: { type: 'undo' } });
  assert.deepEqual(await history(), [{ item: 'visit', operation: 'undone', day: 1, number: 1, count: 2 }]);
});
