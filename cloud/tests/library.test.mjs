import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getFirestore, Transaction } from 'firebase-admin/firestore';
import { setForecastSettings } from '../../src/domain/forecast.mjs';
import { configureRoute } from '../../src/domain/routes.mjs';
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

test('owner duplication ignores attached data and rejects stale, unauthorized and repeated copies', async () => {
  const { ownerUid, save, load, call } = await fixture();
  const source = createTrip({ title: 'Shared', startDate: '2031-04-01', endDate: '2031-04-02', currency: 'EUR' });
  const trip = await save(addExpense(addVisit(source, source.days[0].dayId, { name: 'Port', note: 'Private journal' }),
    source.days[0].dayId, { description: 'Original purchase', amountMinor: 700 }));
  const { tripId, revision: expectedRevision } = trip;
  const { code } = await access.issueInvitation(ownerUid, tripId, { recipientUid: 'editor', role: 'editor' });
  await access.redeemInvitation('editor', tripId, code);
  for (const folder of ['privateFiles', 'assistantGrants', 'ownerOptions', 'requests']) {
    await db.doc('trips/' + tripId + '/' + folder + '/old').set({ private: true });
  }
  await db.doc('plannerPrivate/' + ownerUid + '/entries/trip-' + tripId).set({ key: 'private' });
  const input = { action: 'duplicate', tripId, expectedRevision,
    options: { title: 'New plan', startDate: '2032-02-29', estimates: true, locations: true, tasks: true } };
  await assert.rejects(call(input, 'editor'), /denied/);
  await assert.rejects(call(input, ownerUid, 'editor'), /denied/);
  await assert.rejects(call({ ...input, expectedRevision: 0 }), /changed/);
  await assert.rejects(call({ ...input, trip }), /fields/);
  await assert.rejects(call({ ...input, options: { ...input.options, grants: [] } }), /fields/);
  const attempts = await Promise.allSettled([call(input), call(input)]);
  assert.deepEqual(attempts.map(a => a.status).sort(), ['fulfilled', 'rejected']);
  const { trip: copy } = attempts.find(a => a.status === 'fulfilled').value;
  assert.equal(copy.startDate, '2032-02-29');
  assert.equal(copy.endDate, '2032-03-01');
  assert.deepEqual(copy.expenses, []);
  assert.doesNotMatch(JSON.stringify(copy), /Private journal|Original purchase/);
  assert.deepEqual(await load(tripId), trip);
  assert.deepEqual(await load(copy.tripId), copy);
  await assert.rejects(call(input), /already exists/);
  await assert.rejects(shared.load('editor', copy.tripId), /denied/);
  const registry = db.doc('tripAccess/' + copy.tripId);
  assert.equal((await registry.get()).get('ownerUid'), ownerUid);
  assert.deepEqual((await registry.collection('members').get()).docs.map(d => d.id), [ownerUid]);
  for (const folder of ['invitations', 'googleGuests']) assert.ok((await registry.collection(folder).get()).empty);
  for (const folder of ['privateFiles', 'assistantGrants', 'ownerOptions', 'requests']) {
    assert.ok((await db.collection('trips/' + copy.tripId + '/' + folder).get()).empty);
  }
  assert.equal((await db.collection('trips/' + copy.tripId + '/versions').get()).size, 1);
  assert.equal((await db.doc('plannerPrivate/' + ownerUid + '/entries/trip-' + copy.tripId).get()).exists, false);
  await save(updateTrip(copy, { title: 'Changed copy' }));
  assert.deepEqual(await load(tripId), trip);
  await save(updateTrip(trip, { title: 'Changed source' }));
  await assert.rejects(call({ ...input, options: { ...input.options, title: 'Stale' } }), /changed/);
  assert.equal((await call({ action: 'list' })).trips.length, 3);
});

