import test from 'node:test';
import assert from 'node:assert/strict';
import { addVisit, createTrip, toBackup } from '../src/domain/trips.mjs';
import { configureRoute } from '../src/domain/routes.mjs';
import { confirmVisit, editVisit } from '../src/domain/visits.mjs';
import { localClock, weatherReport, weatherStops, validateWeather } from '../src/domain/weather.mjs';
import { clearWeather, loadWeather, saveWeather } from '../src/storage/weather.mjs';

const now = Date.parse('2040-08-09T23:30Z');
const reading = {
  period: 'morning', checkedAt: now, feelsLike: 7, wind: 35, rain: 80,
  packed: ['Warm layer', 'Rain shell'], breaks: false, accessible: false, usePreferences: false, children: false,
};

function itinerary() {
  let trip = createTrip({ title: 'Coast', startDate: '2040-08-10', endDate: '2040-08-10' });
  const day = trip.days[0];
  trip = addVisit(trip, day.dayId, { name: 'East', timeZone: 'Asia/Tokyo', time: '10:00' });
  trip = addVisit(trip, day.dayId, { name: 'West', timeZone: 'America/Los_Angeles' });
  return configureRoute(trip, {
    stops: trip.days[0].visits.map((visit, i) => ({ visitId: visit.visitId, latitude: i, longitude: -i })),
  });
}

test('one timestamp maps to each local calendar day independently of device time', () => {
  const trip = itinerary();
  const [east, west] = weatherStops(trip, trip.days[0]);
  assert.equal(localClock(now, east.timeZone), '2040-08-10 08:30');
  assert.equal(localClock(now, west.timeZone), '2040-08-09 16:30');
  assert.equal(east.period, 'morning');
  assert.equal(west.period, '');
  assert.equal(weatherReport(east, reading, {}, now).checkedLocal, '2040-08-10 08:30');
});

test('undated, missing-coordinate, completed or unzoned stops cannot acquire a recommendation', () => {
  const trip = itinerary();
  const [east] = trip.days[0].visits;
  const withoutZone = editVisit(trip, east.visitId, { timeZone: '' });
  assert.deepEqual(weatherStops(withoutZone, trip.days[0]).map(stop => stop.name), ['West']);
  const completed = confirmVisit(trip, east.visitId, { actualDate: trip.startDate });
  assert.deepEqual(weatherStops(completed, trip.days[0]).map(stop => stop.name), ['West']);
  assert.deepEqual(weatherStops({ ...trip, routeData: undefined }, trip.days[0]), []);
  const relative = { ...trip, days: [{ ...trip.days[0], date: '' }] };
  assert.deepEqual(weatherStops(relative, trip.days[0]), []);
  assert.deepEqual(weatherStops(trip, itinerary().days[0]), []);
  assert.throws(() => validateWeather({ ...reading, rain: null }));
  assert.throws(() => validateWeather({ ...reading, wind: -1 }));
  assert.throws(() => validateWeather({ ...reading, rain: 101 }));
  assert.throws(() => validateWeather({ ...reading, packed: ['Unknown'] }));
  assert.throws(() => validateWeather({ ...reading, period: 'unavailable' }));
});

test('clothing and pace update from a fresh entry without changing the itinerary', () => {
  const trip = itinerary();
  const initial = structuredClone(trip);
  const [stop] = weatherStops(trip, trip.days[0]);
  const cold = weatherReport(stop, reading, {}, now);
  assert.deepEqual(cold.wear, ['Warm layer', 'Rain shell']);
  assert.ok(cold.consider.includes('Warm coat'));
  assert.match(cold.pace, /break/);
  const warm = weatherReport(stop, { ...reading, feelsLike: 25, rain: 0, wind: 5 }, {}, now);
  assert.ok(warm.consider.includes('Light top'));
  assert.deepEqual(warm.wear, []);
  assert.notEqual(cold.pace, warm.pace);
  assert.deepEqual(trip, initial);
});

test('old entries, a different time period or an invalid clock disable advice', () => {
  const trip = itinerary();
  const [stop] = weatherStops(trip, trip.days[0]);
  for (const changes of [
    { checkedAt: now - 6 * 3600000 }, { checkedAt: now + 1 }, { period: 'evening' },
  ]) {
    const report = weatherReport(stop, { ...reading, ...changes }, {}, now);
    assert.equal(report.fresh, false);
    assert.equal(report.pace, undefined);
  }
});

test('trip preferences and child-specific advice require separate consent', () => {
  const trip = itinerary();
  const [stop] = weatherStops(trip, trip.days[0]);
  const choices = {
    familySuggestions: true, accessibility: 'Step-free', weatherComfort: 'Cool',
    restWindows: 'Lunch break', language: 'Spanish',
  };
  const noContext = weatherReport(stop, reading, choices, now);
  assert.doesNotMatch(JSON.stringify(noContext), /Step-free|Lunch break|Spanish|child/i);
  const context = { ...reading, usePreferences: true };
  const adults = weatherReport(stop, context, choices, now);
  assert.match(JSON.stringify(adults), /Step-free/);
  assert.doesNotMatch(JSON.stringify(adults), /Spanish|child/i);
  const children = { ...context, children: true };
  assert.doesNotMatch(JSON.stringify(weatherReport(stop, children, {}, now)), /child/i);
  assert.match(JSON.stringify(weatherReport(stop, children, choices, now)), /child/i);
  assert.doesNotMatch(JSON.stringify(weatherReport(stop, children, { ...choices, ageRanges: 'Adults only' }, now)), /child/i);
});

test('the local cache never follows a stop to different coordinates, dates, time zones or trips', () => {
  const records = new Map();
  const storage = {
    getItem: key => records.get(key) ?? null, setItem: (key, value) => records.set(key, value),
    removeItem: key => records.delete(key),
  };
  const trip = itinerary();
  const [east, west] = weatherStops(trip, trip.days[0]);
  const before = toBackup(trip);
  saveWeather(east, reading, storage, 'planner');
  assert.deepEqual(loadWeather(east, storage, 'planner'), reading);
  assert.equal(loadWeather(west, storage, 'planner'), null);
  for (const change of [{ latitude: 1 }, { longitude: 2 }, { date: '2040-08-11' }, { timeZone: 'UTC' },
    { tripId: 'other' }, { dayId: 'different' }, { period: 'afternoon' }]) {
    assert.equal(loadWeather({ ...east, ...change }, storage, 'planner'), null);
  }
  assert.deepEqual(toBackup(trip), before);
  clearWeather(trip.tripId, storage, 'planner');
  assert.equal(loadWeather(east, storage, 'planner'), null);
});
