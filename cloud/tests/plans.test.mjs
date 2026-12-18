import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { createEmulatorAccess } from '../access.mjs';
import { applySharedRequest, createCloudTrips, baseOf } from '../plans.mjs';
import { digest } from '../records.mjs';
import { configureRoute } from '../../src/domain/routes.mjs';
import { saveReservation } from '../../src/domain/reservations.mjs';
import { moveVisit } from '../../src/domain/visits.mjs';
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

async function paymentRace() {
  const { trip } = await plans.migrate('owner', outline());
  const { tripId } = trip;
  const invitation = await access.issueInvitation('owner', tripId, { recipientUid: 'payer', role: 'editor',
    permissions: { spending: true, reservations: false, spendingVersion: 2 } });
  await access.redeemInvitation('payer', tripId, invitation.code);
  const base = baseOf(trip);
  const { operation } = await plans.reviewExpense('payer', tripId, { base, dayId: trip.days[0].dayId, travelerVersion: null,
    expense: { expenseId: 'fare', description: 'Boat', amount: '125', payerId: trip.participants[0].id,
      split: 'payer', shares: [], beneficiaryIds: [], reimburse: false } });
  const request = { key: 'payment-once', operation, base };
  const ledger = async () => (await plans.load('owner', tripId)).trip;
  return { tripId, request, ledger };
}

test('simultaneous payment requests do not compete for the same receipt and each rechecks its own scope', async () => {
  const { tripId, request, ledger } = await paymentRace();
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  let active = 0, maximum = 0, calls = 0;
  const guarded = createCloudTrips({
    async withTrip(...args) {
      active++;
      maximum = Math.max(maximum, active);
      const order = ++calls;
      try {
        if (order === 1) {
          entered.resolve();
          await release.promise;
        }
        return await access.withTrip(...args);
      } finally { active--; }
    },
  });
  const send = input => guarded.apply('payer', tripId, input);
  const first = send(request);
  await entered.promise;
  const replay = send(request);
  const altered = structuredClone(request);
  altered.operation.expense.amountMinor++;
  const rejected = assert.rejects(send(altered), /Request key already used/);
  await new Promise(resolve => setImmediate(resolve));
  release.resolve();
  const [committed, second] = await Promise.all([first, replay, rejected]);
  assert.equal(maximum, 1);
  assert.equal(calls, 3);
  assert.equal(committed.replayed, false);
  assert.equal(second.replayed, true);
  assert.deepEqual(committed.trip, second.trip);
  const stored = await ledger();
  assert.deepEqual(stored.expenses.map(item => item.amountMinor), [125]);
  const spending = await plans.history('payer', tripId, { topic: 'spending', before: null });
  assert.deepEqual(spending.entries.map(row => row.revision), [2]);
  assert.deepEqual(spending.entries[0].changes, [{ item: 'payment', operation: 'added', number: 1 }]);
  assert.equal(stored.revision, 2);
  assert.equal((await db.collection('trips').doc(tripId).collection('requests').get()).size, 1);
});

test('a queued payment request must pass fresh membership checks after an unconfirmed charge', async () => {
  const { tripId, request, ledger } = await paymentRace();
  const committed = Promise.withResolvers(), release = Promise.withResolvers();
  let calls = 0;
  const guarded = createCloudTrips({
    async withTrip(...args) {
      const order = ++calls;
      const result = await access.withTrip(...args);
      if (order === 1) {
        committed.resolve();
        await release.promise;
        throw new Error('Missing payment response');
      }
      return result;
    },
  });
  const send = () => guarded.apply('payer', tripId, request);
  const lost = assert.rejects(send(), /Missing payment response/);
  await committed.promise;
  const queued = send().then(result => result.role, error => error.message);
  await new Promise(resolve => setImmediate(resolve));
  const early = calls;
  await access.revoke('owner', tripId, 'payer');
  release.resolve();
  await lost;
  assert.equal(await queued, 'Trip access denied.');
  assert.equal(early, 1);
  assert.equal(calls, 2);
  assert.equal((await ledger()).expenses.length, 1);
});