test('an interrupted Firestore insert leaves no partial permissions or plan and can retry safely', async t => {
  const { save, load, call } = await fixture();
  const source = await save(createTrip({ title: 'Interrupted', relativeDays: 1 }));
  const input = { action: 'duplicate', tripId: source.tripId, expectedRevision: source.revision,
    options: { title: 'Retry', startDate: '', estimates: false, locations: false, tasks: false } };
  const create = Transaction.prototype.create;
  let failedId;
  t.mock.method(Transaction.prototype, 'create', function (ref, data) {
    const result = create.call(this, ref, data);
    if (ref.parent.id === 'members') {
      failedId = ref.parent.parent.id;
      throw new Error('Simulated interruption.');
    }
    return result;
  });
  await assert.rejects(call(input), /Simulated interruption/);
  t.mock.restoreAll();
  assert.ok(failedId);
  assert.equal((await db.doc('tripAccess/' + failedId).get()).exists, false);
  assert.equal((await db.doc('trips/' + failedId).get()).exists, false);
  for (const name of ['parts', 'versions']) assert.ok((await db.collection('trips/' + failedId + '/' + name).get()).empty);
  assert.ok((await db.collection('tripAccess/' + failedId + '/members').get()).empty);
  assert.deepEqual(await load(source.tripId), source);
  assert.equal((await call(input)).trip.tripId, failedId);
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
  const current = await load(tripId);
  assert.equal(current.revision, updated.revision);
  assert.equal(current.days[0].visits[0].name, 'Ferry');
  assert.deepEqual((await shared.load('editor', tripId)).trip, updated);
  assert.equal(updated.participants, undefined);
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
  assert.equal(preview.forecast, undefined);
  forged.forecast = { knownDeltaMinor: 1 };
  await assert.rejects(apply(trip, { type: 'approve', preview: forged }));
  const { trip: moved } = await apply(trip, { type: 'approve', preview });
  assert.equal(moved.days[1].visits[0].visitId, visitId);
  await apply(moved, { type: 'undo' });
  const restored = await load(tripId);
  assert.deepEqual(restored.days, trip.days);
  assert.deepEqual(restored.forecastSettings, trip.forecastSettings);
});

test('a route-only editor cannot export a trip, write a payment, request costs or invoke arbitrary proposals', async () => {
  const { ownerUid, save, load } = await fixture();
  const draft = createTrip({ title: 'Two days', startDate: '2032-02-28', endDate: '2032-02-29', currency: 'EUR' });
  const day = draft.days[0].dayId;
  const source = await save(addExpense(addVisit(draft, day, { name: 'Hill', note: 'Personal diary' }), day,
    { amountMinor: 5400, description: 'Private lunch' }));
  const { tripId } = source;
  const { code } = await access.issueInvitation(ownerUid, tripId, { recipientUid: 'limited', role: 'editor' });
  await access.redeemInvitation('limited', tripId, code);
  const current = await shared.load('limited', tripId);
  assert.doesNotMatch(JSON.stringify(current), /Personal diary|Private lunch|currency|expenses|budgetMinor/);
  assert.throws(() => toBackup(current.trip));
  const command = operation => shared.apply('limited', tripId, { key: crypto.randomUUID(), base: baseOf(source), operation });
  await assert.rejects(command({ type: 'expense', dayId: day,
    expense: { expenseId: 'attempt', description: 'Forbidden', amountMinor: 100 } }), /denied/);
  await assert.rejects(command({ type: 'add', dayId: day, visit: { name: 'Trail', estimateMinor: 40 } }), /denied/);
  await assert.rejects(command({ type: 'edit', visitId: source.days[0].visits[0].visitId, changes: { estimateMinor: 30 } }), /denied/);
  const op = { type: 'moveVisit', visitId: source.days[0].visits[0].visitId, dayId: source.days[1].dayId };
  const proposal = makeProposal(source, [op], 'walk');
  const preview = await shared.preview('limited', tripId, proposal);
  assert.doesNotMatch(JSON.stringify(preview), /forecast|knownDeltaMinor|budgetMinor/);
  await assert.rejects(shared.preview('limited', tripId, { ...proposal, operations: [op, op] }), /denied/);
  await assert.rejects(command({ type: 'approve', preview: { ...preview, forecast: { knownDeltaMinor: 0 } } }));
  const moved = await command({ type: 'approve', preview });
  assert.doesNotMatch(JSON.stringify(moved), /Personal diary|Private lunch|currency|expenses|budgetMinor/);
  assert.equal((await load(tripId)).expenses.length, 1);
});

