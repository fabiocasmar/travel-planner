import assert from 'node:assert/strict';
import test from 'node:test';
import { tripSummary } from '../plans.mjs';
import { historyPage, revisionActivity } from '../activity.mjs';
import { addExpense, addVisit, createTrip, validateTrip } from '../../src/domain/trips.mjs';
import { pilotCases } from '../../scripts/pilot-fixtures.mjs';
import { threePayments } from '../../tests/settlement-fixture.mjs';
import { groupBalances, recordSettlement, reverseSettlement } from '../../src/domain/ledger.mjs';

const owner = { role: 'owner', now: () => 17 };
const guest = (spending, reservations) => ({ role: 'editor',
  permissions: { spending, reservations, ...(spending && { spendingVersion: 2 }) } });
const page = (activity, scope = owner, topic = 'all', before = null) =>
  historyPage({ ...scope, activity }, { topic, before });
const items = result => result.entries.flatMap(entry => entry.changes.map(change => change.item));

test('activity history exposes only changed public fields, filtered individually on mixed revisions and removals', () => {
  const { dinner } = pilotCases();
  const next = structuredClone(dinner);
  const [day] = next.days;
  const [visit] = day.visits;
  visit.name = ['private', 'example.invalid'].join('@');
  visit.note = 'A secret';
  next.reservations[0].time = '16:30';
  next.reservations[0].providerReference = 'A second secret';
  next.expenses = [{ expenseId: 'hidden-key', description: 'Not for export', amountMinor: 700, dayId: day.dayId }];
  next.revision = 2;
  const activity = revisionActivity(owner, next, dinner, 'planner');
  assert.doesNotMatch(activity, /@|secret|16:30|:700\b|hidden-key|Not for export|visitId|provider|dayId|token|password/);
  assert.deepEqual(items(page(activity, guest(false, false))), ['visit']);
  assert.deepEqual(items(page(activity, guest(true, false))).sort(), ['payment', 'visit']);
  const legacy = { role: 'editor', permissions: { spending: true, reservations: true } };
  assert.deepEqual(items(page(activity, legacy)).sort(), ['reservationRecord', 'visit']);
  assert.deepEqual(page(activity, legacy, 'spending').entries, []);
  assert.deepEqual(page(activity, legacy).topics, ['all', 'itinerary', 'reservations']);
  assert.deepEqual(items(page(activity, guest(false, true))).sort(), ['reservationRecord', 'visit']);
  assert.deepEqual(items(page(activity, guest(true, true))).sort(), ['payment', 'reservationRecord', 'visit']);
  assert.deepEqual(items(page(activity, guest(false, false), 'spending')), []);
  const removed = revisionActivity({ ...owner, activity }, { ...next, expenses: [], reservations: [], revision: 3 }, next, 'planner');
  assert.deepEqual(items(page(removed, guest(false, false))), ['visit']);
  const [entry] = page(removed, guest(true, true)).entries;
  assert.equal(entry.revision, 3);
  assert.deepEqual(entry.changes.map(change => [change.operation, change.item, change.number]).sort(),
    [['removed', 'payment', 1], ['removed', 'reservationRecord', 1]]);
  assert.deepEqual(page(removed, guest(false, false)).topics, ['all', 'itinerary']);
});

test('activity history keeps notes, estimates without spending, private refunds, settlement records and reversals scoped', () => {
  const { dinner } = pilotCases();
  const privateTrip = structuredClone(dinner);
  privateTrip.days[0].visits[0].note = 'Confidential';
  privateTrip.reservations[0].providerReference = 'Private code';
  privateTrip.reservations[0].refunds.push({ amountMinor: 173 });
  privateTrip.revision = 2;
  const hidden = revisionActivity(owner, privateTrip, dinner, 'planner');
  assert.equal(page(hidden).entries.length, 1);
  assert.deepEqual(items(page(hidden, guest(true, true))), []);
  const priced = structuredClone(privateTrip);
  priced.days[0].visits[1].estimateMinor = 173;
  priced.revision++;
  const edited = revisionActivity(owner, priced, privateTrip, 'edit');
  assert.deepEqual(items(page(edited, guest(false, true))), []);
  assert.deepEqual(items(page(edited, guest(true, false))), ['estimate']);
  const trip = threePayments();
  const paid = recordSettlement(trip, { ...groupBalances(trip).plan[0], settlementId: 'synthetic', currency: trip.currency });
  paid.revision = 4;
  const log = revisionActivity(owner, paid, trip, 'settlement');
  const reversed = reverseSettlement(paid, 'synthetic');
  reversed.revision++;
  const history = revisionActivity({ ...owner, activity: log }, reversed, paid, 'reverseSettlement');
  assert.deepEqual(items(page(history, guest(true, true))), []);
  assert.deepEqual(page(history, owner, 'spending').entries.map(row => row.changes[0].operation), ['reversed', 'added']);
});

