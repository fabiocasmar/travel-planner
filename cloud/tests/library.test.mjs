import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { setForecastSettings } from '../../src/domain/forecast.mjs';
import { makeProposal } from '../../src/domain/proposals.mjs';
import { approveCharge, previewCharge } from '../../src/domain/reconciliation.mjs';
import { recordRefund, saveReservation } from '../../src/domain/reservations.mjs';
import { editVisit, undoRoute } from '../../src/domain/visits.mjs';
import { addExpense, addVisit, createTrip, fromBackup, toBackup, updateTrip } from '../../src/domain/trips.mjs';
import { createEmulatorAccess } from '../access.mjs';
import { createLibrary } from '../library.mjs';
import { baseOf, createCloudTrips } from '../plans.mjs';

const projectId = process.env.GCLOUD_PROJECT;
assert.equal(projectId, 'demo-planner-test');
assert.match(process.env.FIRESTORE_EMULATOR_HOST, /^127\.0\.0\.1:\d+$/);
const app = initializeApp({ projectId }, 'library-test');
const db = getFirestore(app);
after(() => deleteApp(app));
const access = createEmulatorAccess({ app, verifyIdToken: async uid =>
  ({ uid, email_verified: true, firebase: { sign_in_provider: 'google.com' } }) });
const shared = createCloudTrips(access);

async function fixture() {
  const ownerUid = crypto.randomUUID();
  const { trip: pilot } = await shared.migrate(ownerUid, createTrip({ title: 'Pilot' }));
  const library = createLibrary({ db, access, ownerUid, pilotTripId: pilot.tripId });
  const call = (input, uid = ownerUid, token = uid) => library({ uid, token }, input);
  const save = async trip => (await call({ action: 'save', trip, expectedRevision: trip.revision || null })).trip;
  const load = async tripId => (await call({ action: 'load', tripId })).trip;
  return { ownerUid, pilot, call, save, load };
}

test('owner can reopen full trips, ideas and the existing pilot from compact summaries', async () => {
  const { call, save, load, pilot } = await fixture();
  const outline = createTrip({ title: 'Coast', destinations: ['Harbor', 'Bay'], startDate: '2031-08-01', endDate: '2031-08-02', currency: 'EUR',
    planning: { stage: 'Planning', timeWindow: 'Summer', archived: false, notes: 'Private draft' } });
  const draft = addVisit(outline, outline.days[0].dayId, { name: 'Pier', note: 'Personal reminder' });
  const trip = await save(draft);
  assert.deepEqual(await load(trip.tripId), { ...draft, revision: 1 });
  const idea = await save(createTrip({ title: 'Hills' }));
  const { trips, pilotTripId } = await call({ action: 'list' });
  assert.equal(pilotTripId, pilot.tripId);
  assert.equal(trips.length, 3);
  assert.deepEqual(await load(pilotTripId), pilot);
  assert.deepEqual(trips.find(t => t.tripId === idea.tripId).days, []);
  const summary = trips.find(t => t.tripId === trip.tripId);
  assert.deepEqual(summary.destinations, ['Harbor', 'Bay']);
  assert.deepEqual(summary.planning, { stage: 'Planning', timeWindow: 'Summer', archived: false });
  assert.deepEqual(summary.days, trip.days.map(({ dayId, date, offset }) => ({ dayId, date, offset })));
  assert.doesNotMatch(JSON.stringify(trips), /Private draft|Personal reminder|Pier|routeUndo/);
  const latest = await save(updateTrip(trip, { title: 'Coast and hills', destinations: ['Bay', 'Hills'], endDate: '2031-08-03' }));
  const changed = (await call({ action: 'list' })).trips.find(t => t.tripId === trip.tripId);
  assert.deepEqual(changed.destinations, ['Bay', 'Hills']);
  assert.equal(changed.title, latest.title);
  assert.equal(changed.days.length, 3);
  await assert.rejects(save(draft), /already exists/);
  await assert.rejects(call({ action: 'delete', tripId: pilotTripId, expectedRevision: pilot.revision }));
  assert.deepEqual(await load(latest.tripId), latest);
});

test('guests and mismatched credentials cannot use owner operations or replace records', async () => {
  const { call, save, ownerUid } = await fixture();
  const trip = await save(createTrip({ title: 'Private' }));
  const { tripId, revision: expectedRevision } = trip;
  const { code } = await access.issueInvitation(ownerUid, tripId, { recipientUid: 'guest', role: 'editor' });
  await access.redeemInvitation('guest', tripId, code);
  for (const request of [
    { action: 'list' }, { action: 'load', tripId }, { action: 'delete', tripId, expectedRevision },
    { action: 'save', trip, expectedRevision }, { action: 'save', trip: createTrip({ title: 'New' }), expectedRevision: null },
  ]) {
    await assert.rejects(call(request, 'guest'), /access denied/);
    await assert.rejects(call(request, ownerUid, 'guest'), /access denied/);
  }
  await assert.rejects(call({ action: 'list', ownerUid }));
  await assert.rejects(call({ action: 'save', trip, expectedRevision: null }));
  await assert.rejects(call({ action: 'save', trip: { ...trip, title: '' }, expectedRevision }));
  await assert.rejects(save({ ...trip, role: 'owner' }));
  const foreign = await fixture();
  await assert.rejects(call({ action: 'load', tripId: foreign.pilot.tripId }), /access denied/);
  await assert.rejects(save(foreign.pilot), /access denied/);
});