test('activity history follows successful revisions, bounded retention, old registries, deletion and private restoration', async () => {
  const { call, save, pilot, ownerUid } = await fixture();
  let trip = await save(createTrip({ title: 'Private title', relativeDays: 1 }));
  const { tripId } = trip;
  const registry = db.doc('tripAccess/' + tripId);
  const history = (before = null, id = tripId) => call({ action: 'history', tripId: id, input: { topic: 'all', before } });
  assert.deepEqual((await history()).entries[0].changes, [{ item: 'trip', operation: 'created' }]);
  await assert.rejects(call({ action: 'history', tripId, input: { topic: 'all', before: null } }, 'guest'));
  assert.equal((await shared.migrate(ownerUid, { ...pilot, revision: 0 })).replayed, true);
  assert.equal((await history(null, pilot.tripId)).entries.length, 1);
  // A previous host ignores the field. Old records have no invented entries.
  await registry.set({ ownerUid, summary: (await registry.get()).get('summary') });
  assert.deepEqual((await history()).entries, []);
  const first = trip;
  for (let i = 0; i < 10; i++) trip = await save({ ...trip, title: 'Updated title ' + i });
  const initial = await history();
  assert.equal(initial.entries.length, 8);
  await assert.rejects(history(initial.next, pilot.tripId));
  assert.deepEqual((await history(initial.next)).entries.map(row => row.revision), [3, 2]);
  await assert.rejects(save(first));
  await assert.rejects(save({ ...trip, title: '' }));
  assert.deepEqual(await history(), initial);
  for (let i = 0; i < 50; i++) trip = await save({ ...trip, title: 'Another title ' + i });
  await assert.rejects(history(initial.next), /changed/);
  const value = (await registry.get()).get('activity');
  assert.equal(JSON.parse(value).length, 50);
  assert.ok(Buffer.byteLength(value) < 32768);
  assert.doesNotMatch(value, /Updated title|Another title|Private title|@/);
  assert.ok(!value.includes(ownerUid) && !value.includes(tripId));
  await call({ action: 'delete', tripId, expectedRevision: trip.revision });
  await assert.rejects(history());
  assert.equal((await registry.get()).exists, false);
  const { entries: [{ trashId }] } = await call({ action: 'trash' });
  await call({ action: 'restoreTrash', trashId });
  assert.deepEqual((await history()).entries.map(row => row.changes),
    [[{ item: 'trip', operation: 'restored' }]]);
  await assert.rejects(history(initial.next));
});