test('activity history has bounded retention, filtered stable pagination, no unknown fields and safe legacy defaults', () => {
  let current = createTrip({ title: 'Spring', currency: 'EUR', startDate: '2037-06-01', endDate: '2037-06-01' });
  let activity;
  assert.deepEqual(page(activity).entries, []);
  for (let revision = 1; revision <= 63; revision++) {
    const next = revision % 2
      ? addVisit(current, current.days[0].dayId, { name: 'Trip stop ' + revision })
      : addExpense(current, current.days[0].dayId, { description: 'Private ' + revision, amountMinor: 5 });
    next.revision = revision;
    activity = revisionActivity({ ...owner, activity }, next, current, 'planner');
    current = next;
  }
  const first = page(activity, owner, 'spending');
  assert.equal(first.entries.length, 8);
  assert.deepEqual(first.entries.map(row => row.revision), [62,60,58,56,54,52,50,48]);
  assert.ok(first.next);
  assert.throws(() => page(activity, guest(false, true), 'all', first.next));
  assert.throws(() => page(activity, owner, 'all', 'malformed'));
  assert.throws(() => page(activity, owner, 'unknown'));
  assert.throws(() => historyPage({ ...owner, activity }, { before: null, topic: 'all', role: 'owner' }));
  const latest = { ...current, title: 'Updated', revision: 64 };
  const changed = revisionActivity({ ...owner, activity }, latest, current, 'planner');
  assert.equal(page(changed, owner, 'spending', first.next).entries[0].revision, 46);
  const rows = [];
  let cursor = null;
  do {
    const batch = page(activity, owner, 'all', cursor);
    assert.ok(batch.entries.length <= 8);
    rows.push(...batch.entries);
    cursor = batch.next;
  } while (cursor);
  assert.deepEqual(rows.map(row => row.revision), Array.from({ length: 50 }, (_, i) => 63 - i));
  assert.ok(rows.every(row => row.at === 17));
  assert.ok(Buffer.byteLength(activity) <= 32768);
  const malformed = JSON.parse(activity);
  malformed[0].changes[0].untrusted = 'private';
  assert.throws(() => page(JSON.stringify(malformed)));
  assert.throws(() => page(activity.repeat(100)));
});

test('activity history identifies a rescheduled stop and the location of its completion without leaking private edits', () => {
  const { dinner } = pilotCases();
  const before = structuredClone(dinner);
  const after = structuredClone(before);
  const visit = after.days[0].visits[1];
  visit.durationMinutes += 20;
  after.revision = 2;
  const updated = revisionActivity(owner, after, before, 'reschedule');
  assert.deepEqual(page(updated).entries[0].changes, [{ item: 'visit', number: 2, day: 1, operation: 'rescheduled' }]);
  const confirmed = { ...after, revision: 3, visitFacts: [...after.visitFacts, { visitId: visit.visitId, actualDate: after.startDate }] };
  const completed = revisionActivity(owner, confirmed, after, 'complete');
  assert.deepEqual(page(completed).entries[0].changes, [{ item: 'visit', number: 2, day: 1, operation: 'completed' }]);
  const adjusted = structuredClone(confirmed);
  adjusted.revision++;
  adjusted.budgetMinor = 1;
  adjusted.visitFacts[0].note = 'Owner notes';
  adjusted.days[0].visits[1].name = 'Elsewhere';
  const mixed = revisionActivity(owner, adjusted, confirmed, 'planner');
  assert.ok(items(page(mixed, owner, 'private')).includes('details'));
  assert.deepEqual(items(page(mixed, guest(true, true))), ['visit']);
});

