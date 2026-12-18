// Test driver only. All data operations use the release selected for this
// process, including its backup reader, owner authorization and transactions.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { capture, unpack } from './archive.mjs';

async function examples(local) {
  const { createTrip, addVisit, addExpense } = await import(local('src/domain/trips.mjs'));
  const { saveReservation, recordRefund } = await import(local('src/domain/reservations.mjs'));
  const { recordSettlement } = await import(local('src/domain/ledger.mjs'));
  const { saveTask } = await import(local('src/domain/checklist.mjs'));
  const { confirmVisit } = await import(local('src/domain/visits.mjs'));
  const first = createTrip({ title: 'Pier', startDate: '2037-05-06', endDate: '2037-05-07',
    participants: ['Sam', 'Kay'], currency: 'EUR' });
  const [{ dayId, date }] = first.days;
  const [payer, traveler] = first.participants;
  let trip = addVisit(first, dayId, { name: 'Gallery', time: '11:00', timeZone: 'UTC', note: 'Owner note' });
  const { visitId } = trip.days[0].visits[0];
  trip = addExpense(trip, dayId, {
    description: 'Admission', amountMinor: 10000, payerId: payer.id, reimburse: true,
    plannedItemId: visitId, isDeposit: true,
    allocations: [{ budgetOwnerId: payer.id, amountMinor: 2500 }, { budgetOwnerId: traveler.id, amountMinor: 7500 }],
  });
  const [{ expenseId }] = trip.expenses;
  trip = saveReservation(trip, {
    dayId, date, visitId, status: 'confirmed', time: '11:00', timeZone: 'UTC', deadline: '',
    amountMinor: 15000, depositMinor: 10000, penaltyMinor: 0, feeMinor: 0,
    providerReference: 'Excluded fixture text', cancellationPlanned: true,
    paymentIds: [expenseId], attendeeIds: [payer.id, traveler.id],
  });
  trip = recordRefund(trip, trip.reservations[0].reservationId, { expenseId, date, amountMinor: 4000 });
  trip = recordSettlement(trip, { settlementId: randomUUID(), fromId: traveler.id,
    toId: payer.id, amountMinor: 1500, currency: 'EUR' });
  trip = saveTask(trip, { title: 'Pack', daysBefore: 2, time: '10:00', zone: 'UTC' });
  const second = createTrip({ title: 'Hills', startDate: '2037-06-06', endDate: '2037-06-06', currency: 'JPY' });
  const walk = addVisit(second, second.days[0].dayId, { name: 'Hike' });
  const done = confirmVisit(walk, walk.days[0].visits[0].visitId, { actualDate: walk.startDate, note: 'Summit' });
  return [trip, addExpense(done, done.days[0].dayId, { description: 'Bus', amountMinor: 350 })];
}