test('simultaneous payment on another host permits only a matching committed receipt after contention', async () => {
  const { tripId, request, ledger } = await paymentRace();
  const attempts = [];
  const abort = Object.assign(new Error('Transaction lock timeout'), { code: 10 });
  const service = createCloudTrips({
    async withTrip(token, id, permission, work) {
      attempts.push(permission);
      if (permission === 'edit') throw abort;
      return access.withTrip(token, id, permission, work);
    },
  });
  const submit = (input = request) => service.apply('payer', tripId, input);
  await assert.rejects(submit(), error => error === abort);
  assert.deepEqual(attempts.splice(0), ['edit', 'read']);
  assert.equal((await ledger()).expenses.length, 0);
  const first = await plans.apply('payer', tripId, request);
  const replay = await submit();
  assert.equal(replay.replayed, true);
  assert.deepEqual(replay.trip, first.trip);
  assert.deepEqual(attempts.splice(0), ['edit', 'read']);
  const altered = structuredClone(request);
  altered.operation.expense.amountMinor++;
  await assert.rejects(submit(altered), /Request key already used/);
  assert.deepEqual(attempts.splice(0), ['edit', 'read']);
  await access.revoke('owner', tripId, 'payer');
  await assert.rejects(submit(), /Trip access denied/);
  assert.deepEqual(attempts, ['edit', 'read']);
  assert.equal((await ledger()).expenses.length, 1);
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
        permissions: { spending: recipientUid === 'finance', reservations: false,
          ...(recipientUid === 'finance' && { spendingVersion: 2 }) } });
      await access.redeemInvitation(recipientUid, tripId, grant.code);
    }
    const load = async () => (await plans.load('owner', tripId)).trip;
    const edit = { type: 'edit', visitId: visit.visitId, changes: { location: 'New spot' } };
    const send = async (actor, operation) => plans.apply(actor, tripId, {
      key: crypto.randomUUID(), base: baseOf(await load()), operation,
    });
    const review = async actor => plans.reviewSchedule(actor, tripId, {
      base: baseOf(await load()), dayId, visitId: visit.visitId, changes: edit.changes,
    });
    await assert.rejects(send('finance', edit), /Unexpected record fields/);
    const { operation } = await review('finance');
    await send('finance', { ...operation, confirmed: true });
    assert.equal((await load()).routeData.legs.length, 0);
    const undo = { type: 'undo' };
    assert.equal((await plans.load('route', tripId)).trip.undo, null);
    await assert.rejects(send('route', undo), /Undo is unavailable|access denied/);
    await send('finance', undo);
    assert.equal((await load()).routeData.legs[0].estimateMinor, amount);
    await assert.rejects(send('route', edit), /Unexpected record fields/);
    await assert.rejects(review('route'), /Choose an editable activity/);
    // With no location, renaming also invalidates the saved fare.
    await assert.rejects(send('route', { ...edit, changes: { name: 'New name' } }), /protected details/);
    assert.equal((await load()).routeData.legs[0].estimateMinor, amount);
    const priced = { type: 'add', dayId, visit: { name: 'Extra stop', estimateMinor: amount } };
    await assert.rejects(send('finance', priced), /Unexpected record fields/);
    await send('owner', priced);
    assert.equal((await plans.load('route', tripId)).trip.undo, null);
    await assert.rejects(send('route', undo), /Undo is unavailable|access denied/);
    await send('owner', undo);
    const schedule = await plans.reviewSchedule('route', tripId, {
      base: baseOf(await load()), dayId: trip.days[1].dayId, visitId: visit.visitId, changes: {},
    });
    const moved = await send('route', { ...schedule.operation, confirmed: true });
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

