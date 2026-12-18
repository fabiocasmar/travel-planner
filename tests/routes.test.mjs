import assert from 'node:assert/strict';
import test from 'node:test';
import { addVisit, createTrip, fromBackup, toBackup } from '../src/domain/trips.mjs';
import { confirmVisit, editVisit, postponeVisit } from '../src/domain/visits.mjs';
import {
  applyOrder, configureRoute, previewInsertion, routeLegs, saveMeal, suggestOrder, validateRoute,
} from '../src/domain/routes.mjs';

function fixture() {
  let trip = createTrip({ title: 'Day out', startDate: '2030-06-05', endDate: '2030-06-06', currency: 'EUR' });
  const [day, next] = trip.days;
  const add = (name, options) => {
    trip = addVisit(trip, day.dayId, { name, mode: 'walking', durationMinutes: 20, estimateMinor: 0, ...options });
    return trip.days[0].visits.at(-1).visitId;
  };
  const museum = add('Museum', { time: '11:00', fixed: true });
  const book = add('Bookshop');
  trip = postponeVisit(trip, book);
  const leg = (fromId, toId, minutes, estimateMinor = 0) => ({
    dayId: day.dayId, fromId, toId, mode: 'walking', minutes, estimateMinor,
  });
  trip = configureRoute(trip, {
    days: [{ dayId: day.dayId, startTime: '09:45', timeZone: 'Europe/Paris', origin: 'Café' }],
    stops: [{ visitId: book, opens: '09:00', closes: '18:00' }, { visitId: museum, bufferMinutes: 33 }],
    legs: [leg(null, museum, 12, 100), leg(null, book, 8, 100), leg(book, museum, 9, 200)],
  });
  return { day: trip.days[0], next, trip, museum, book, leg };
}

test('DayShift replaces the directed leg, includes rest once and preserves the original plan', () => {
  const { trip, day, book, museum } = fixture();
  const before = structuredClone(trip);
  const preview = previewInsertion(trip, day, book, 0);
  assert.equal(preview.status, 'verified');
  assert.equal(preview.extraWalkingMinutes, 5);
  assert.equal(preview.extraTravelMinutes, 5);
  assert.equal(preview.extraElapsedMinutes, 25);
  assert.equal(preview.slackMinutes, 5);
  assert.equal(preview.costDeltaMinor, 200);
  assert.deepEqual(preview.legs.map(leg => leg.toId), [book, museum]);
  assert.equal(preview.timeline[1].arrival, '10:22');
  assert.deepEqual(trip, before);
  const rest = configureRoute(trip, { stops: [{ visitId: book, breakMinutes: 10 }] });
  const delayed = previewInsertion(rest, day, book, 0);
  assert.equal(delayed.slackMinutes, -5);
  assert.equal(delayed.extraElapsedMinutes, 35);
  assert.equal(delayed.status, 'blocked');
  const tight = previewInsertion(rest, day, book, 0, { startTime: '09:40' });
  assert.equal(tight.tight, true);
  assert.equal(tight.slackMinutes, 0);
  assert.equal(tight.status, 'verified');
  const late = previewInsertion(trip, day, book, 0, { now: '09:51' });
  assert.equal(late.slackMinutes, -1);
  assert.equal(late.status, 'blocked');
});

test('a changed deadline can turn the longer alternative into a verified slot', () => {
  let { trip, day, book, museum, leg } = fixture();
  trip.days[0].visits[0].time = '11:30';
  trip = configureRoute(trip, {
    days: [{ dayId: day.dayId, startTime: '11:00' }],
    stops: [{ visitId: museum, bufferMinutes: 0 }],
    legs: [leg(null, museum, 10), leg(null, book, 12), leg(book, museum, 12)],
  });
  const late = previewInsertion(trip, day, book, 0);
  assert.equal(late.extraWalkingMinutes, 14);
  assert.equal(late.slackMinutes, -14);
  assert.equal(late.status, 'blocked');
  trip.days[0].visits[0].time = '11:50';
  assert.equal(previewInsertion(trip, day, book, 0).slackMinutes, 6);
});

test('opening waits, pace, accessibility, daily limit and return legs are checked downstream', () => {
  const { trip, day, book, museum, leg } = fixture();
  const patch = input => previewInsertion(configureRoute(trip, input), day, book, 0);
  const settings = values => ({ days: [{ dayId: day.dayId, ...values }] });
  const stops = values => ({ stops: [{ visitId: book, ...values }] });
  assert.equal(patch(stops({ opens: '09:57' })).extraElapsedMinutes, 29);
  assert.equal(patch(stops({ closes: '10:12' })).status, 'blocked');
  assert.equal(patch(settings({ walkingLimit: 16 })).status, 'blocked');
  assert.equal(patch(settings({ pacePercent: 150 })).status, 'blocked');
  assert.equal(patch(settings({ accessible: true })).status, 'unverified');
  assert.equal(patch({ ...settings({ accessible: true }), ...stops({ accessible: false }) }).status, 'blocked');
  const home = { ...settings({ returnTo: 'Hotel', returnMode: 'walking', returnBy: '11:30' }), legs: [leg(museum, null, 11)] };
  assert.equal(patch(home).status, 'blocked');
  home.legs[0].minutes = 10;
  assert.equal(patch(home).status, 'verified');
  assert.equal(patch(home).tight, true);
});

