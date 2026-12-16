import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addExpense, addVisit, createTrip, fromBackup, parseAmount, toBackup, updateTrip, validateTrip,
} from '../src/domain/trips.mjs';

const itinerary = {
  destinations: ['Port', 'Bay'], startDate: '2032-02-25', endDate: '2032-03-16',
  participants: ['A', ''], currency: 'EUR', budgetMinor: 30000,
};

test('a title-only idea has no assumed dates, currency, budget or locations', () => {
  const idea = createTrip({ title: '  Maybe  ' });
  assert.equal(idea.title, 'Maybe');
  assert.deepEqual(idea.days, []);
  assert.deepEqual(idea.destinations, []);
  assert.equal(idea.startDate, '');
  assert.equal(idea.endDate, '');
  assert.equal(idea.currency, '');
  assert.equal(idea.budgetMinor, null);
  assert.equal(idea.participants.length, 1);
  assert.equal(idea.participants[0].name, '');
  assert.throws(() => createTrip({ title: ' ' }));
  const planned = updateTrip(idea, itinerary);
  assert.equal(planned.title, 'Maybe');
  assert.equal(planned.tripId, idea.tripId);
  assert.deepEqual(idea.days, []);
});

test('calendar dates are inclusive across leap and daylight-saving boundaries', () => {
  const trip = createTrip(itinerary);
  assert.ok(trip.title.includes('Port'));
  assert.equal(trip.days.length, 21);
  assert.equal(trip.days[4].date, '2032-02-29');
  assert.equal(trip.days[15].date, '2032-03-11');
  assert.equal(new Set(trip.days.map(d => d.dayId)).size, 21);
  const weekend = updateTrip(trip, { startDate: '2032-03-13', endDate: '2032-03-15' });
  assert.deepEqual(weekend.days.map(d => d.date), ['2032-03-13', '2032-03-14', '2032-03-15']);
  assert.equal(weekend.days[0].dayId, trip.days[0].dayId);
  assert.equal(updateTrip(weekend, { endDate: weekend.startDate }).days.length, 1);
  for (const startDate of ['', '2032-03-17', '2032-02-30', '2031-02-29', 'bad']) {
    assert.throws(() => createTrip({ ...itinerary, startDate }));
  }
});

test('repeat visits can share a place but never a visit ID, with time zones per stop', () => {
  const origin = createTrip(itinerary);
  const dayId = origin.days[2].dayId;
  const route = addVisit(origin, dayId, { name: 'Market', location: 'Pier', city: 'Port', timeZone: 'Asia/Tokyo', mode: 'glider' });
  const first = route.days[2].visits[0];
  assert.equal(first.mode, 'glider');
  assert.equal(first.city, 'Port');
  assert.notEqual(first.visitId, first.placeId);
  const next = addVisit(route, dayId, { name: 'Market', placeId: first.placeId, timeZone: 'Europe/Paris' });
  assert.equal(next.days[2].visits[1].city, '');
  assert.equal(next.days[2].visits[1].placeId, first.placeId);
  assert.notEqual(next.days[2].visits[1].visitId, first.visitId);
  assert.equal(next.days[2].visits[0].timeZone, 'Asia/Tokyo');
  assert.equal(next.days[2].visits[1].timeZone, 'Europe/Paris');
  assert.equal(next.routeRevision, origin.routeRevision + 2);
  assert.notEqual(next.currentVersionId, route.currentVersionId);
  assert.equal(next.factsRevision, origin.factsRevision);
  assert.deepEqual(origin.days[2].visits, []);
  assert.throws(() => updateTrip(next, { endDate: next.days[1].date }), /shorten/i);
  assert.throws(() => addVisit(next, dayId, { name: 'Invalid', timeZone: 'Invalid/Zone' }));
  assert.throws(() => addVisit(next, 'other', { name: 'Unknown day' }));
});