test('the schedule service limits raw editor changes to one name even with confirmation or spending access', async () => {
  const local = outline();
  const { dayId, visits: [visit] } = local.days[0];
  const booked = addVisit(local, dayId, { name: 'Ferry', time: '13:00', durationMinutes: 30, timeZone: 'UTC' });
  const { trip } = await plans.migrate('owner', saveReservation(booked, {
    visitId: booked.days[0].visits[1].visitId, dayId, date: local.days[0].date, time: '13:00', timeZone: 'UTC',
    attendeeIds: [local.participants[0].id], status: 'confirmed', deadline: '',
    amountMinor: 0, depositMinor: 0, penaltyMinor: 0, feeMinor: 0, providerReference: 'Private code', paymentIds: [],
  }));
  const { tripId } = trip;
  const grant = await access.issueInvitation('owner', tripId, { recipientUid: 'editor', role: 'editor',
    permissions: { spending: true, reservations: false, spendingVersion: 2 } });
  await access.redeemInvitation('editor', tripId, grant.code);
  const base = baseOf(trip), { visitId } = visit;
  const send = changes => plans.apply('editor', tripId, { key: 'rename', base,
    operation: { type: 'edit', visitId, changes, confirmed: true } });
  const timing = { time: '13:05', durationMinutes: 60 };
  await assert.rejects(plans.reviewSchedule('editor', tripId, { base, visitId, dayId, changes: timing }),
    /Choose an editable activity/);
  for (const changes of [timing, { time: '13:05' }, { durationMinutes: 60 }, { timeZone: 'UTC' },
    { location: 'Station' }, { city: 'Bay' }, { mode: 'bus' }, { estimateMinor: 50 },
    { fixed: false }, { name: 'Visit', time: '13:05' }]) {
    await assert.rejects(send(changes), /Unexpected record fields/);
  }
  assert.deepEqual((await plans.load('owner', tripId)).trip, trip);
  assert.equal((await db.collection('trips').doc(tripId).collection('requests').get()).size, 0);
  const accepted = await send({ name: 'Harbor walk' });
  assert.equal(accepted.trip.days[0].visits[0].name, 'Harbor walk');
  assert.equal((await send({ name: 'Harbor walk' })).replayed, true);
  assert.equal((await plans.load('owner', tripId)).trip.revision, trip.revision + 1);
});

test('the schedule service protects a booked slot even when the stop moved more than two days away', async () => {
  const local = outline();
  const day = local.days[6], moved = local.days[1];
  const route = addVisit(local, day.dayId, { name: 'Boat', durationMinutes: 45, time: '12:00', timeZone: 'UTC' });
  const bookedId = route.days[6].visits[0].visitId;
  const booked = saveReservation(route, {
    visitId: bookedId, dayId: day.dayId, date: day.date, time: '12:00', timeZone: 'UTC',
    attendeeIds: [local.participants[0].id], status: 'confirmed', deadline: '',
    amountMinor: 0, depositMinor: 0, penaltyMinor: 0, feeMinor: 0, providerReference: 'Private code', paymentIds: [],
  });
  const { trip } = await plans.migrate('owner', moveVisit(booked, bookedId, moved.dayId, { confirmed: true }));
  const grant = await access.issueInvitation('owner', trip.tripId, { recipientUid: 'editor', role: 'editor',
    permissions: { spending: false, reservations: true } });
  await access.redeemInvitation('editor', trip.tripId, grant.code);
  const patch = { base: baseOf(trip), visitId: trip.days[0].visits[0].visitId, dayId: day.dayId,
    changes: { time: '12:30', timeZone: 'UTC', durationMinutes: 10 } };
  const result = await plans.reviewSchedule('editor', trip.tripId, patch);
  assert.ok(result.blockers.some(text => /protected stop/.test(text)));
  assert.equal(result.operation, null);
  assert.doesNotMatch(JSON.stringify(result), /Private code|12:00|Boat/);
  const { base, ...details } = patch;
  await assert.rejects(plans.apply('editor', trip.tripId, {
    key: 'blocked', base, operation: { type: 'reschedule', ...details, review: 'invented', confirmed: true },
  }));
  assert.deepEqual((await plans.load('owner', trip.tripId)).trip, trip);
});