test('missing or reverse-only transfers and nearby pins stay unverified, never free', () => {
  const { trip, day, book, museum, next, leg } = fixture();
  assert.deepEqual(routeLegs(trip, next), []);
  assert.equal(validateRoute(trip, next).timeline.length, 0);
  const changed = configureRoute(trip, {
    stops: [{ visitId: book, latitude: 1, longitude: 1 }, { visitId: museum, latitude: 1, longitude: 1 }],
    legs: [leg(museum, book, 1)],
  });
  changed.routeData.legs = changed.routeData.legs.filter(item => item.fromId !== book);
  const result = previewInsertion(changed, day, book, 0);
  assert.equal(result.status, 'unverified');
  assert.equal(result.extraTravelMinutes, null);
  assert.equal(result.costDeltaMinor, null);
  assert.equal(result.slackMinutes, null);
  assert.match(result.missing.join(' '), /travel/i);
  const unknown = configureRoute(trip, { stops: [{ visitId: book, opens: '', closes: '' }] });
  assert.equal(previewInsertion(unknown, day, book, 0).status, 'unverified');
  const undated = structuredClone(trip);
  undated.days[0].date = '';
  assert.equal(validateRoute(undated, undated.days[0]).status, 'unverified');
});

test('explicit order beats storage order, duplicate or foreign IDs and completed insertions are refused', () => {
  const { trip, day, book, museum } = fixture();
  const order = [book, museum];
  const original = previewInsertion(trip, day, book, 0);
  const shuffled = structuredClone(trip);
  shuffled.routeData.legs.reverse();
  shuffled.routeData.stops.reverse();
  assert.deepEqual(previewInsertion(shuffled, day, book, 0), original);
  assert.deepEqual(routeLegs(trip, day, order).map(l => l.legId), original.legs.map(l => l.legId));
  assert.throws(() => validateRoute(trip, day, { order: [museum, museum] }));
  assert.throws(() => validateRoute(trip, day, { order: [] }));
  assert.throws(() => previewInsertion(trip, day, 'missing', 0));
  assert.throws(() => previewInsertion(confirmVisit(trip, book, { actualDate: day.date }), day, book, 0));
  assert.throws(() => fromBackup({ ...toBackup(trip), trip: { ...trip, routeData: { ...trip.routeData, secret: 'bad' } } }));
});

test('meal venue and estimate update one visit, invalidate old travel and never post a payment', () => {
  const { trip, day, museum } = fixture();
  const meal = saveMeal(trip, museum, { name: 'Lunch', location: 'New table', estimateMinor: 1500 }, true);
  const changed = saveMeal(meal, museum, { name: 'Tea', location: 'New spot', estimateMinor: 500 }, true);
  assert.equal(changed.days[0].visits.length, 1);
  assert.equal(changed.days[0].visits[0].visitId, museum);
  assert.equal(changed.days[0].visits[0].estimateMinor, 500);
  assert.equal(changed.routeData.stops.filter(stop => stop.meal).length, 1);
  assert.deepEqual(changed.expenses, []);
  assert.equal(routeLegs(changed, day)[0].minutes, null);
});

test('suggest a feasible shorter walk, preserve fixed stops, and check totals before applying', () => {
  const { trip, day, museum, leg } = fixture();
  let source = addVisit(trip, day.dayId, { name: 'Park', mode: 'walking', durationMinutes: 20, estimateMinor: 0 });
  source = addVisit(source, day.dayId, { name: 'Square', mode: 'walking', durationMinutes: 10, estimateMinor: 0 });
  const [, { visitId: a }, { visitId: b }] = source.days[0].visits;
  source = configureRoute(source, {
    stops: [{ visitId: a, alwaysOpen: true }, { visitId: b, alwaysOpen: true }],
    legs: [leg(museum, a, 12, 200), leg(a, b, 5), leg(museum, b, 4), leg(b, a, 3)],
  });
  const preview = suggestOrder(source, day);
  assert.deepEqual(preview.order, [museum, b, a]);
  assert.equal(preview.extraWalkingMinutes, -10);
  assert.equal(preview.costDeltaMinor, -200);
  assert.equal(source.days[0].visits[1].visitId, a);
  const applied = applyOrder(source, day, preview);
  assert.equal(applied.days[0].visits[1].visitId, b);
  assert.equal(applied.routeRevision, source.routeRevision + 1);
  assert.throws(() => applyOrder(applied, day, preview));
});

