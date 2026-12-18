import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { digest } from '../records.mjs';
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

test('a lagging host can list, compare and retain the earlier writer’s snapshot until its actual expiry', () => {
  const before = initial();
  const later = editVisit(before, id(before), { name: 'Later' });
  const base = 1000000;
  const first = save(before, later, { ...context, now: () => base });
  const row = listItineraries(first)[0];
  const lagging = { ...first, now: () => base - 30000 };
  assert.deepEqual(listItineraries(lagging), [row]);
  assert.equal(review(lagging, later, row.id).restored.days[0].visits[0].name, 'Market');
  const paid = addExpense(later, later.days[0].dayId, { amountMinor: 500, description: 'Lunch' });
  const unchanged = save(later, paid, lagging);
  assert.deepEqual(listItineraries(unchanged), [row]);
  const newest = editVisit(paid, id(before), { name: 'Newest' });
  const saved = save(paid, newest, unchanged);
  const versions = listItineraries(saved);
  assert.deepEqual(versions.map(item => item.revision), [3, 1]);
  assert.deepEqual(versions[1], row);
  assert.ok(versions[0].at >= row.at);
  assert.equal(review(saved, newest, row.id).restored.days[0].visits[0].name, 'Market');
  assert.deepEqual(listItineraries({ ...saved, now: () => base + 30 * 86400000 }), []);
  assert.deepEqual(listItineraries({ ...first, now: () => base - 300001 }), []);
});

test('invalid rows are discarded individually without losing good versions on a later write', () => {
  let current = initial(), scope = context;
  for (let i = 0; i < 5; i++) {
    const next = editVisit(current, id(current), { name: 'Market ' + i });
    scope = save(current, next, scope);
    current = next;
  }
  const rows = JSON.parse(scope.itineraries);
  const valid = listItineraries(scope);
  for (const invalid of [null, { ...rows[1], private: true }, 1, [], { ...rows[1], id: 'damaged' }]) {
    const values = [rows[0], invalid, rows[2]];
    const mixed = { ...scope, itineraries: JSON.stringify(values) };
    assert.deepEqual(listItineraries(mixed), [valid[0], valid[2]]);
    const next = editVisit(current, id(current), { name: 'Market today' });
    const updated = save(current, next, mixed);
    assert.deepEqual(listItineraries(updated).slice(1), [valid[0], valid[2]]);
    assert.equal(review(updated, next, valid[2].id).restored.days[0].visits[0].name, 'Market 1');
    assert.throws(() => review(updated, next, valid[1].id), /changed/);
  }
  const overCount = { ...scope, itineraries: JSON.stringify([null, ...rows]) };
  assert.deepEqual(listItineraries(overCount), valid);
});

test('a historical stop missing both its live visit and place identity is blocked as missing', () => {
  const before = initial();
  const later = editVisit(before, id(before), { name: 'Later' });
  const scope = save(before, later);
  const absent = undoRoute(before);
  absent.revision = later.revision + 1;
  const [row] = JSON.parse(scope.itineraries);
  const source = JSON.parse(inflateRawSync(Buffer.from(row.data, 'base64')));
  delete source.days[0][0].placeId;
  row.data = deflateRawSync(JSON.stringify(source)).toString('base64');
  row.id = digest([row.at, row.revision, row.data]);
  const damaged = { ...scope, itineraries: JSON.stringify([row]) };
  assert.deepEqual(review(damaged, absent), { preview: { reason: 'missing' } });
  assert.deepEqual(review(damaged, later), { preview: { reason: 'missing' } });
  // Current writers validate each visit and cannot produce this row.
  const invalid = structuredClone(before);
  delete invalid.days[0].visits[0].placeId;
  assert.throws(() => retainItineraries(context, invalid, later), TypeError);
});

for (const kind of ['fixed', 'confirmed', 'completed']) {
  test('restore permits an unchanged ' + kind + ' stop to shift by one position on its original day', () => {
    const trip = initial();
    const original = addVisit(trip, trip.days[0].dayId, { name: 'Train', time: '14:00', timeZone: 'UTC',
      durationMinutes: 30, fixed: kind === 'fixed' });
    const [market, train] = original.days[0].visits;
    let current = moveVisit(original, market.visitId, original.days[1].dayId);
    const scope = save(original, current);
    current = addExpense(current, current.days[0].dayId, { amountMinor: 200, description: 'Lunch' });
    if (kind === 'completed') current = confirmVisit(current, train.visitId, { actualDate: current.startDate });
    if (kind === 'confirmed') current = saveReservation(current, {
      dayId: current.days[0].dayId, visitId: train.visitId, date: current.startDate, status: 'confirmed',
      time: '14:00', timeZone: 'UTC', attendeeIds: [current.participants[0].id], paymentIds: [], deadline: '',
      providerReference: '', amountMinor: 0, depositMinor: 0, penaltyMinor: 0, feeMinor: 0,
    });
    const { preview, restored } = review(scope, current);
    assert.equal(preview.reason, undefined);
    assert.ok(preview.changes.some(({ before, after }) => before.name === 'Train' && before.day === 1
      && after.day === 1 && before.position === 1 && after.position === 2));
    assert.deepEqual(restored.days[0].visits[1], current.days[0].visits[0]);
    for (const key of ['visitFacts', 'reservations', 'expenses']) assert.deepEqual(restored[key], current[key]);
  });
}