test('activity history repairs bad JSON on planner save and preserves valid records across an unknown event on guest apply', async () => {
  const { save, call, ownerUid } = await fixture();
  const draft = createTrip({ title: 'Initial plan', relativeDays: 1 });
  const initial = await save(addVisit(draft, draft.days[0].dayId, { name: 'Square' }));
  const { tripId } = initial;
  const ref = db.doc('tripAccess/' + tripId);
  const { code } = await access.issueInvitation(ownerUid, tripId, { recipientUid: 'guest', role: 'editor' });
  await access.redeemInvitation('guest', tripId, code);
  const input = { topic: 'all', before: null };
  const history = () => call({ action: 'history', tripId, input });
  const visible = () => shared.history('guest', tripId, input);
  await ref.update({ activity: '{malformed' });
  await assert.rejects(visible());
  const updated = await save({ ...initial, title: 'Reviewed plan' });
  assert.deepEqual((await history()).entries.map(row => row.revision), [2]);
  const stored = JSON.parse((await ref.get()).get('activity'));
  const [prior] = stored;
  const unknown = { item: 'future', operation: 'edited', number: 1 };
  const action = { item: 'visit', operation: 'futureAction' };
  prior.changes.push(unknown);
  const tainted = [
    { ...prior, key: crypto.randomUUID(), changes: [action] }, null,
    { ...prior, key: crypto.randomUUID(), note: 'Hidden text' }, prior,
  ];
  await ref.update({ activity: JSON.stringify(tainted) });
  await assert.rejects(visible());
  await assert.rejects(history());
  const key = crypto.randomUUID();
  const operation = { type: 'edit', visitId: updated.days[0].visits[0].visitId, changes: { name: 'New square' } };
  const apply = () => shared.apply('guest', tripId, { key, operation, base: baseOf(updated) });
  assert.equal((await apply()).trip.revision, 3);
  assert.equal((await apply()).replayed, true);
  const guest = await visible();
  assert.deepEqual(guest.entries.map(row => [row.revision, row.author]), [[3, 'editor'], [2, 'owner']]);
  assert.deepEqual(guest.entries[1].changes, [{ item: 'trip', operation: 'edited' }]);
  assert.doesNotMatch(JSON.stringify(guest), /future|Hidden|history|omitted|guest|New square/);
  const owner = await history();
  assert.ok(owner.entries.every(row => row.changes.some(change => change.item === 'history')));
  assert.doesNotMatch((await ref.get()).get('activity'), /future|Hidden|New square|malformed/);
  const full = (await call({ action: 'load', tripId })).trip;
  await save({ ...full, title: 'Owner update' });
  assert.deepEqual((await visible()).entries.map(row => row.revision), [4, 3, 2]);
});

test('activity history groups all positions after an owner reorders a route with a previous editor undo', async () => {
  const { ownerUid, save, load } = await fixture();
  let trip = createTrip({ title: 'Three stops', relativeDays: 1 });
  for (const name of ['One', 'Two', 'Three']) trip = addVisit(trip, trip.days[0].dayId, { name });
  trip = await save(trip);
  const { tripId } = trip;
  const { code } = await access.issueInvitation(ownerUid, tripId, { recipientUid: 'guest', role: 'editor' });
  await access.redeemInvitation('guest', tripId, code);
  const visitId = trip.days[0].visits[0].visitId;
  await shared.apply('guest', tripId, { key: 'earlier', base: baseOf(trip),
    operation: { type: 'edit', visitId, changes: { name: 'Renamed' } } });
  const planner = await load(tripId);
  assert.equal(planner.routeUndo.visitId, visitId);
  const visits = planner.days[0].visits;
  visits.unshift(visits.pop());
  const latest = await save(planner);
  assert.equal(latest.routeUndo.visitId, visitId);
  for (const user of [ownerUid, 'guest']) {
    const history = await shared.history(user, tripId, { topic: 'all', before: null });
    assert.deepEqual(history.entries[0].changes,
      [{ item: 'visit', operation: 'moved', number: 1, day: 1, count: 3 }]);
  }
});

test('activity history keeps a simultaneous title and transfer fare edit visible only within the respective permissions', async () => {
  const { ownerUid, save, call } = await fixture();
  const outline = createTrip({ title: 'Outing', currency: 'EUR', relativeDays: 1 });
  const { dayId } = outline.days[0];
  const planned = addVisit(outline, dayId, { name: 'Point', mode: 'walking' });
  const { visitId } = planned.days[0].visits[0];
  const plan = configureRoute(planned, { days: [{ dayId, origin: 'Private start' }], legs: [
    { dayId, fromId: null, toId: visitId, mode: 'walking', minutes: 12, estimateMinor: 0 },
  ] });
  const trip = await save(plan);
  const { tripId } = trip;
  const { code } = await access.issueInvitation(ownerUid, tripId, { recipientUid: 'reader', role: 'viewer',
    permissions: { spending: true, reservations: true, spendingVersion: 2 } });
  await access.redeemInvitation('reader', tripId, code);
  trip.title = 'New outing';
  trip.routeData.legs[0].estimateMinor = 1731;
  await save(trip);
  const history = topic => call({ action: 'history', tripId, input: { topic, before: null } });
  const ownerPage = await history('all');
  assert.deepEqual(ownerPage.entries[0].changes, [{ item: 'trip', operation: 'edited' }, { item: 'details', operation: 'edited' }]);
  assert.equal((await history('private')).entries[0].revision, 2);
  const reader = await shared.history('reader', tripId, { topic: 'all', before: null });
  assert.deepEqual(reader.entries[0].changes, [{ item: 'trip', operation: 'edited' }]);
  assert.deepEqual((await shared.history('reader', tripId, { topic: 'private', before: null })).entries, []);
  assert.doesNotMatch(JSON.stringify([ownerPage, reader]), /Private start|New outing|estimateMinor|routeData/);
});