test('activity history caps unusually dense logs by bytes and returns a bounded per-operation summary', () => {
  const before = threePayments();
  before.reservations = pilotCases().dinner.reservations;
  before.settlements = [{ settlementId: 'settled', reversed: false }];
  const after = structuredClone(before);
  after.title += ' extra';
  after.days[0].visits = Array.from({ length: 600 }, (_, index) => ({ visitId: 'stop-' + index }));
  after.expenses[0].description += ' others';
  after.expenses.splice(1, 1, { expenseId: 'another' });
  after.visitFacts = [{ visitId: after.days[0].visits[0].visitId }];
  after.reservations = pilotCases().dinner.reservations;
  after.settlements = [{ settlementId: 'settled', reversed: true }, { settlementId: 'another' }];
  after.wrapUp = { reflection: 'Not exported' };
  let activity;
  for (let revision = 1; revision <= 50; revision++) {
    activity = revisionActivity({ ...owner, activity }, { ...after, revision }, before, 'planner');
  }
  const stored = JSON.parse(activity);
  assert.equal(stored[0].revision, 50);
  assert.ok(stored.length < 50);
  assert.ok(Buffer.byteLength(activity) <= 32768);
  assert.equal(stored[0].changes.find(row => row.item === 'visit' && row.operation === 'added').count, 600);
});

test('activity history reserves storage for a full log when the registry summary approaches the document limit', () => {
  const trip = createTrip({ title: 'Long journey', relativeDays: 2 });
  trip.destinations = Array.from({ length: 5000 }, () => 'A'.repeat(150));
  assert.equal(tripSummary(trip).destinations.length, 5000);
  const huge = { ...trip, days: Array.from({ length: 14000 }, (_, offset) =>
    ({ dayId: crypto.randomUUID(), date: '', offset })) };
  assert.throws(() => tripSummary(huge), /summary/);
});

test('activity history uses only move hints that belong to the current operation', () => {
  let before = createTrip({ title: 'Trip', relativeDays: 1 });
  for (const name of ['First', 'Second', 'Third']) before = addVisit(before, before.days[0].dayId, { name });
  const [first, second, third] = before.days[0].visits;
  before.routeUndo = { visitId: first.visitId };
  const after = structuredClone(before);
  after.days[0].visits = [third, first, second];
  after.revision = 8;
  const changes = (operation, old = before, scope = owner) =>
    page(revisionActivity(scope, after, old, operation)).entries[0].changes;
  for (const operation of ['planner', 'approveDelay', 'approve']) {
    const [change] = changes(operation);
    assert.equal(change.number, 1, operation);
    assert.equal(change.count, 3, operation);
  }
  assert.deepEqual(changes('undo', { ...before, proposalUndo: {} }),
    [{ item: 'visit', operation: 'undone', number: 1, day: 1, count: 3 }]);
  assert.deepEqual(changes('move'), [{ item: 'visit', operation: 'moved', number: 2, day: 1 }]);
  assert.deepEqual(changes('undo'), [{ item: 'visit', operation: 'undone', number: 2, day: 1 }]);
  assert.deepEqual(changes('approve', before, { ...owner, reviewedVisitId: second.visitId }),
    [{ item: 'visit', operation: 'approved', number: 3, day: 1 }]);
});

test('activity history records hidden portions of mixed changes to a visit, completion, payment and reservation', () => {
  const original = threePayments(true);
  const [visit] = original.days[0].visits;
  original.visitFacts = [{ visitId: visit.visitId, note: '', plannedDate: original.startDate, actualDate: original.startDate }];
  for (const [item, change] of [
    ['visit', next => Object.assign(next.days[0].visits[0], { name: 'Changed', placeId: crypto.randomUUID() })],
    ['visitRecord', next => Object.assign(next.visitFacts[0], { actualDate: next.endDate, plannedDate: next.endDate })],
    ['payment', next => Object.assign(next.expenses[0], { description: 'Changed', category: 'Other' })],
    ['reservationRecord', next => Object.assign(next.reservations[0], { time: '14:30', providerReference: 'Hidden code' })],
  ]) {
    const next = structuredClone(original);
    next.revision = 3;
    change(next);
    const log = revisionActivity(owner, next, original, 'planner');
    assert.deepEqual(items(page(log, owner, 'private')), ['details'], item);
    assert.deepEqual(items(page(log, guest(true, true))), [item]);
    assert.doesNotMatch(log, /Hidden code|Changed|14:30|Other/);
  }
  const publicOnly = { ...original, title: 'New title', revision: 3, routeRevision: 2, factsRevision: 2,
    currentVersionId: crypto.randomUUID(), routeUndo: {}, proposalReceipts: [{}] };
  assert.deepEqual(items(page(revisionActivity(owner, publicOnly, original, 'planner'))), ['trip']);
});