test('saved transfers survive schedule edits but changing either endpoint invalidates old times', () => {
  const { trip, day, museum, book } = fixture();
  const renamed = editVisit(trip, museum, { note: 'Use side gate' });
  assert.equal(routeLegs(renamed, day)[0].minutes, 12);
  const changed = editVisit(renamed, museum, { location: 'Other bank' }, { confirmed: true });
  assert.equal(routeLegs(changed, day)[0].minutes, null);
  assert.equal(previewInsertion(changed, day, book, 0).status, 'unverified');
  const moved = configureRoute(trip, { days: [{ dayId: day.dayId, origin: 'Other side' }] });
  assert.equal(routeLegs(moved, day)[0].minutes, null);
  const switched = editVisit(trip, museum, { mode: 'vehicle' });
  assert.equal(routeLegs(switched, day)[0].minutes, null);
  assert.equal(routeLegs(editVisit(switched, museum, { mode: 'walking' }), day)[0].minutes, 12);
});

test('different clocks and a refused transfer do not yield a feasible day', () => {
  const { trip, day, museum } = fixture();
  const ahead = editVisit(trip, museum, { timeZone: 'Asia/Tokyo' }, { confirmed: true });
  assert.equal(validateRoute(ahead, day).status, 'blocked');
  const missing = configureRoute(trip, { days: [{ dayId: day.dayId, returnBy: '17:00' }] });
  assert.equal(validateRoute(missing, day).status, 'unverified');
  const closed = configureRoute(trip, { days: [{ dayId: day.dayId, startTime: '23:59' }] });
  assert.equal(validateRoute(closed, day).status, 'blocked');
});

test('mixed modes separate walking from ride time, and waiting is measured once', () => {
  const { trip, day, book, museum } = fixture();
  const mixed = editVisit(trip, book, { mode: 'transit' });
  const saved = configureRoute(mixed, {
    legs: [{ dayId: day.dayId, fromId: null, toId: book, mode: 'transit', minutes: 11, walkingMinutes: 2 }],
    stops: [{ visitId: book, opens: '09:57' }],
  });
  const result = previewInsertion(saved, day, book, 0);
  assert.equal(result.extraWalkingMinutes, -1);
  assert.equal(result.extraTravelMinutes, 8);
  assert.equal(result.extraElapsedMinutes, 29);
  assert.equal(result.costDeltaMinor, null);
  assert.equal(result.slackMinutes, 1);
  assert.equal(result.timeline[0].waitMinutes, 1);
  assert.equal(result.timeline[1].visitId, museum);
});

test('missing visit duration preserves known travel estimates and incomplete scheduling stays unverified', () => {
  const { trip, day, book } = fixture();
  const incomplete = editVisit(trip, book, { durationMinutes: null });
  const result = previewInsertion(incomplete, day, book, 0);
  assert.equal(result.status, 'unverified');
  assert.equal(result.extraTravelMinutes, 5);
  assert.equal(result.extraElapsedMinutes, null);
  assert.equal(result.slackMinutes, null);
});

test('the clock flags nonexistent and repeated local times on daylight saving changes', () => {
  for (const date of ['2030-03-31', '2030-10-27']) {
    const { trip, day } = fixture();
    trip.days[0].date = date;
    trip.routeData.days[0].startTime = '02:30';
    assert.equal(validateRoute(trip, day).status, 'unverified');
  }
});

test('route diagnostics identify inaccessible stops and transfers and measure overruns without changing the route report', () => {
  const { trip, day, museum, leg } = fixture();
  const delayed = configureRoute(trip, {
    days: [{ dayId: day.dayId, accessible: true, startTime: '10:45', walkingLimit: 10,
      returnTo: 'Hotel', returnBy: '11:25', returnMode: 'walking' }],
    stops: [{ visitId: museum, accessible: false, opens: '09:00', closes: '10:00' }],
    legs: [{ ...leg(null, museum, 12), accessible: false }, leg(museum, null, 11)],
  });
  const issues = [];
  const report = validateRoute(delayed, day, { onBlocker: issue => issues.push(issue) });
  assert.deepEqual(report, validateRoute(delayed, day));
  assert.equal(issues.length, report.blockers.length);
  assert.deepEqual(issues, [
    { kind: 'travelAccess', targets: [null, museum], amount: 1 },
    { kind: 'stopAccess', targets: [museum], amount: 1 },
    { kind: 'late', targets: [museum], amount: 30 },
    { kind: 'closed', targets: [museum], amount: 80 },
    { kind: 'walking', targets: [], amount: 13 },
    { kind: 'lateReturn', targets: [], amount: 6 },
  ]);
  assert.doesNotMatch(JSON.stringify(issues), /Museum|Hotel|Café|10:45/);
});