test('activity history ignores unchanged saves and metadata-only edits while the planner advances revisions', async () => {
  const { call, save, ownerUid, load } = await fixture();
  const draft = createTrip({ title: 'Afternoon', relativeDays: 1 });
  let trip = await save(addVisit(draft, draft.days[0].dayId, { name: 'Hill' }));
  const { tripId } = trip;
  const registry = db.doc('tripAccess/' + tripId);
  const stored = async () => (await registry.get()).get('activity');
  const history = topic => call({ action: 'history', tripId, input: { topic, before: null } });
  const original = await stored();
  trip = await save(trip);
  assert.equal(trip.revision, 2);
  assert.equal(await stored(), original);
  assert.deepEqual((await history('private')).entries, []);
  delete trip.routeUndo;
  trip.proposalReceipts = [{ key: 'earlier', digest: '0'.repeat(64),
    versionId: trip.currentVersionId, routeRevision: trip.routeRevision }];
  trip = await save(trip);
  assert.equal(trip.revision, 3);
  assert.equal(await stored(), original);
  const [visit] = trip.days[0].visits;
  const input = { key: 'same', base: baseOf(trip),
    operation: { type: 'edit', visitId: visit.visitId, changes: { name: visit.name } } };
  const saved = await shared.apply(ownerUid, tripId, input);
  assert.equal(saved.trip.revision, 4);
  assert.equal((await shared.apply(ownerUid, tripId, input)).replayed, true);
  assert.equal(await stored(), original);
  assert.deepEqual((await history('all')).entries.map(row => row.revision), [1]);
  const edited = await load(tripId);
  edited.days[0].visits[0].note = 'Owner note';
  await save(edited);
  assert.deepEqual((await history('all')).entries.map(row => row.revision), [5, 1]);
  assert.deepEqual((await history('private')).entries[0].changes, [{ item: 'details', operation: 'edited' }]);
  assert.doesNotMatch(await stored(), /Owner note|earlier/);
});

test('a no-op planner save leaves missing or malformed history untouched until a real edit', async () => {
  const { save, call, ownerUid } = await fixture();
  let trip = await save(createTrip({ title: 'Legacy' }));
  const { tripId } = trip;
  const registry = db.doc('tripAccess/' + tripId);
  const history = () => call({ action: 'history', tripId, input: { topic: 'all', before: null } });
  await registry.set({ ownerUid, summary: (await registry.get()).get('summary') });
  trip = await save(trip);
  assert.equal((await registry.get()).get('activity'), undefined);
  assert.deepEqual((await history()).entries, []);
  await registry.update({ activity: '{malformed' });
  trip = await save(trip);
  assert.equal((await registry.get()).get('activity'), '{malformed');
  await assert.rejects(history(), /Invalid|JSON/);
  trip = await save({ ...trip, title: 'Reviewed' });
  const latest = (await history()).entries;
  assert.deepEqual(latest.map(row => row.revision), [trip.revision]);
  assert.deepEqual(latest[0].changes, [{ item: 'trip', operation: 'edited' }, { item: 'history', operation: 'omitted' }]);
});