test('adding and removing a priced stop discloses the estimate change only to spending readers', () => {
  const base = createTrip({ title: 'Walk', relativeDays: 1, currency: 'EUR' });
  const scheduled = addVisit(base, base.days[0].dayId, { name: 'A stop', estimateMinor: 300 });
  for (const [before, next, operation] of [[base, scheduled, 'added'], [scheduled, base, 'removed']]) {
    const log = revisionActivity(owner, { ...next, revision: 2 }, { ...before, revision: 1 }, 'planner');
    assert.deepEqual(items(page(log, guest(false, false))), ['visit']);
    const spending = page(log, guest(true, false), 'spending');
    assert.deepEqual(items(spending), ['estimate']);
    assert.equal(spending.entries[0].changes[0].operation, operation);
    assert.doesNotMatch(JSON.stringify(spending), /A stop|300/);
  }
});

test('same-day order remains visible alongside other edits without counting shifts from insertions', () => {
  let before = createTrip({ title: 'Trip', relativeDays: 2 });
  for (const name of ['First', 'Second', 'Third']) before = addVisit(before, before.days[0].dayId, { name });
  before = addVisit(before, before.days[1].dayId, { name: 'Bus' });
  function changes(change) {
    const after = structuredClone(before);
    after.revision = 8;
    change(after);
    return page(revisionActivity(owner, after, before, 'planner')).entries[0].changes;
  }
  const reorder = trip => trip.days[0].visits.unshift(trip.days[0].visits.pop());
  const moved = rows => rows.find(row => row.operation === 'moved');
  for (const day of [0, 1]) {
    const rows = changes(trip => {
      reorder(trip);
      trip.days[day].visits[0].name = 'Updated';
    });
    assert.equal(rows.find(row => row.operation === 'edited').day, day + 1);
    assert.deepEqual(moved(rows), { item: 'visit', operation: 'moved', number: 1, day: 1, count: 3 });
  }
  const extra = { name: 'New', visitId: crypto.randomUUID() };
  assert.equal(moved(changes(trip => trip.days[0].visits.unshift(extra))), undefined);
  const inserted = changes(trip => {
    reorder(trip);
    trip.days[0].visits.unshift(extra);
  });
  assert.deepEqual(moved(inserted), { item: 'visit', operation: 'moved', number: 2, day: 1, count: 3 });
  const completed = changes(trip => {
    reorder(trip);
    trip.visitFacts = [{ visitId: trip.days[1].visits[0].visitId, actualDate: '2030-01-01' }];
  });
  assert.equal(moved(completed).count, 3);
  assert.ok(completed.some(row => row.operation === 'completed'));
});

test('activity history keeps every retained entry and cursor for no-op revisions and undo metadata alone', () => {
  const draft = createTrip({ title: 'Day out', relativeDays: 1 });
  let trip = addVisit(draft, draft.days[0].dayId, { name: 'Station' });
  trip.revision = 1;
  let activity = revisionActivity(owner, trip, undefined, 'create');
  for (let revision = 2; revision <= 50; revision++) {
    const next = { ...trip, revision, title: 'Walk ' + revision };
    activity = revisionActivity({ ...owner, activity }, next, trip, 'planner');
    trip = next;
  }
  const first = page(activity);
  const older = page(activity, owner, 'all', first.next);
  const metadata = [
    {}, { routeUndo: undefined }, { proposalUndo: {} }, { proposalReceipts: [{ key: 'receipt' }] },
    { factsRevision: 1, routeRevision: 2, currentVersionId: crypto.randomUUID() },
  ];
  for (const patch of metadata) {
    const next = { ...trip, ...patch, revision: trip.revision + 1 };
    const log = revisionActivity({ ...owner, activity }, next, trip, 'planner');
    assert.ok(log === activity, 'Keep the original bytes and all 50 retained entries.');
    assert.deepEqual(page(log), first);
    assert.deepEqual(page(log, owner, 'all', first.next), older);
    assert.deepEqual(page(log, owner, 'private').entries, []);
  }
  const next = { ...trip, revision: trip.revision + 1 };
  for (const prior of [undefined, '{malformed', '[]']) {
    assert.equal(revisionActivity({ ...owner, activity: prior }, next, trip, 'planner'), prior);
  }
  next.days = structuredClone(trip.days);
  next.days[0].visits[0].note = 'Private direction';
  const edited = revisionActivity({ ...owner, activity }, next, trip, 'planner');
  assert.deepEqual(page(edited, owner, 'private').entries.map(entry => entry.revision), [51]);
  // All 50 itinerary changes survive the new owner-only note. The
  // owner's combined filter still returns at most 50 matching entries.
  assert.equal(JSON.parse(edited).length, 51);
  assert.equal(historyPages(edited, owner).flatMap(row => row.entries).length, 50);
  assert.deepEqual(historyPages(edited, guest(false, false)), historyPages(activity, guest(false, false)));
});