async function verifyLibrary({ local, access, request, stage, state }, call, copies) {
  const { ledgerSummary, groupBalances } = await import(local('src/domain/ledger.mjs'));
  const { recovery, tripId: pilot } = state;
  const { records } = recovery.ticket;
  const { trips } = await call({ action: 'list' });
  assert.deepEqual(trips.map(row => row.tripId).sort(), [pilot, ...records.map(row => row.tripId)].sort());
  for (const [index, { tripId, revision }] of records.entries()) {
    const { trip } = await call({ action: 'load', tripId });
    assert.deepEqual(trip, { ...copies[index], revision: revision + 1 });
    const owner = await request('owner', undefined, 200, tripId);
    assert.equal(owner.role, 'owner');
    assert.equal(owner.trip.tripId, tripId);
    assert.equal(owner.trip.expenses.length, 1);
    assert.equal(owner.trip.expenses[0].expenseId, trip.expenses[0].expenseId);
    assert.equal(ledgerSummary(trip).spentMinor, index === 0 ? 6000 : 350);
    if (index === 0) {
      assert.equal(owner.trip.spending.paidMinor, 10000);
      assert.equal(groupBalances(trip).plan[0].amountMinor, 3000);
      assert.equal(trip.reservations[0].providerReference, '');
      assert.equal(Object.hasOwn(trip.reservations[0], 'cancellationPlanned'), false);
      assert.equal(trip.checklist[0].title, 'Pack');
      assert.equal(trip.days[0].visits[0].note, 'Owner note');
    } else {
      assert.equal(trip.currency, 'JPY');
      assert.equal(trip.visitFacts[0].note, 'Summit');
    }

    // Neither an old owner tab nor a duplicate insert can replace the new base.
    await assert.rejects(call({ action: 'save', trip: { ...trip, title: 'Stale', revision },
      expectedRevision: revision }), /changed/);
    await assert.rejects(call({ action: 'save', trip: copies[index], expectedRevision: null }), /already exists/);
    assert.deepEqual((await call({ action: 'load', tripId })).trip, trip);

    const previous = recovery.guests[index];
    await request('editor', { action: 'load', scope: previous.scope }, 403, tripId);
    await request('outsider', undefined, 403, tripId);
    await assert.rejects(access.redeemInvitation('outsider', tripId, previous.code), /denied/);
    if (index === 1) await request('editor', undefined, 403, tripId);
    if (index === 0) {
      const viewer = await request('editor', { action: 'load', scope: recovery.scopeAfter }, 200, tripId);
      assert.equal(viewer.scope, recovery.scopeAfter);
      assert.notEqual(viewer.scope, previous.scope);
      assert.equal(viewer.role, 'viewer');
      assert.equal(viewer.trip.expenses, undefined);
      assert.equal(viewer.trip.reservations, undefined);
      assert.equal(viewer.trip.settlements, undefined);
      assert.equal(viewer.trip.days[0].visits[0].note, undefined);
      await request('editor', { action: 'load', scope: previous.scope }, 403, tripId);
      const { baseOf } = await import(local('cloud/plans.mjs'));
      await request('editor', { action: 'apply', scope: viewer.scope, input: {
        key: 'forbidden', base: baseOf(trip),
        operation: { type: 'add', dayId: trip.days[0].dayId, visit: { name: 'Not permitted' } },
      } }, 403, tripId);
      assert.deepEqual((await call({ action: 'load', tripId })).trip, trip);
    }
  }
  recovery.checked = stage;
}