test('an edit in the shared view advances the same revision and rejects stale owner writes', async () => {
  const { call, ownerUid, save, load } = await fixture();
  const trip = await save(createTrip({ title: 'Tour', relativeDays: 1 }));
  const { tripId, revision: expectedRevision } = trip;
  const { code } = await access.issueInvitation(ownerUid, tripId, { recipientUid: 'editor', role: 'editor' });
  await access.redeemInvitation('editor', tripId, code);
  const { trip: updated } = await shared.apply('editor', tripId, { key: 'stop', base: baseOf(trip),
    operation: { type: 'add', dayId: trip.days[0].dayId, visit: { name: 'Ferry' } } });
  assert.equal((await call({ action: 'list' })).trips.find(t => t.tripId === tripId).revision, updated.revision);
  await assert.rejects(save(updateTrip(trip, { title: 'Old' })), /changed/);
  await assert.rejects(call({ action: 'delete', tripId, expectedRevision }), /changed/);
  assert.deepEqual(await load(tripId), updated);
});

test('deletion revokes guests, clears all related records and keeps restored trips safe from old tabs', async () => {
  const { call, ownerUid, save, load } = await fixture();
  const trip = await save(createTrip({ title: 'Temporary' }));
  const { tripId } = trip;
  const ref = db.doc('trips/' + tripId);
  const registry = db.doc('tripAccess/' + tripId);
  const link = db.doc('plannerGuests/guest/trips/' + tripId);
  const settings = ['trip-', 'weather-', 'operators-'].map(prefix =>
    db.doc('plannerPrivate/' + ownerUid + '/entries/' + prefix + tripId));
  const { code } = await access.issueInvitation(ownerUid, tripId, { recipientUid: 'guest', role: 'viewer' });
  await access.redeemInvitation('guest', tripId, code);
  await registry.collection('googleGuests').doc('guest').set({ role: 'viewer' });
  await link.set({ tripId });
  for (const setting of settings) await setting.set({ active: true });
  for (const name of ['assistantGrants', 'ownerOptions', 'privateFiles', 'requests']) {
    await ref.collection(name).doc('data').set({ active: true });
  }
  await call({ action: 'delete', tripId, expectedRevision: trip.revision });
  for (const item of [ref, registry, link, ...settings]) {
    assert.equal((await item.get()).exists, false);
    assert.deepEqual(await item.listCollections(), []);
  }
  await assert.rejects(load(tripId), /access denied/);
  const restored = await save(fromBackup(toBackup(trip)));
  assert.ok(restored.revision > trip.revision);
  await assert.rejects(save(trip), /changed/);
  await assert.rejects(shared.load('guest', tripId), /access denied/);
});

test('creating a trip cannot adopt orphaned records', async () => {
  const { save } = await fixture();
  for (const path of ['tripAccess/ID/googleGuests/guest', 'trips/ID/parts/core', 'trips/ID/ownerOptions/scenarios']) {
    const trip = createTrip({ title: 'Orphan' });
    const ref = db.doc(path.replace('ID', trip.tripId));
    await ref.set({ role: 'viewer' });
    await assert.rejects(save(trip));
    assert.equal((await db.doc('trips/' + trip.tripId).get()).exists, false);
    assert.equal((await ref.get()).exists, true);
  }
});