test('missing optional schedule fields and explicit defaults are equivalent, including on completed visits', () => {
  const original = initial();
  const prior = addVisit(original, original.days[0].dayId, { name: 'Tower' });
  const tower = prior.days[0].visits[1];
  for (const field of ['time', 'durationMinutes', 'fixed']) delete tower[field];
  const normalized = structuredClone(prior);
  Object.assign(normalized.days[0].visits[1], { time: '', durationMinutes: null, fixed: false });
  normalized.routeData = mergeData(undefined, { days: [{ dayId: prior.days[0].dayId, timeZone: '' }] });
  assert.deepEqual(listItineraries(save(prior, normalized)), []);
  const moved = moveVisit(normalized, id(prior), prior.days[1].dayId);
  const scope = save(prior, moved);
  const completed = confirmVisit(moved, tower.visitId, { actualDate: prior.startDate });
  const { restored } = review(scope, completed);
  assert.deepEqual(restored.days[0].visits[1], completed.days[0].visits[0]);
  assert.deepEqual(restored.visitFacts, completed.visitFacts);
});

test('itinerary restore compares day settings alone and clears stale endpoint legs while retaining mobility constraints', () => {
  const prior = initial();
  const dayId = prior.days[0].dayId;
  const plan = { startTime: '09:00', origin: 'Pier', returnTo: 'Hotel', returnBy: '18:00',
    timeZone: 'UTC', returnMode: 'walking' };
  prior.routeData = mergeData(undefined, { days: [{ dayId, ...plan }] });
  const next = structuredClone(prior);
  const changed = { origin: 'Plaza', returnTo: 'Port', startTime: '07:00', returnBy: '17:00',
    timeZone: 'Europe/Rome', returnMode: '' };
  next.routeData = mergeData(prior.routeData, {
    days: [{ dayId, ...changed, accessible: true, walkingLimit: 15, pacePercent: 75 }],
    legs: [{ dayId, fromId: null, toId: id(prior), mode: 'walking', minutes: 20 },
      { dayId, fromId: id(prior), toId: null, mode: 'walking', minutes: 30 }],
  });
  const scope = save(prior, next);
  assert.equal(listItineraries(scope).length, 1);
  const { preview, restored } = review(scope, next);
  assert.deepEqual(preview.changes, []);
  assert.deepEqual(preview.dayChanges, [{ day: 1, before: changed, after: plan }]);
  assert.equal(preview.invalidatesDetails, true);
  assert.deepEqual(restored.routeData.days, [{ dayId, ...plan, accessible: true, walkingLimit: 15, pacePercent: 75 }]);
  assert.deepEqual(restored.routeData.legs, []);
  assert.equal(next.routeData.legs.length, 2);
  assert.equal(review(scope, restored).preview.reason, 'current');
});

test('itinerary restore checks changes to inherited times for protected visits and preserves later constraints', () => {
  const initialForTest = initial();
  const before = editVisit(initialForTest, id(initialForTest), { fixed: true }, { confirmed: true });
  const dayId = before.days[0].dayId;
  const current = structuredClone(before);
  current.routeData = mergeData(undefined, { days: [{ dayId, timeZone: 'Europe/Madrid' }] });
  const scope = save(before, current);
  assert.equal(listItineraries(scope).length, 1);
  assert.deepEqual(review(scope, current), { preview: { reason: 'protected' } });
  const mobility = structuredClone(current);
  mobility.routeData.days[0].accessible = true;
  assert.deepEqual(save(current, mobility, scope).itineraries, scope.itineraries);
});

test('historical versions without day settings keep current endpoints and reject unexpected fields', () => {
  const prior = initial();
  const updated = editVisit(prior, id(prior), { name: 'Late market' });
  updated.routeData = mergeData(undefined, { days: [{ dayId: prior.days[0].dayId, origin: 'Canal' }] });
  const scope = save(prior, updated);
  const [row] = JSON.parse(scope.itineraries);
  const source = JSON.parse(inflateRawSync(Buffer.from(row.data, 'base64')));
  const read = saved => {
    const data = deflateRawSync(JSON.stringify(saved)).toString('base64');
    const id = digest([row.at, row.revision, data]);
    return review({ ...scope, itineraries: JSON.stringify([{ ...row, data, id }]) }, updated);
  };
  const { rules, ...legacy } = source;
  const { preview, restored } = read(legacy);
  assert.deepEqual(preview.dayChanges, []);
  assert.deepEqual(restored.routeData, updated.routeData);
  assert.equal(restored.days[0].visits[0].name, 'Market');
  assert.throws(() => read({ ...source, rules: [] }), /changed/);
  rules[0].walkingLimit = 5;
  assert.throws(() => read(source), /Unexpected record fields/);
});
