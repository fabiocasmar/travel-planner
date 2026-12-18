import { saveReservation } from '../../src/domain/reservations.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addExpense, addVisit, createTrip, updateTrip } from '../../src/domain/trips.mjs';
import { confirmVisit, editVisit, moveVisit, undoRoute } from '../../src/domain/visits.mjs';
import { mergeData } from '../../src/domain/route-data.mjs';
import { compareItinerary, listItineraries, retainItineraries } from '../itineraries.mjs';

function initial() {
  const trip = createTrip({ title: 'Private title', currency: 'EUR', startDate: '2034-12-03', endDate: '2034-12-04' });
  trip.revision = 1;
  return addVisit(trip, trip.days[0].dayId, { name: 'Market', time: '10:00', durationMinutes: 30,
    location: 'Square', note: 'Private note', estimateMinor: 1800 });
}

const id = trip => trip.days[0].visits[0].visitId;
const context = { uid: 'owner', membershipVersion: '1:1', now: () => 100 };
function save(before, next, scope = context) {
  next.revision = before.revision + 1;
  const itineraries = retainItineraries(scope, before, next);
  return { ...scope, itineraries };
}
function review(scope, trip, key = listItineraries(scope)[0].id) {
  return compareItinerary(scope, trip, key);
}

test('itinerary restore retains only bounded prior schedules and never rotates on expense or note edits', () => {
  let current = initial(), scope = context;
  const key = id(current);
  for (let i = 0; i < 7; i++) {
    const next = editVisit(current, key, { name: 'Market ' + i });
    scope = save(current, next, scope);
    current = next;
  }
  assert.deepEqual(listItineraries(scope).map(row => row.revision), [7, 6, 5, 4, 3]);
  assert.ok(Buffer.byteLength(scope.itineraries) <= 49152);
  const paid = addExpense(current, current.days[0].dayId, { amountMinor: 300, description: 'Snacks' });
  const noted = editVisit(paid, key, { note: 'Secret', estimateMinor: 100 });
  const unchanged = save(paid, noted, save(current, paid, scope));
  assert.equal(unchanged.itineraries, scope.itineraries);
  const expired = { ...scope, now: () => 100 + 30 * 86400000 };
  assert.deepEqual(listItineraries(expired), []);
  assert.throws(() => review(expired, current, listItineraries(scope)[0].id), /changed/);
  assert.deepEqual(listItineraries({ ...scope, itineraries: 'invalid' }), []);
});

test('itinerary restore leaves current finances, notes, records and later additions intact, and previews all route edits', () => {
  const before = initial(), later = moveVisit(before, id(before), before.days[1].dayId);
  const scope = save(before, later);
  let next = editVisit(later, id(before), { name: 'Cafe', note: 'New note', location: 'New venue', estimateMinor: 700 });
  next = addVisit(next, next.days[0].dayId, { name: 'Tour' });
  next.routeData = mergeData(undefined, { stops: [{ visitId: id(before), opens: '09:00' }] });
  next = addExpense(next, next.days[1].dayId, { amountMinor: 400, description: 'Recent', plannedItemId: id(before) });
  const original = structuredClone(next);
  const { preview, restored } = review(scope, next);
  assert.deepEqual(preview.changes.map(row => [row.before.name, row.before.day, row.after.name, row.after.day]),
    [['Cafe', 2, 'Market', 1], ['Tour', 1, 'Tour', null]]);
  assert.equal(preview.invalidatesDetails, true);
  assert.doesNotMatch(JSON.stringify(preview), /Private|Recent|New note|amount|estimate|visitId|placeId/);
  assert.deepEqual(next, original);
  assert.equal(restored.days[0].visits[0].note, 'New note');
  assert.equal(restored.days[0].visits[0].estimateMinor, 700);
  assert.equal(restored.routeData.stops[0].opens, '');
  assert.deepEqual(restored.pendingVisits[0], next.days[0].visits[0]);
  assert.deepEqual(restored.expenses, next.expenses);
  assert.equal(restored.routeRevision, next.routeRevision + 1);
  assert.equal(restored.revision, next.revision + 1);
  assert.equal(restored.factsRevision, next.factsRevision);
  assert.notEqual(restored.currentVersionId, next.currentVersionId);
  assert.ok(!restored.routeUndo && !restored.proposalUndo);
  assert.equal(review(scope, restored).preview.reason, 'current');
});

