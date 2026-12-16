import assert from 'node:assert/strict';
import test from 'node:test';
import { addExpense, addVisit, createTrip, fromBackup, toBackup, updateTrip } from '../src/domain/trips.mjs';
import { confirmVisit, editVisit, pendingVisits, undoRoute } from '../src/domain/visits.mjs';
import { configureRoute, saveMeal, tripLegs } from '../src/domain/routes.mjs';
import { forecast, setCommitment } from '../src/domain/forecast.mjs';

const reload = trip => fromBackup(JSON.parse(JSON.stringify(toBackup(trip))));
const projected = trip => forecast(trip, { legs: tripLegs(trip) });

function dayTrip() {
  const trip = createTrip({ title: 'Coast', startDate: '2032-05-01', endDate: '2032-05-01', currency: 'EUR' });
  return addVisit(trip, trip.days[0].dayId, { name: 'Lunch', location: 'Plaza', mode: 'walking' });
}

function withRoute() {
  const base = dayTrip();
  const { dayId } = base.days[0];
  const stops = addVisit(base, dayId, { name: 'Pier', mode: 'walking', estimateMinor: 0 });
  const [lunch, pier] = stops.days[0].visits.map(visit => visit.visitId);
  const trip = configureRoute(stops, {
    days: [{ dayId, origin: 'Hotel', returnTo: 'Hotel', returnMode: 'walking' }],
    stops: [{ visitId: lunch, opens: '10:00', closes: '14:00', latitude: 12, longitude: 23,
      accessible: true, minimumMinutes: 15, breakMinutes: 10, bufferMinutes: 2 }],
    legs: [
      { dayId, fromId: null, toId: lunch, mode: 'walking', minutes: 10, estimateMinor: 150 },
      { dayId, fromId: lunch, toId: pier, mode: 'walking', minutes: 20, estimateMinor: 250 },
      { dayId, fromId: pier, toId: null, mode: 'walking', minutes: 30, estimateMinor: 0 },
    ],
  });
  return { trip, dayId, lunch };
}

test('venue undo after backup restores opening hours, pins and directed fares alongside later payments', () => {
  const { trip, dayId, lunch } = withRoute();
  const before = editVisit(trip, lunch, { estimateMinor: 1000 });
  const after = saveMeal(before, lunch, { name: 'Brunch', location: 'Café', estimateMinor: 1200 });
  assert.equal(after.routeData.legs.length, 1);
  assert.equal(after.routeData.stops[0].latitude, null);
  assert.equal(projected(after).incomplete, true);
  const paid = addExpense(after, dayId, { plannedItemId: lunch, amountMinor: 500, description: 'Lunch' });
  const restored = undoRoute(reload(paid));
  assert.deepEqual(restored.days, before.days);
  assert.deepEqual(restored.routeData, before.routeData);
  assert.deepEqual(restored.expenses, paid.expenses);
  assert.equal(projected(restored).forecastMinor, 1400);
  assert.equal(projected(restored).paidMinor, 500);
  assert.equal(restored.routeRevision, paid.routeRevision + 1);
  assert.equal(paid.routeData.stops[0].meal, true);
});

test('undoing a meal classification restores the absence of route data', () => {
  const trip = dayTrip();
  const meal = saveMeal(trip, trip.days[0].visits[0].visitId, { estimateMinor: 300 });
  assert.equal(meal.routeData.stops[0].meal, true);
  assert.equal(undoRoute(reload(meal)).routeData, undefined);
});

test('undo of a newly added visit retains a binding commitment and any later completion', () => {
  const trip = dayTrip();
  const { dayId, date, visits } = trip.days[0];
  const itemId = visits[0].visitId;
  const guaranteed = setCommitment(trip, {
    kind: 'visit', itemId, dayId, label: 'Lunch', remainingMinor: 800, released: true,
  });
  const pending = undoRoute(reload(guaranteed));
  assert.deepEqual(pendingVisits(pending), visits);
  assert.equal(projected(pending).committedMinor, 800);
  const paid = addExpense(guaranteed, dayId, { plannedItemId: itemId, amountMinor: 200, description: 'Lunch' });
  const done = confirmVisit(paid, itemId, { actualDate: date, note: 'Finished early' });
  const restored = undoRoute(reload(done));
  assert.deepEqual(restored.days[0].visits, []);
  assert.deepEqual(pendingVisits(restored), []);
  assert.deepEqual(restored.visitFacts, done.visitFacts);
  assert.equal(restored.factsRevision, done.factsRevision);
  assert.deepEqual(restored.expenses, done.expenses);
  assert.equal(projected(restored).committedMinor, 600);
  assert.deepEqual(undoRoute(trip).days[0].visits, []);
  assert.deepEqual(pendingVisits(undoRoute(trip)), []);
});

test('backup validation checks historical route fields, IDs, leg keys and amounts', () => {
  const { trip, lunch } = withRoute();
  const changed = editVisit(trip, lunch, { location: 'Other venue' });
  for (const bad of [
    data => { data.extra = 'unknown'; },
    data => { data.stops[0].extra = 'unknown'; },
    data => { data.stops[0].visitId = 'other'; },
    data => { data.days[0].dayId = 'other'; },
    data => { data.legs[0].toId = 'other'; },
    data => { data.legs.push(data.legs[0]); },
    data => { data.legs[0].estimateMinor = -10; },
  ]) {
    const envelope = toBackup(changed);
    bad(envelope.trip.routeUndo.previousRouteData);
    assert.throws(() => fromBackup(envelope));
  }
  const legacy = toBackup(changed);
  delete legacy.trip.routeUndo.previousRouteData;
  assert.deepEqual(undoRoute(fromBackup(legacy)).days, trip.days);
});

test('a saved fare in the undo record cannot silently switch currencies', () => {
  const base = dayTrip();
  const { dayId, visits } = base.days[0];
  const id = visits[0].visitId;
  const trip = configureRoute(base, { legs: [{ dayId, fromId: null, toId: id, mode: 'walking', estimateMinor: 200 }] });
  const revised = editVisit(trip, id, { location: 'Another venue' });
  assert.equal(revised.routeData.legs.length, 0);
  assert.throws(() => updateTrip(revised, { currency: 'JPY' }), /currency/);
});