for (const kind of ['moves', 'additions']) {
  test('the schedule service denies raw guest ' + kind + ' before receipts even with confirmation', async () => {
    const local = outline();
    const [first, second] = local.days;
    const { visitId } = first.visits[0];
    Object.assign(first.visits[0], { time: '12:10', timeZone: 'UTC', durationMinutes: 30 });
    const route = addVisit(local, second.dayId, { name: 'Ferry', time: '12:00', durationMinutes: 60, timeZone: 'UTC' });
    const booked = saveReservation(route, {
      visitId: route.days[1].visits[0].visitId, dayId: second.dayId, date: second.date, time: '12:00', timeZone: 'UTC',
      attendeeIds: [local.participants[0].id], status: 'confirmed', deadline: '',
      amountMinor: 0, depositMinor: 0, penaltyMinor: 0, feeMinor: 0, providerReference: 'Hidden reference', paymentIds: [],
    });
    const { trip } = await plans.migrate('owner', booked);
    const { tripId } = trip;
    const base = baseOf(trip);
    const requests = db.doc('trips/' + tripId).collection('requests');
    for (const actor of ['route', 'finance']) {
      const spending = actor === 'finance';
      const permissions = { spending, reservations: spending, ...(spending && { spendingVersion: 2 }) };
      const invite = await access.issueInvitation('owner', tripId, { recipientUid: actor, role: 'editor', permissions });
      await access.redeemInvitation(actor, tripId, invite.code);
      const add = extra => ({ type: 'add', dayId: second.dayId, visit: { name: 'Walk', ...extra }, confirmed: true });
      const move = { type: 'move', visitId, dayId: second.dayId, confirmed: true };
      const submit = input => plans.apply(actor, tripId, input);
      const direct = input => access.withTrip(actor, tripId, 'edit', scope => applySharedRequest(scope, input));
      for (const operation of kind === 'additions' ? [add({ time: '12:10', timeZone: 'UTC', fixed: true, durationMinutes: 60 }),
        add({ fixed: false }), add({ time: '10:00' }), add({ timeZone: 'UTC' }), add({ durationMinutes: 20 }),
        add({ location: 'Hill' }), add({ city: 'Harbor' }), add({ mode: 'bus' }), add({ estimateMinor: 0 })] : [move,
        { ...move, dayId: trip.days[2].dayId, confirmed: false }]) {
        const input = { key: crypto.randomUUID(), base, operation };
        const row = requests.doc(digest([actor, input.key]));
        await assert.rejects(submit(input), /Unexpected record fields|Review a move|access denied/);
        await assert.rejects(direct(input), /Unexpected record fields|Review a move|access denied/);
        assert.equal((await row.get()).exists, false);
      }
      // A matched receipt left by an older service cannot authorize a new request.
      const operation = kind === 'additions' ? add({ fixed: true }) : move;
      const input = { key: crypto.randomUUID(), base, operation };
      await requests.doc(digest([actor, input.key])).set({ hash: digest(input), revision: base.revision });
      await assert.rejects(submit(input), /Unexpected record fields|Review a move/);
      await assert.rejects(direct(input), /Unexpected record fields|Review a move/);
    }
    assert.deepEqual((await plans.load('owner', tripId)).trip, trip);
  });
}

test('the schedule service keeps guest name-only additions and reviewed approvals plus owner moves and scheduled additions', async () => {
  const { trip } = await plans.migrate('owner', outline());
  const { tripId, days: [first, second] } = trip;
  const invitation = await access.issueInvitation('owner', tripId, { recipientUid: 'guest', role: 'editor' });
  await access.redeemInvitation('guest', tripId, invitation.code);
  const apply = (actor, plan, key, operation) => plans.apply(actor, tripId, { key, base: baseOf(plan), operation });
  const simple = { type: 'add', dayId: first.dayId, visit: { name: 'Pier' } };
  const added = await apply('guest', trip, 'simple', simple);
  assert.equal(added.trip.days[0].visits.at(-1).name, 'Pier');
  assert.equal((await apply('guest', trip, 'simple', simple)).replayed, true);
  const { visitId } = added.trip.days[0].visits.at(-1);
  const full = (await plans.load('owner', tripId)).trip;
  const move = { visitId, dayId: second.dayId };
  const proposal = makeProposal(full, [{ type: 'moveVisit', ...move }], 'proposal');
  const preview = await plans.preview('guest', tripId, proposal);
  const approved = await apply('guest', full, 'approved', { type: 'approve', preview });
  assert.equal(approved.trip.days[1].visits.at(-1).visitId, visitId);
  const moved = await apply('owner', approved.trip, 'move', { type: 'move', visitId, dayId: first.dayId });
  assert.equal(moved.trip.days[0].visits.at(-1).visitId, visitId);
  const scheduled = await apply('owner', moved.trip, 'scheduled', { type: 'add', dayId: second.dayId,
    visit: { name: 'Lunch', time: '13:00', timeZone: 'UTC', fixed: true, durationMinutes: 30, estimateMinor: 20 } });
  assert.equal(scheduled.trip.days[1].visits[0].fixed, true);
  assert.equal(scheduled.trip.days[1].visits[0].estimateMinor, 20);
});