test('exact minor units reflect currency precision and reject guesses or unsafe values', () => {
  assert.equal(parseAmount('10.03', 'EUR'), 1003);
  assert.equal(parseAmount('0', 'JPY'), 0);
  assert.equal(parseAmount('1.5', 'KWD'), 1500);
  assert.equal(parseAmount('90071992547409.91', 'USD'), Number.MAX_SAFE_INTEGER);
  for (const amount of ['1.123', '-1', '', '1e5', 'NaN', '90071992547409.92']) {
    assert.throws(() => parseAmount(amount, 'EUR'));
  }
  assert.throws(() => parseAmount('1.5', 'JPY'));
  assert.throws(() => parseAmount('10', ''));
  assert.throws(() => createTrip({ title: 'No currency', budgetMinor: 0 }));
});

function paidTrip() {
  const trip = createTrip(itinerary);
  const dayId = trip.days[15].dayId;
  return addExpense(addVisit(trip, trip.days[0].dayId, { name: 'Market' }), dayId, {
    description: 'Fare', amountMinor: 380, payerId: trip.participants[1].id, budgetOwnerId: trip.participants[0].id,
  });
}

test('day 16 expense keeps payer, budget owner and payment date apart from the route', () => {
  const trip = paidTrip();
  const item = trip.expenses[0];
  assert.equal(item.dayId, trip.days[15].dayId);
  assert.equal(item.date, '2032-03-11');
  assert.equal(item.payerId, trip.participants[1].id);
  assert.equal(item.budgetOwnerId, trip.participants[0].id);
  assert.equal(trip.routeRevision, 1);
  assert.throws(() => updateTrip(trip, { endDate: trip.days[14].date }), /shorten/i);
  assert.throws(() => updateTrip(trip, { currency: 'JPY' }));
  assert.throws(() => updateTrip(trip, { participants: ['A'] }));
  const moved = updateTrip(trip, { startDate: '2032-02-26' });
  assert.equal(moved.days[15].dayId, item.dayId);
  assert.equal(moved.expenses[0].date, '2032-03-11');
  assert.equal(moved.days[15].date, '2032-03-12');
});

test('a versioned backup preserves the entire trip and never aliases the original', () => {
  const trip = paidTrip();
  const envelope = toBackup(trip);
  assert.deepEqual(Object.keys(envelope).sort(), ['kind', 'schemaVersion', 'trip']);
  assert.equal(envelope.kind, 'trip-backup');
  assert.equal(envelope.schemaVersion, 1);
  assert.deepEqual(fromBackup(JSON.parse(JSON.stringify(envelope))), trip);
  const restored = fromBackup(envelope);
  restored.expenses[0].amountMinor = 1;
  assert.equal(envelope.trip.expenses[0].amountMinor, 380);
  envelope.trip.days[0].visits.length = 0;
  assert.equal(trip.days[0].visits.length, 1);
});

test('unknown fields, broken references, duplicate keys and invalid values fail closed', () => {
  const trip = paidTrip();
  const valid = toBackup(trip);
  for (const patch of [{ schemaVersion: 2 }, { kind: 'template' }, { profile: {} }]) {
    assert.throws(() => fromBackup({ ...valid, ...patch }));
  }
  for (const mutate of [
    t => { t.profile = {}; }, t => { delete t.revision; }, t => { t.routeRevision = -1; },
    t => { t.tripId = '__proto__'; }, t => { t.days.pop(); }, t => { t.days[2].offset = 8; },
    t => { t.days[0].date = '2032-02-30'; }, t => { t.days[2].dayId = t.days[1].dayId; },
    t => { t.days[1].visits.push(t.days[0].visits[0]); }, t => { t.days[0].visits[0].placeId = t.days[0].visits[0].visitId; },
    t => { t.days[0].visits[0].city = 3; },
    t => { t.days[0].visits[0].notes = 'unsupported'; }, t => { t.participants[1].id = t.participants[0].id; },
    t => { t.currency = ''; }, t => { t.expenses[0].budgetOwnerId = 'unknown'; },
    t => { t.expenses[0].payerId = 'unknown'; }, t => { t.expenses[0].dayId = t.tripId; },
    t => { t.expenses[0].amountMinor = 0.5; }, t => { t.expenses[0].amountMinor = 0; },
    t => { t.expenses.push(t.expenses[0]); }, t => { t.expenses[0].date = 'yesterday'; },
  ]) {
    const invalid = structuredClone(trip);
    mutate(invalid);
    assert.throws(() => validateTrip(invalid));
    assert.throws(() => fromBackup({ ...valid, trip: invalid }));
  }
});