test('nested reservations, refunds and split payments survive cloud saves and fresh undo versions', async () => {
  const { save, load } = await fixture();
  let draft = createTrip({ title: 'Tour', startDate: '2031-07-01', endDate: '2031-07-02',
    currency: 'EUR', participants: ['First', 'Second'] });
  const { dayId, date } = draft.days[0];
  draft = addVisit(draft, dayId, { name: 'Boat', time: '11:00', timeZone: 'UTC', note: 'Owner note' });
  const visitId = draft.days[0].visits[0].visitId;
  draft = addExpense(draft, dayId, { expenseId: 'tickets', description: 'Tickets', amountMinor: 2000,
    allocations: draft.participants.map(({ id }) => ({ budgetOwnerId: id, amountMinor: 1000 })) });
  const review = previewCharge(draft, { expenseId: 'tickets', payment: null,
    entry: { kind: 'final', currency: 'EUR', rate: '1', rateDate: '', date, entryId: 'receipt',
      subtotalMinor: 2100, tipMinor: 100 } });
  draft = approveCharge(draft, review, { confirmed: true });
  draft = saveReservation(draft, { visitId, dayId, date, time: '11:00', timeZone: 'UTC',
    attendeeIds: draft.participants.map(p => p.id), status: 'confirmed', cancellationPlanned: true, deadline: '',
    amountMinor: 2200, depositMinor: 0, penaltyMinor: 0, feeMinor: 0,
    providerReference: 'Private code', paymentIds: ['tickets'] });
  draft = recordRefund(draft, draft.reservations[0].reservationId, { expenseId: 'tickets', date, amountMinor: 100 });
  const saved = await save(draft);
  assert.deepEqual(await load(saved.tripId), { ...draft, revision: 1 });
  const renamed = await save(editVisit(saved, visitId, { name: 'Earlier crossing' }));
  const restored = await save(undoRoute(await load(saved.tripId)));
  assert.equal(new Set([saved, renamed, restored].map(t => t.currentVersionId)).size, 3);
  assert.deepEqual(restored.days, saved.days);
  for (const key of ['expenses', 'reservations', 'reconciliation']) assert.deepEqual(restored[key], draft[key]);
});

test('shared editors cannot undo a private change or see an owner forecast in a move preview', async () => {
  const { ownerUid, save, load } = await fixture();
  let draft = createTrip({ title: 'Gallery', startDate: '2031-07-01', endDate: '2031-07-02',
    currency: 'EUR', budgetMinor: 3879213 });
  const [first, second] = draft.days;
  draft = addVisit(draft, first.dayId, { name: 'Viewpoint', note: 'Owner note', estimateMinor: 1000 });
  const trip = await save(setForecastSettings(draft, { cutoffDate: '2031-07-11', cashAvailableMinor: 45 }));
  const { tripId } = trip;
  const { code } = await access.issueInvitation(ownerUid, tripId, { recipientUid: 'editor', role: 'editor' });
  await access.redeemInvitation('editor', tripId, code);
  const apply = (base, operation, key = crypto.randomUUID()) =>
    shared.apply('editor', tripId, { key, base: baseOf(base), operation });
  assert.equal((await shared.load('editor', tripId)).trip.routeUndo, undefined);
  await assert.rejects(apply(trip, { type: 'undo' }), /undo|access denied/i);
  const visitId = trip.days[0].visits[0].visitId;
  const proposal = makeProposal(trip, [{ type: 'moveVisit', visitId, dayId: second.dayId }], 'move');
  const preview = await shared.preview('editor', tripId, proposal);
  assert.doesNotMatch(JSON.stringify(preview), /Owner note|3879213|2031-07-11|cashNeededMinor|budgetMinor/);
  const forged = structuredClone(preview);
  forged.forecast.knownDeltaMinor++;
  await assert.rejects(apply(trip, { type: 'approve', preview: forged }));
  const { trip: moved } = await apply(trip, { type: 'approve', preview });
  assert.equal(moved.days[1].visits[0].visitId, visitId);
  await apply(moved, { type: 'undo' });
  const restored = await load(tripId);
  assert.deepEqual(restored.days, trip.days);
  assert.deepEqual(restored.forecastSettings, trip.forecastSettings);
});

test('only the owner gets preparation counts and old summaries are upgraded without sharing task details', async () => {
  const { save, call } = await fixture();
  const { saveTask } = await import('../../src/domain/checklist.mjs');
  const start = createTrip({ title: 'City', startDate: '2031-11-02', endDate: '2031-11-03' });
  const trip = await save(saveTask(start, { title: 'Private packing list', daysBefore: 1, time: '09:00', zone: 'UTC' }));
  const ref = db.doc('tripAccess/' + trip.tripId);
  const { summary } = (await ref.get()).data();
  assert.equal(summary.openTasks, 1);
  delete summary.openTasks;
  await ref.update({ summary });
  await assert.rejects(call({ action: 'list' }, 'outsider'), /denied/);
  const fresh = await call({ action: 'list' });
  assert.equal(fresh.trips.find(row => row.tripId === trip.tripId).openTasks, 1);
  assert.equal((await ref.get()).get('summary.openTasks'), 1);
  assert.doesNotMatch(JSON.stringify(fresh), /Private packing list|checklist/);
  await save(saveTask(trip, { ...trip.checklist[0], status: 'done' }));
  const manifest = { stamp: fresh.stamp, revisions: fresh.trips.map(row => [row.tripId, row.revision]) };
  const delta = await call({ action: 'list', manifest });
  assert.equal(delta.replace, false);
  assert.equal(delta.trips.length, 1);
  assert.equal(delta.trips.find(row => row.tripId === trip.tripId).openTasks, 0);
});