test('schedule history and guest undo keep independent state through access, private and no-op saves', async () => {
  const { save, load, ownerUid } = await fixture();
  const draft = createTrip({ title: 'Museum', startDate: '2034-03-01', endDate: '2034-03-02', currency: 'EUR' });
  const trip = await save(addVisit(draft, draft.days[0].dayId, {
    name: 'Visit', time: '09:00', timeZone: 'UTC', durationMinutes: 30, note: 'Private reminder',
  }));
  const { tripId, days: [first, second] } = trip;
  const [{ visitId }] = first.visits;
  const registry = db.doc('tripAccess/' + tripId);
  const invite = async (recipientUid, role) => {
    const grant = await access.issueInvitation(ownerUid, tripId, { recipientUid, role });
    await access.redeemInvitation(recipientUid, tripId, grant.code);
  };
  const history = async uid => (await shared.history(uid, tripId, { topic: 'all', before: null })).entries;
  const schedule = async before => {
    const base = baseOf(before);
    const { operation } = await shared.reviewSchedule('editor', tripId,
      { base, visitId, dayId: second.dayId, changes: { time: '14:00' } });
    const request = { base, key: crypto.randomUUID(), operation: { ...operation, confirmed: true } };
    return () => shared.apply('editor', tripId, request);
  };
  const undo = before => shared.apply('editor', tripId,
    { key: crypto.randomUUID(), base: baseOf(before), operation: { type: 'undo' } });
  await invite('editor', 'editor');
  const submit = await schedule(trip);
  const { trip: moved } = await submit();
  assert.equal(moved.undo, 'edit');
  assert.equal((await registry.get()).get('guestUndoRevision'), moved.revision);
  assert.deepEqual((await history('editor'))[0].changes, [
    { item: 'visit', operation: 'rescheduled', day: 2, number: 1 },
  ]);
  await invite('reader', 'viewer');
  assert.equal((await registry.get()).get('guestUndoRevision'), moved.revision);
  assert.equal((await submit()).trip.undo, 'edit');
  assert.equal((await shared.load('reader', tripId)).trip.undo, null);
  const { trip: reverted } = await undo(moved);
  assert.deepEqual((await history('reader')).map(entry => entry.revision), [3, 2, 1]);
  assert.deepEqual((await history('editor'))[0].changes, [
    { item: 'visit', operation: 'undone', day: 1, number: 1 },
  ]);
  const repeat = await schedule(reverted);
  const { trip: again } = await repeat();
  assert.equal(again.undo, 'edit');
  const before = (await registry.get()).get('activity');
  const unchanged = await save(await load(tripId));
  const after = await registry.get();
  assert.equal(after.get('guestUndoRevision'), null);
  assert.equal(after.get('activity'), before);
  assert.equal(after.get('summary').revision, unchanged.revision);
  assert.equal((await repeat()).trip.undo, null);
  await assert.rejects(undo(unchanged), /Undo is unavailable/);
  const booked = await save(saveReservation(unchanged, {
    visitId, dayId: second.dayId, date: second.date, time: '14:00', timeZone: 'UTC', status: 'confirmed',
    attendeeIds: [trip.participants[0].id], deadline: '', amountMinor: 0, depositMinor: 0,
    penaltyMinor: 0, feeMinor: 0, providerReference: 'Private booking', paymentIds: [],
  }));
  await assert.rejects(undo(booked), /Undo is unavailable/);
  assert.deepEqual((await history(ownerUid))[0].changes, [{ item: 'reservationRecord', operation: 'added', number: 1 }]);
  assert.deepEqual((await history('editor')).map(entry => entry.revision), [4, 3, 2, 1]);
  assert.deepEqual(await history('reader'), await history('editor'));
  assert.doesNotMatch(JSON.stringify(await history('editor')), /access|Private|reservation|guestUndo/i);
  assert.deepEqual(await load(tripId), booked);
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

test('a second identical copy leaves the first restorable and a stale retry cannot reclaim its ID', async () => {
  const { save, load, call } = await fixture();
  const source = await save(createTrip({ title: 'Bay', relativeDays: 2 }));
  const request = () => ({ action: 'duplicate', tripId: source.tripId, expectedRevision: source.revision,
    options: { title: 'Copy of Bay', startDate: '', estimates: false, locations: false,
      tasks: false, attemptId: crypto.randomUUID() } });
  const first = request(), second = request();
  const { trip: older } = await call(first);
  await call({ action: 'delete', tripId: older.tripId, expectedRevision: older.revision });
  const { entries: [{ trashId }] } = await call({ action: 'trash' });
  await assert.rejects(call(first), /already exists/);
  const { trip: newer } = await call(second);
  assert.notEqual(newer.tripId, older.tripId);
  await assert.rejects(call(second), /already exists/);
  const restored = await call({ action: 'restoreTrash', trashId });
  assert.equal(restored.tripId, older.tripId);
  assert.deepEqual(await load(older.tripId), { ...older, revision: older.revision + 1 });
  assert.deepEqual(await load(newer.tripId), newer);
  assert.deepEqual(await load(source.tripId), source);
  assert.deepEqual((await call({ action: 'trash' })).entries, []);
});

test('an old duplicate request without an attempt ID cannot take over a deleted copy', async () => {
  const { save, load, call } = await fixture();
  const source = await save(createTrip({ title: 'Day out' }));
  const input = { action: 'duplicate', tripId: source.tripId, expectedRevision: source.revision,
    options: { title: 'Copy of Day out', startDate: '', estimates: false, locations: false, tasks: false } };
  const { trip } = await call(input);
  await call({ action: 'delete', tripId: trip.tripId, expectedRevision: trip.revision });
  await assert.rejects(call(input), /already exists/);
  const { entries: [{ trashId }] } = await call({ action: 'trash' });
  await call({ action: 'restoreTrash', trashId });
  assert.deepEqual(await load(trip.tripId), { ...trip, revision: trip.revision + 1 });
});

test('a hosted copy with location and price options keeps meal stops and unpriced legs serializable', async () => {
  const { configureRoute } = await import('../../src/domain/routes.mjs');
  const { save, call, load } = await fixture();
  let trip = createTrip({ title: 'Market day', currency: 'USD', relativeDays: 1 });
  const { dayId } = trip.days[0];
  trip = addVisit(trip, dayId, { name: 'Lunch' });
  const { visitId } = trip.days[0].visits[0];
  const source = await save(configureRoute(trip, {
    days: [{ dayId, origin: 'Station' }],
    stops: [{ visitId, meal: true }],
    legs: [{ dayId, fromId: null, toId: visitId, mode: 'walking', minutes: 10 }],
  }));
  const { trip: copy } = await call({ action: 'duplicate', tripId: source.tripId, expectedRevision: source.revision,
    options: { title: 'Another market', startDate: '', tasks: false, estimates: true, locations: true } });
  const saved = await load(copy.tripId);
  assert.deepEqual(saved, copy);
  assert.deepEqual(saved.routeData, JSON.parse(JSON.stringify(saved.routeData)));
  const { stops: [meal], legs: [leg] } = saved.routeData;
  assert.equal(meal.meal, true);
  assert.equal(meal.latitude, null);
  assert.equal(meal.longitude, null);
  assert.equal(leg.estimateMinor, null);
  assert.equal(leg.minutes, 10);
  assert.equal(leg.toId, meal.visitId);
  assert.notEqual(meal.visitId, visitId);
});

async function restoration() {
  const { call, save, load, ownerUid, pilot } = await fixture();
  const draft = createTrip({ title: 'Restorable', relativeDays: 1 });
  const original = await save(addVisit(draft, draft.days[0].dayId, { name: 'Pier' }));
  const trip = await save(editVisit(original, original.days[0].visits[0].visitId, { name: 'Bay' }));
  const { tripId } = trip;
  const { versions: [{ id }] } = await call({ action: 'itineraries', tripId });
  const target = { id, tripId, expectedRevision: trip.revision };
  const { review } = await call({ action: 'previewItinerary', ...target });
  return { trip, call, load, ownerUid, pilotTripId: pilot.tripId,
    request: { action: 'restoreItinerary', ...target, review, key: crypto.randomUUID() } };
}

test('owner restores, planner saves and shared changes at one revision each recheck access in order', async () => {
  const { trip, ownerUid, pilotTripId, request, load } = await restoration();
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  let current = 0, maximum = 0, calls = 0;
  const guarded = {
    async withTrip(...args) {
      maximum = Math.max(maximum, ++current);
      try {
        if (++calls === 1) {
          entered.resolve();
          await release.promise;
        }
        return await access.withTrip(...args);
      } finally { current--; }
    },
  };
  const library = createLibrary({ db, access: guarded, ownerUid, pilotTripId });
  const submit = input => library({ uid: ownerUid, token: ownerUid }, input);
  const pending = submit(request);
  await entered.promise;
  const duplicate = submit(request);
  const stale = submit({ action: 'save', trip: updateTrip(trip, { title: 'Old' }), expectedRevision: trip.revision });
  const edit = createCloudTrips(guarded).apply(ownerUid, trip.tripId, { key: 'earlier', base: baseOf(trip),
    operation: { type: 'add', dayId: trip.days[0].dayId, visit: { name: 'New' } } });
  const outcomes = Promise.allSettled([pending, duplicate, stale, edit]);
  await new Promise(done => setImmediate(done));
  const started = calls;
  release.resolve();
  const [first, second, olderTrip, olderStop] = await outcomes;
  assert.equal(started, 1);
  assert.equal(maximum, 1);
  assert.equal(calls, 4);
  assert.equal(first.value.replayed, false);
  assert.equal(second.value.replayed, true);
  assert.match(olderTrip.reason.message, /changed/);
  assert.match(olderStop.reason.message, /changed/);
  assert.equal((await load(trip.tripId)).revision, trip.revision + 1);
});

test('a restore collision permits only a fresh owner read of an exact committed receipt', async () => {
  const { trip, ownerUid, pilotTripId, request, load, call } = await restoration();
  const attempts = [];
  const aborted = Object.assign(new Error('Contended'), { code: 10 });
  const library = createLibrary({ db, ownerUid, pilotTripId, access: {
    withTrip(token, id, permission, work) {
      attempts.push(permission);
      if (permission === 'owner') throw aborted;
      return access.withTrip(token, id, permission, work);
    },
  } });
  const submit = body => library({ uid: ownerUid, token: ownerUid }, body);
  await assert.rejects(submit(request), error => error === aborted);
  assert.deepEqual(attempts.splice(0), ['owner', 'read']);
  assert.equal((await load(trip.tripId)).revision, trip.revision);
  const first = await call(request);
  assert.deepEqual(await submit(request), { ...first, replayed: true });
  assert.deepEqual(attempts.splice(0), ['owner', 'read']);
  await assert.rejects(submit({ ...request, review: 'other' }), /changed/);
  assert.equal((await load(trip.tripId)).revision, trip.revision + 1);
  await db.collection('tripAccess').doc(trip.tripId).collection('members').doc(ownerUid).delete();
  await assert.rejects(submit(request), /access denied/);
});

test('activity history withholds older payments from a legacy membership until explicitly approved again', async () => {
  const { save, ownerUid } = await fixture();
  const trip = await save(createTrip({ title: 'Day visit', startDate: '2035-02-01', endDate: '2035-02-01', currency: 'EUR' }));
  const { tripId } = trip;
  const permissions = { spending: true, reservations: false };
  const approve = async () => {
    const { code } = await access.issueInvitation(ownerUid, tripId, { recipientUid: 'reader', role: 'viewer',
      permissions: { ...permissions, spendingVersion: 2 } });
    await access.redeemInvitation('reader', tripId, code);
  };
  const page = topic => shared.history('reader', tripId, { topic, before: null });
  await approve();
  await save(addExpense(trip, trip.days[0].dayId, { description: 'Admission', amountMinor: 725 }));
  const reviewed = await page('spending');
  assert.deepEqual(reviewed.entries.map(row => row.revision), [2]);
  const member = db.doc('tripAccess/' + tripId + '/members/reader');
  await member.update({ permissions });
  assert.deepEqual((await page('all')).topics, ['all', 'itinerary']);
  assert.deepEqual((await page('spending')).entries, []);
  assert.doesNotMatch(JSON.stringify(await page('all')), /payment|access|private|Admission|amountMinor/);
  await approve();
  assert.deepEqual(await page('spending'), reviewed);
});