test('changing day ordinals leaves retained stops in place and still identifies real moves and reorders', () => {
  let trip = createTrip({ title: 'Week', startDate: '2032-07-02', endDate: '2032-07-03' });
  for (const name of ['Walk', 'Lunch', 'Gallery']) trip = addVisit(trip, trip.days[0].dayId, { name });
  trip = addVisit(trip, trip.days[1].dayId, { name: 'Market' });
  delete trip.routeUndo;
  trip.revision = 1;
  const earlier = structuredClone(trip);
  earlier.startDate = '2032-07-01';
  earlier.days.forEach(day => day.offset++);
  earlier.days.unshift({ dayId: crypto.randomUUID(), date: earlier.startDate, offset: 0, visits: [] });
  const changes = (before, after) => {
    const log = revisionActivity(owner, validateTrip({ ...after, revision: 2 }), validateTrip(before), 'planner');
    assert.doesNotMatch(log, /dayId|visitId|Walk|Lunch|Gallery|Market/);
    const result = page(log);
    assert.deepEqual(page(log, guest(false, false)).entries, result.entries);
    return result.entries[0].changes;
  };
  const edit = { item: 'trip', operation: 'edited' };
  assert.deepEqual(changes(trip, earlier), [edit]);
  assert.deepEqual(changes(earlier, trip), [edit]);
  const reordered = structuredClone(earlier);
  reordered.days[1].visits.reverse();
  assert.deepEqual(changes(trip, reordered), [edit, { item: 'visit', operation: 'moved', number: 1, day: 2, count: 2 }]);
  const moved = structuredClone(earlier);
  moved.days[0].visits.push(moved.days[1].visits.pop());
  assert.deepEqual(changes(trip, moved), [edit, { item: 'visit', operation: 'moved', number: 1, day: 1 }]);
  moved.days[0].visits[0].name = 'Market changed';
  assert.deepEqual(changes(trip, moved), [edit, { item: 'visit', operation: 'moved', number: 1, day: 1 },
    { item: 'visit', operation: 'edited', number: 1, day: 1 }]);
  const swapped = structuredClone(trip);
  swapped.days.reverse();
  swapped.days.forEach((day, index) => Object.assign(day, { offset: index, date: trip.days[index].date }));
  assert.deepEqual(changes(trip, swapped), [edit]);
});

function historyPages(activity, scope, topic = 'all') {
  const result = [];
  let cursor = null;
  do {
    const batch = page(activity, scope, topic, cursor);
    assert.ok(batch.entries.length <= 8);
    result.push(batch);
    cursor = batch.next;
  } while (cursor);
  return result;
}

// These legacy rows have the original shape and all four visibility
// classes. Pagination must retain the keys as well as the visible details.
function fullHistory(changes) {
  return JSON.stringify(Array.from({ length: 50 }, (_, i) => ({
    key: crypto.randomUUID(), revision: 50 - i, at: Date.UTC(2030, 3, 10), author: 'owner', changes,
  })));
}

const sampleBooking = (reservationId, status) => ({ reservationId, status });
const mixedHistory = () => fullHistory([
  { item: 'trip', operation: 'edited' },
  { item: 'payment', operation: 'added', number: 1 },
  { item: 'reservationRecord', operation: 'edited', number: 1 },
  { item: 'settlement', operation: 'reversed', number: 1 },
  { item: 'details', operation: 'edited' },
]);