test('itinerary restore blocks missing stops, reused place identities, calendar drift and completed or fixed activities', () => {
  const before = initial(), moved = moveVisit(before, id(before), before.days[1].dayId);
  const scope = save(before, moved);
  const blocked = (trip, reason) => assert.deepEqual(review(scope, trip), { preview: { reason } });
  const missing = undoRoute(before);
  missing.revision = 3;
  blocked(missing, 'missing');
  const replaced = structuredClone(moved);
  replaced.days[1].visits[0].placeId = 'another-place';
  blocked(replaced, 'missing');
  blocked(confirmVisit(moved, id(before), { actualDate: moved.days[1].date }), 'protected');
  blocked(editVisit(moved, id(before), { fixed: true }, { confirmed: true }), 'protected');
  blocked(updateTrip(moved, { startDate: '2034-12-04', endDate: '2034-12-05' }), 'calendar');
  assert.throws(() => review(scope, initial()), /changed/);
});

test('itinerary restore protects a fixed appointment when only an earlier stop changed', () => {
  let prior = initial();
  prior = addVisit(prior, prior.days[0].dayId, { name: 'Train', fixed: true, time: '10:20', durationMinutes: 45 });
  const current = editVisit(prior, id(prior), { durationMinutes: 10 });
  assert.deepEqual(review(save(prior, current), current), { preview: { reason: 'protected' } });
});

test('itinerary restore discards a corrupt payload or oversized snapshot without breaking the next save', () => {
  const prior = initial();
  const updated = editVisit(prior, id(prior), { name: 'Changed' });
  const scope = save(prior, updated);
  const [entry] = JSON.parse(scope.itineraries);
  const damaged = { ...scope, itineraries: JSON.stringify([{ ...entry, data: entry.data + 'x' }]) };
  assert.deepEqual(listItineraries(damaged), []);
  assert.throws(() => review(damaged, updated, entry.id), /changed/);
  const large = structuredClone(prior);
  large.pendingVisits = Array.from({ length: 3000 }, (_, i) => ({
    ...prior.days[0].visits[0], visitId: 'item-' + i, location: 'x'.repeat(300),
  }));
  assert.deepEqual(listItineraries(save(large, updated)), []);
  assert.equal(listItineraries(save(prior, updated, damaged)).length, 1);
});

test('itinerary restore checks the confirmed booking day even if its stop moved to another day', () => {
  const trip = initial();
  const before = addVisit(trip, trip.days[1].dayId, { name: 'Ferry', time: '10:15', timeZone: 'UTC', durationMinutes: 30 });
  const later = editVisit(before, id(before), { time: '12:00' });
  const scope = save(before, later);
  const reservation = {
    dayId: later.days[0].dayId, visitId: later.days[1].visits[0].visitId, date: later.startDate,
    time: '10:15', timeZone: 'UTC', attendeeIds: [later.participants[0].id], paymentIds: [], deadline: '',
    providerReference: '', amountMinor: 0, depositMinor: 0, penaltyMinor: 0, feeMinor: 0,
  };
  const booked = saveReservation(later, { ...reservation, status: 'confirmed' });
  assert.deepEqual(review(scope, booked).preview, { reason: 'protected' });
  const canceled = saveReservation(later, { ...reservation, status: 'canceled' });
  assert.equal(review(scope, canceled).restored.days[0].visits[0].time, '10:00');
});