test('when the owner adds a locked stop no guest can remove it by undo, even with all permissions', async () => {
  const { trip } = await plans.migrate('owner', outline());
  const { tripId } = trip;
  const editors = ['basic', 'booking', 'spending', 'both'];
  for (const recipientUid of editors) {
    const spending = ['both', 'spending'].includes(recipientUid);
    const permissions = { reservations: ['both', 'booking'].includes(recipientUid), spending,
      ...(spending && { spendingVersion: 2 }) };
    const grant = await access.issueInvitation('owner', tripId, { recipientUid, role: 'editor', permissions });
    await access.redeemInvitation(recipientUid, tripId, grant.code);
  }
  let current = trip;
  for (const priced of [false, true]) {
    const visit = { name: 'Timed entry', time: '10:00', timeZone: 'UTC', fixed: true, durationMinutes: 30,
      ...(priced && { estimateMinor: 550 }) };
    const { trip: added } = await plans.apply('owner', tripId, { key: crypto.randomUUID(), base: baseOf(current),
      operation: { type: 'add', dayId: trip.days[1].dayId, visit } });
    const undo = { key: crypto.randomUUID(), base: baseOf(added), operation: { type: 'undo' } };
    for (const editor of editors) {
      assert.equal((await plans.load(editor, tripId)).trip.undo, null);
      await assert.rejects(plans.apply(editor, tripId, undo), /Undo is unavailable/);
    }
    assert.deepEqual((await plans.load('owner', tripId)).trip, added);
    current = (await plans.apply('owner', tripId, undo)).trip;
    assert.deepEqual(current.days, trip.days);
  }
});

test('competing trip approvals wait for a fresh revision without blocking another trip', async () => {
  const { tripId, request, ledger } = await paymentRace();
  const { trip: other } = await plans.migrate('owner', outline());
  const original = await ledger();
  const grant = await access.issueInvitation('owner', tripId, { recipientUid: 'other', role: 'editor',
    permissions: { spending: true, reservations: true, spendingVersion: 2 } });
  await access.redeemInvitation('other', tripId, grant.code);
  const move = makeProposal(original, [{ type: 'moveVisit', visitId: original.days[0].visits[0].visitId,
    dayId: original.days[1].dayId }], 'visit');
  const preview = await plans.preview('other', tripId, move);
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const calls = [];
  const host = createCloudTrips({ async withTrip(...args) {
    calls.push(args[0]);
    if (args[0] === 'payer') {
      entered.resolve();
      await release.promise;
    }
    return access.withTrip(...args);
  } });
  const payment = host.apply('payer', tripId, request);
  await entered.promise;
  const approval = host.apply('other', tripId, {
    key: 'other-key', operation: { type: 'approve', preview }, base: request.base,
  }).then(() => 'committed', error => error.message);
  try {
    await host.apply('owner', other.tripId, { key: 'third-key', base: baseOf(other),
      operation: { type: 'add', dayId: other.days[0].dayId, visit: { name: 'Market' } } });
  } finally { release.resolve(); }
  const [paid, result] = await Promise.allSettled([payment, approval]);
  assert.deepEqual(calls, ['payer', 'owner', 'other']);
  assert.equal(paid.status, 'fulfilled');
  assert.match(result.value, /Shared trip changed/);
  const stored = await ledger();
  assert.equal(stored.expenses.length, 1);
  assert.equal(stored.revision, 2);
  assert.deepEqual(stored.days, original.days);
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