for (const [label, edit, viewer, topic] of [
  ['settlements', { settlements: [{ settlementId: 'paid' }] }, guest(true, true), 'all'],
  ['private notes', { wrapUp: { reflection: 'Private' } }, guest(false, false), 'all'],
  ['spending', { expenses: [{ expenseId: 'paid' }] }, guest(false, true), 'all'],
  ['reservations', { reservations: [sampleBooking('held', 'pending')] }, guest(true, false), 'all'],
  ['itinerary', { title: 'A new title' }, guest(true, true), 'spending'],
  ['multiple hidden changes', { expenses: [{ expenseId: 'paid' }], reservations: [sampleBooking('held', 'pending')],
    wrapUp: { reflection: 'Private' } }, guest(false, false), 'all'],
]) test('activity history retains every unaffected page of mixed revisions through repeated ' + label, () => {
  let activity = mixedHistory();
  const original = historyPages(activity, viewer, topic);
  const before = { days: [] };
  for (let revision = 51; revision <= 110; revision++) {
    activity = revisionActivity({ ...owner, activity }, { ...before, ...edit, revision }, before, 'planner');
    assert.ok(Buffer.byteLength(activity) <= 32768);
  }
  assert.deepEqual(historyPages(activity, viewer, topic), original);
  const latest = historyPages(activity, owner).flatMap(batch => batch.entries);
  assert.equal(latest[0].revision, 110);
  assert.ok(latest.length <= 50);
});

test('activity history isolates byte pressure from hidden parts of the same revision', () => {
  const before = { days: [], expenses: [{ expenseId: 'old' }, { expenseId: 'kept' }],
    reservations: [sampleBooking('old', 'pending'), sampleBooking('kept', 'pending')],
    settlements: [{ settlementId: 'old' }, { settlementId: 'kept' }] };
  const after = { days: [], title: 'Visit', expenses: [{ expenseId: 'new' }, { expenseId: 'kept', amountMinor: 7 }],
    reservations: [sampleBooking('new', 'pending'), sampleBooking('kept', 'confirmed')],
    settlements: [{ settlementId: 'new' }, { settlementId: 'kept', reversed: true }], wrapUp: { reflection: 'Private' } };
  let activity = fullHistory([{ item: 'trip', operation: 'edited' }]);
  for (let revision = 51; revision <= 135; revision++) {
    activity = revisionActivity({ ...owner, activity }, { ...after, revision }, before, 'planner');
    assert.ok(Buffer.byteLength(activity) <= 32768);
  }
  const guestPages = historyPages(activity, guest(false, false));
  assert.deepEqual(guestPages.flatMap(batch => batch.entries.map(entry => entry.revision)),
    Array.from({ length: 50 }, (_, i) => 135 - i));
  assert.ok(guestPages.every(batch => items(batch).every(item => item === 'trip')));
  assert.deepEqual([...new Set(items(page(activity, owner)))],
    ['trip', 'payment', 'reservationRecord', 'settlement', 'details']);
});

test('activity history keeps all visibility classes bounded under alternating writes and expires old page keys', () => {
  const before = { days: [] };
  const edits = [
    { title: 'A walk' },
    { expenses: [{ expenseId: 'meal' }] },
    { reservations: [sampleBooking('dinner', 'pending')] },
    { wrapUp: { reflection: 'Private' } },
  ];
  let activity;
  const now = () => Date.UTC(2030, 2, 1);
  for (let revision = 1; revision <= 240; revision++) {
    const next = { ...before, ...edits[(revision - 1) % edits.length], revision };
    activity = revisionActivity({ ...owner, now, activity }, next, before, 'planner');
    assert.ok(Buffer.byteLength(activity) <= 32768);
  }
  const stored = JSON.parse(activity);
  assert.ok(stored.length <= 200);
  assert.equal(new Set(stored.map(row => row.key)).size, stored.length);
  for (const [index, topic] of ['itinerary', 'spending', 'reservations', 'private'].entries()) {
    const entries = historyPages(activity, owner, topic).flatMap(batch => batch.entries);
    assert.ok(entries.length > 8 && entries.length <= 50);
    assert.deepEqual(entries.map(entry => entry.revision), entries.map((_, i) => 237 + index - 4 * i));
  }
  const all = historyPages(activity, owner).flatMap(batch => batch.entries);
  assert.deepEqual(all.map(entry => entry.revision), Array.from({ length: 50 }, (_, i) => 240 - i));
  const older = stored.find(row => row.revision === 185);
  assert.throws(() => page(activity, owner, 'all', older.key), /changed/);
  assert.ok(page(activity, owner, 'itinerary', older.key).entries.length);
  assert.throws(() => page(activity, guest(false, false), 'all', stored[0].key), /changed/);
});