export async function rehearseOwner(context) {
  const { stage, state, db, local, access, request } = context;
  const { createLibrary } = await import(local('cloud/library.mjs'));
  const { fromBackup } = await import(local('src/domain/trips.mjs'));
  const pilotTripId = state.tripId;
  const owner = { uid: 'owner', token: 'owner' };
  const open = adapter => createLibrary({ db, access: adapter, ownerUid: owner.uid, pilotTripId });
  const library = open(access);
  const call = input => library(owner, input);
  const insert = trip => ({ action: 'save', trip, expectedRevision: null });
  const inventory = async () => (await call({ action: 'list' })).trips.filter(row => row.tripId !== pilotTripId);
  if (stage === 'seed') {
    const ids = [], guests = [];
    for (const draft of await examples(local)) {
      const { trip: { tripId } } = await call(insert(draft));
      const grant = await access.issueInvitation('owner', tripId, { recipientUid: 'editor', role: 'editor',
        permissions: { spending: true, spendingVersion: 2, reservations: true } });
      await access.redeemInvitation('editor', tripId, grant.code);
      const { code } = await access.issueInvitation('owner', tripId, { recipientUid: 'outsider', role: 'viewer' });
      const { scope, role, trip } = await request('editor', undefined, 200, tripId);
      assert.equal(role, 'editor');
      assert.equal(trip.expenses.length, 1);
      ids.push(tripId);
      guests.push({ scope, code });
    }
    state.recovery = { ids, guests, committed: 0 };
    return;
  }

  const { recovery } = state;
  const { ids } = recovery;
  if (stage === 'upgrade') {
    const active = await inventory();
    assert.deepEqual(active.map(row => row.tripId).sort(), [...ids].sort());
    const records = [];
    for (const tripId of ids) {
      const { trip } = await call({ action: 'load', tripId });
      assert.equal(trip.revision, active.find(entry => entry.tripId === tripId).revision);
      await assert.rejects(library({ uid: 'owner', token: 'editor' }, { action: 'load', tripId }), /denied/);
      records.push(trip);
    }
    const { bytes, ticket } = capture(records);
    assert.ok(!bytes.includes('Excluded fixture text'));
    // Compare to the source independently of the backup serializer. Any
    // unannounced loss of another field must fail this rehearsal.
    const expected = structuredClone(records);
    for (const trip of expected) {
      trip.revision = 0;
      for (const item of trip.reservations ?? []) {
        item.providerReference = '';
        delete item.cancellationPlanned;
      }
    }
    assert.deepEqual(unpack(bytes, ticket), expected);
    Object.assign(recovery, { bytes, ticket });
    return;
  }

  const { bytes, ticket } = recovery;
  const copies = unpack(bytes, ticket);
  // Also exercise the release-local reader, especially during rollback.
  assert.deepEqual(JSON.parse(bytes).trips.map(fromBackup), copies);
  if (stage === 'interrupt') {
    assert.throws(() => unpack(bytes.slice(0, -1), ticket), /archive/);
    const future = JSON.parse(bytes);
    future.trips[1].schemaVersion++;
    const incompatible = JSON.stringify(future);
    assert.throws(() => unpack(incompatible, { ...ticket,
      sha256: createHash('sha256').update(incompatible).digest('hex') }), /Unsupported/);
    // A scope binds the member, trip and membership revision. Prove that
    // the previous host's value is accepted before invalidating it. Keep the
    // same cookie and session object throughout deletion and re-enrollment.
    const guest = (scope, status) => request('editor', { action: 'load', scope }, status, ids[0]);
    const editor = await guest(recovery.guests[0].scope, 200);
    assert.equal(editor.role, 'editor');
    assert.equal(editor.scope, recovery.guests[0].scope);
    recovery.scopeBefore = editor.scope;
    await guest(randomUUID(), 403);
    for (const { tripId, revision } of ticket.records) {
      await call({ action: 'delete', tripId, expectedRevision: revision });
      const { entries } = await call({ action: 'trash' });
      assert.equal(entries.length, 1);
      // Only this synthetic rehearsal ever purges its disposable source.
      await call({ action: 'purgeTrash', trashId: entries[0].trashId, confirmed: true });
      await request('editor', undefined, 403, tripId);
    }
    assert.deepEqual(await inventory(), []);
    await call(insert(copies[0])); // Drop the first commit's acknowledgement.
    const interrupted = new Error('Interrupted before commit.');
    const stop = open({
      withTrip: (token, id, permission, work) => access.withTrip(token, id, permission, async scope => {
        await work(scope);
        throw interrupted;
      }),
    });
    await assert.rejects(stop(owner, insert(copies[1])), error => error === interrupted);
    const remaining = await inventory();
    assert.deepEqual(remaining.map(row => row.tripId), [ids[0]]);
    recovery.committed = remaining.length;
    // Both the original scope and a fresh read must fail before a new grant.
    await guest(editor.scope, 403);
    await guest(undefined, 403);
    const { trip } = await call({ action: 'load', tripId: ids[0] });
    assert.deepEqual(trip, { ...copies[0], revision: ticket.records[0].revision + 1 });
    const grant = await access.issueInvitation('owner', ids[0], { recipientUid: 'editor', role: 'viewer' });
    await access.redeemInvitation('editor', ids[0], grant.code);
    const viewer = await guest(undefined, 200);
    assert.equal(viewer.role, 'viewer');
    assert.notEqual(viewer.scope, editor.scope);
    await guest(editor.scope, 403);
    await guest(viewer.scope, 200);
    recovery.scopeAfter = viewer.scope;
    return;
  }
  if (stage === 'restore') {
    // Reconcile the lost response from durable storage in a fresh process.
    assert.deepEqual((await inventory()).map(row => row.tripId), [ids[0]]);
    const { trip } = await call({ action: 'load', tripId: ids[0] });
    assert.deepEqual(trip, { ...copies[0], revision: ticket.records[0].revision + 1 });
    await request('owner', undefined, 403, ids[1]);
    await assert.rejects(library({ uid: 'owner', token: 'editor' }, insert(copies[1])), /denied/);
    await call(insert(copies[1]));
    recovery.committed = (await inventory()).length;
  }
  await verifyLibrary(context, call, copies);
}
