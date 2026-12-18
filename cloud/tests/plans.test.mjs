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