test('omitted and empty optional values preserve history while real prices and flags produce changes', () => {
  const { dinner } = pilotCases();
  const original = structuredClone(dinner);
  const first = original.days[0].visits[0];
  delete first.fixed;
  delete first.estimateMinor;
  original.expenses = [{ expenseId: 'optional', dayId: original.days[0].dayId, description: 'Coffee', amountMinor: 250 }];
  const normalized = structuredClone(original);
  normalized.days[0].visits[0].fixed = false;
  normalized.days[0].visits[0].estimateMinor = null;
  normalized.expenses[0].reimburse = false;
  const existing = revisionActivity(owner, { ...original, revision: 1 }, null, 'planner');
  const compare = (before, after) => revisionActivity({ ...owner, activity: existing },
    { ...after, revision: 2 }, { ...before, revision: 1 }, 'planner');
  assert.equal(compare(original, normalized), existing);
  assert.equal(compare(normalized, original), existing);
  const next = structuredClone(normalized);
  next.days[0].visits[0].fixed = true;
  next.days[0].visits[0].estimateMinor = 0;
  next.expenses[0].reimburse = true;
  const changed = compare(original, next);
  assert.deepEqual(page(changed, guest(true, false)).entries[0].changes.map(change => change.item).sort(),
    ['estimate', 'payment', 'visit']);
  assert.deepEqual(page(changed, guest(false, false)).entries[0].changes.map(change => change.item), ['visit']);
});

test('Pending history exposes names and list changes but never private schedule or price edits', () => {
  const base = createTrip({ title: 'Walk', relativeDays: 1, currency: 'EUR' });
  const scheduled = addVisit(base, base.days[0].dayId, { name: 'Trail', estimateMinor: 300 });
  const pending = structuredClone(scheduled);
  pending.pendingVisits = pending.days[0].visits.splice(0);
  function compare(before, after) {
    return revisionActivity(owner, { ...after, revision: 2 }, { ...before, revision: 1 }, 'planner');
  }
  const edited = structuredClone(pending);
  Object.assign(edited.pendingVisits[0], { location: 'Dock', city: 'Bay', time: '10:00', mode: 'walking',
    timeZone: 'UTC', fixed: true, durationMinutes: 30, estimateMinor: 500 });
  const log = compare(pending, edited);
  for (const scope of [guest(false, false), guest(true, false), guest(false, true), guest(true, true)]) {
    assert.deepEqual(page(log, scope).entries, []);
  }
  assert.deepEqual(items(page(log, owner, 'private')), ['details']);
  edited.pendingVisits[0].name = 'Harbor';
  const mixed = compare(pending, edited);
  assert.deepEqual(items(page(mixed, guest(true, true))), ['visit']);
  assert.equal(page(mixed, guest(true, true)).entries[0].changes[0].operation, 'edited');
  assert.deepEqual(items(page(mixed, owner, 'private')), ['details']);
  for (const [before, after, action] of [[base, pending, 'added'], [pending, base, 'removed'],
    [scheduled, edited, 'moved'], [edited, scheduled, 'moved']]) {
    const rows = page(compare(before, after), guest(true, true)).entries[0].changes;
    assert.ok(rows.some(row => row.item === 'visit' && row.operation === action));
    assert.ok(rows.every(row => row.item === 'visit'));
  }
});

test('a poll destination is classified once while other private edits remain owner-only', () => {
  const { dinner } = pilotCases();
  const next = { ...dinner, revision: dinner.revision + 1, destinations: ['New coast'] };
  const log = (revision, op) => revisionActivity(owner, revision, dinner, op);
  const poll = log(next, 'applyPoll');
  assert.deepEqual(items(page(poll)), ['trip']);
  assert.deepEqual(items(page(poll, guest(false, false))), ['trip']);
  const manual = log(next, 'save');
  assert.deepEqual(items(page(manual)), ['details']);
  assert.deepEqual(items(page(manual, guest(true, true))), []);
  const mixed = log({ ...next, budgetMinor: (next.budgetMinor ?? 0) + 200 }, 'applyPoll');
  assert.deepEqual(items(page(mixed)).sort(), ['details', 'trip']);
  assert.deepEqual(items(page(mixed, guest(true, true))), ['trip']);
  assert.doesNotMatch(JSON.stringify(mixed), /New coast/);
});
