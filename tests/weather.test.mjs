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

test('weather guidance reports only missing inputs and unsupported zones on upcoming stops', async () => {
  const { weatherAvailability } = await import('../src/domain/weather.mjs');
  const trip = itinerary();
  const [day] = trip.days;
  const [east, west] = day.visits;
  const inspect = () => weatherAvailability(trip, day);
  assert.deepEqual(inspect().stops, weatherStops(trip, day));
  assert.deepEqual(inspect().issues, []);
  east.timeZone = 'Invalid/Zone';
  assert.deepEqual(inspect().issues, ['unsupportedZone']);
  assert.deepEqual(inspect().stops.map(stop => stop.name), ['West']);
  west.timeZone = '';
  trip.routeData.stops = [];
  day.date = '';
  assert.deepEqual(inspect().issues.sort(), ['coordinates', 'date', 'unsupportedZone', 'zone']);
  trip.visitFacts = [{ visitId: east.visitId }];
  assert.deepEqual(inspect().issues.sort(), ['coordinates', 'date', 'zone']);
  trip.visitFacts.push({ visitId: west.visitId });
  assert.deepEqual(inspect(), { stops: [], issues: ['completed'] });
  assert.deepEqual(weatherAvailability(trip, null), { stops: [], issues: [] });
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

const providerClock = Date.parse('2040-08-09T23:30Z');
function forecastStop(changes = {}) {
  return { tripId: 'trip', dayId: 'day', visitId: 'east', name: 'Private stop', city: 'Private city',
    latitude: 35.678912, longitude: 139.321057, date: '2040-08-10', timeZone: 'Asia/Tokyo',
    time: '10:10', period: 'morning', ...changes };
}

function forecastPayload(epoch = Date.parse('2040-08-10T01:00Z') / 1000) {
  return { utc_offset_seconds: 0,
    hourly_units: { time: 'unixtime', apparent_temperature: '°C', wind_speed_10m: 'km/h', precipitation_probability: '%' },
    hourly: { time: [epoch], apparent_temperature: [8], wind_speed_10m: [35], precipitation_probability: [70] } };
}

test('forecast advice uses only saved choices and keeps the sample and private settings separate', async () => {
  const { forecastEntry, forecastTarget } = await import('../src/domain/weather.mjs');
  const stop = forecastStop();
  const payload = forecastPayload();
  payload.hourly.wind_speed_10m = [5];
  payload.hourly.precipitation_probability = [10];
  const sample = forecastEntry(payload, forecastTarget(stop, now), now);
  const saved = { ...reading, period: 'evening', checkedAt: now - 12 * 3600000, feelsLike: 33,
    packed: ['Warm layer', 'Rain shell'], accessible: true, breaks: true, children: true };
  const prefs = { restWindows: 'Private lunch', familySuggestions: true };
  const before = structuredClone({ sample, saved, prefs });
  const report = weatherReport(stop, sample, prefs, now, saved);
  assert.equal(report.fresh, true);
  assert.deepEqual(report.wear, ['Warm layer']);
  assert.deepEqual(report.consider, ['Warm coat']);
  assert.match(report.pace, /slower/);
  assert.deepEqual(report.reminders, ['Check step-free access and seating at each break.']);
  const opted = { ...saved, usePreferences: true, accessible: false, breaks: false };
  const withContext = weatherReport(stop, sample, prefs, now, opted);
  assert.match(withContext.pace, /slower/);
  assert.deepEqual(withContext.reminders, ['Bring a spare layer for children.', 'Rest · Private lunch']);
  assert.deepEqual(weatherReport(stop, sample, prefs, now, { ...opted, children: false }).reminders, ['Rest · Private lunch']);
  assert.deepEqual(weatherReport(stop, sample, prefs, now).reminders, []);
  assert.equal(weatherReport(stop, sample, prefs, Date.parse('2040-08-10T03:00Z'), opted).fresh, false);
  assert.deepEqual({ sample, saved, prefs }, before);
});

test('opt-in forecast uses one rounded stop and one UTC hour in the active date range', async () => {
  const { forecastTarget } = await import('../src/domain/weather.mjs');
  const target = forecastTarget(forecastStop(), providerClock);
  assert.deepEqual(target, { latitude: '35.68', longitude: '139.32', utc: '2040-08-10T01:00',
    local: '2040-08-10 10:00', epoch: Date.parse('2040-08-10T01:00Z') / 1000 });
  for (const invalid of [{ latitude: undefined }, { latitude: NaN }, { longitude: 181 },
    { date: '' }, { date: '2040-08-29' }, { date: '2040-02-30' }, { date: '2040-08-09' },
    { timeZone: '' }, { timeZone: 'Invalid/Zone' }, { time: '25:00' }]) {
    assert.equal(forecastTarget(forecastStop(invalid), providerClock), null);
  }
  const zero = forecastTarget(forecastStop({ latitude: 0, longitude: 0, time: '', period: '' }), providerClock);
  assert.equal(zero.local, '2040-08-10 12:00');
  assert.equal(zero.latitude, '0.00');
  assert.equal(zero.longitude, '0.00');
});

test('forecast hour selection rejects ambiguous clocks and keeps fractional zones on the requested day', async () => {
  const { forecastTarget } = await import('../src/domain/weather.mjs');
  const visit = (date, time) => forecastStop({ date, time, timeZone: 'Europe/Paris', period: 'overnight' });
  const spring = Date.parse('2026-03-28T00:00Z');
  assert.equal(forecastTarget(visit('2026-03-29', '02:15'), spring), null);
  assert.equal(forecastTarget(visit('2026-03-29', '03:15'), spring).utc, '2026-03-29T01:00');
  assert.equal(forecastTarget(visit('2026-10-25', '02:15'), Date.parse('2026-10-24T00:00Z')), null);
  const half = forecastStop({ timeZone: 'Asia/Kolkata', time: '00:05', period: 'overnight' });
  assert.equal(forecastTarget(half, Date.parse('2040-08-09T08:00Z')).local, '2040-08-10 00:30');
});

test('forecast consent is one-use, tied to a single visit and never includes private trip details', async () => {
  const { forecastSession } = await import('../src/storage/weather.mjs');
  let now = providerClock;
  const sent = [];
  const session = forecastSession(async (url, options) => {
    sent.push({ url: new URL(url), options });
    return Response.json(forecastPayload());
  }, () => now);
  const stop = forecastStop();
  assert.equal(session.read(stop), null);
  assert.equal(await session.send(stop), 'denied');
  const token = session.review(stop);
  assert.equal(await session.send({ ...stop, visitId: 'other' }, token), 'denied');
  assert.equal(await session.send(stop, token), 'denied');
  assert.equal(sent.length, 0);
  const allowed = session.review(stop);
  assert.equal(await session.send(stop, allowed), 'fresh');
  assert.equal(await session.send(stop, allowed), 'denied');
  assert.equal(sent.length, 1);
  const [{ url, options }] = sent;
  assert.equal(url.origin + url.pathname, 'https://api.open-meteo.com/v1/forecast');
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    latitude: '35.68', longitude: '139.32',
    hourly: 'apparent_temperature,wind_speed_10m,precipitation_probability',
    start_hour: '2040-08-10T01:00', end_hour: '2040-08-10T01:00', timeformat: 'unixtime',
  });
  assert.equal(options.credentials, 'omit');
  assert.equal(options.referrerPolicy, 'no-referrer');
  assert.equal(options.redirect, 'error');
  assert.equal(options.cache, 'no-store');
  assert.equal(options.body, undefined);
  assert.equal(options.headers, undefined);
  const record = session.read(stop);
  assert.equal(record.age, 0);
  assert.deepEqual(weatherReport(stop, record.entry, {}, now).consider, ['Warm layer', 'Warm coat', 'Rain shell']);
  for (const changes of [{ tripId: 'foreign' }, { dayId: 'other' }, { visitId: 'other' }, { time: '10:11' },
    { date: '2040-08-11' }, { timeZone: 'UTC' }, { latitude: 35.678913 }, { longitude: 0 },
    { name: 'Another stop' }, { city: 'Another city' }, { period: 'evening' }]) {
    assert.equal(session.read({ ...stop, ...changes }), null);
  }
  now += 15 * 60000;
  assert.equal(session.read(stop).age, 15);
  assert.equal(session.review(stop), null);
  now += 45 * 60000;
  assert.equal(session.read(stop).state, 'stale');
  assert.equal(session.read(stop).entry, undefined);
  assert.equal(sent.length, 1);
  session.forget();
  assert.equal(session.read(stop), null);
});

test('reject unexpected units, times, offsets and malformed provider data without persisting it', async () => {
  const { forecastSession } = await import('../src/storage/weather.mjs');
  const stop = forecastStop();
  for (const mutate of [
    body => { body.utc_offset_seconds = 3600; },
    body => { body.hourly_units.apparent_temperature = '°F'; },
    body => { body.hourly_units.wind_speed_10m = 'm/s'; },
    body => { body.hourly_units.time = 'iso8601'; },
    body => { body.hourly_units.precipitation_probability = 'mm'; },
    body => { body.hourly.time[0]++; },
    body => { body.hourly.time.push(1); },
    body => { body.hourly.apparent_temperature = [null]; },
    body => { body.hourly.wind_speed_10m = [-5]; },
    body => { body.hourly.precipitation_probability = [101]; },
    body => { body.hourly = null; },
  ]) {
    const body = forecastPayload();
    mutate(body);
    const session = forecastSession(async () => Response.json(body), () => providerClock);
    assert.equal(await session.send(stop, session.review(stop)), 'failed');
    assert.equal(session.read(stop), null);
  }
});

test('rate limits, provider failures, timeout and revocation leave manual weather available', async () => {
  const { forecastSession } = await import('../src/storage/weather.mjs');
  const stop = forecastStop();
  const records = new Map();
  const storage = { getItem: key => records.get(key) ?? null, setItem: (key, value) => records.set(key, value) };
  saveWeather(stop, reading, storage, 'planner');
  let now = providerClock, calls = 0;
  const session = forecastSession(async () => {
    calls++;
    return new Response(null, { status: 429, headers: { 'Retry-After': '120' } });
  }, () => now);
  assert.equal(await session.send(stop, session.review(stop)), 'limited');
  assert.equal(session.review(stop), null);
  assert.equal(calls, 1);
  now += 120000;
  assert.ok(session.review(stop));
  const timeout = forecastSession(async () => new Promise(() => {}), () => now, 5);
  assert.equal(await timeout.send(stop, timeout.review(stop)), 'timeout');
  for (const network of [async () => { throw new TypeError('Offline'); },
    async () => new Response('', { status: 503 }), async () => new Response('untrusted html')]) {
    const broken = forecastSession(network, () => now);
    assert.equal(await broken.send(stop, broken.review(stop)), 'failed');
    assert.equal(broken.read(stop), null);
  }
  const delayed = Promise.withResolvers();
  let signal;
  const flight = forecastSession(async (_, options) => { signal = options.signal; return delayed.promise; }, () => now);
  const request = flight.send(stop, flight.review(stop));
  assert.equal(await flight.send(stop, flight.review(stop)), 'denied');
  flight.forget();
  assert.equal(signal.aborted, true);
  delayed.resolve(Response.json(forecastPayload()));
  assert.equal(await request, 'revoked');
  assert.equal(flight.read(stop), null);
  assert.deepEqual(loadWeather(stop, storage, 'planner'), reading);
  assert.equal(records.size, 1);
});

test('a hidden retry header applies a fifteen-minute page-wide wait without retaining consent or a location', async () => {
  const { forecastSession } = await import('../src/storage/weather.mjs');
  let now = providerClock + 180000;
  const stop = forecastStop();
  const initial = forecastSession(async () => new Response(null, { status: 429 }), () => now);
  assert.equal(await initial.send(stop, initial.review(stop)), 'limited');
  initial.forget();
  const replacement = forecastSession(() => assert.fail('No automatic retry'), () => now);
  assert.equal(replacement.read(stop), null);
  now += 14 * 60000;
  assert.equal(replacement.review(stop), null);
  assert.equal(initial.review(stop), null);
  now += 60000;
  assert.ok(replacement.review(stop));
});

test('rain planning keeps valid manual priority and recovers from a damaged record with only the open forecast', async () => {
  const { planningEntry } = await import('../src/storage/weather.mjs');
  const stop = forecastStop();
  let data;
  const storage = { getItem: () => data, setItem: (_, value) => { data = value; } };
  const manual = target => loadWeather(target, storage, 'planner');
  const online = { stop, source: 'online', entry: reading };
  const forecast = target => {
    assert.equal(target, stop);
    return online;
  };
  for (const entry of [{ ...reading, rain: 5 }, { ...reading, checkedAt: 0 }]) {
    saveWeather(stop, entry, storage, 'planner');
    assert.deepEqual(planningEntry(stop, manual, () => assert.fail('A manual override exists')),
      { stop, entry, source: 'manual' });
  }
  const [valid] = JSON.parse(data);
  for (const raw of ['broken', JSON.stringify([{ ...valid, entry: { ...valid.entry, rain: 101 } }])]) {
    data = raw;
    assert.equal(planningEntry(stop, manual, forecast), online);
    assert.throws(() => planningEntry(stop, manual), /Saved weather is unavailable/);
    assert.throws(() => planningEntry(stop, manual, () => null), /Saved weather is unavailable/);
    assert.equal(data, raw);
  }
  data = '[]';
  assert.equal(planningEntry(stop, manual), null);
  assert.equal(planningEntry(stop, manual, forecast), online);
  assert.throws(() => planningEntry(stop, manual, () => { throw new Error('Forecast read failed'); }), /Forecast read failed/);
});

test('weather cooldown accepts only whole seconds or an exact HTTP date, with a conservative wait for malformed dates', async () => {
  const { forecastSession } = await import('../src/storage/weather.mjs');
  const stop = forecastStop({ date: '2040-08-11' });
  let now = providerClock + 3600000;
  const minute = 60000;
  for (const [header, wait] of [
    ['1.5', 15], ['-1', 15], ['2040-08-10', 15], ['Wed, 31 Feb 2021 01:02:03 GMT', 15],
    ['Mon, 10 Aug 2040 00:00:00 GMT', 15], ['600 seconds', 15], ['0', 1], ['120', 2],
    [() => new Date(now - minute).toUTCString(), 1], [() => new Date(now + 21 * minute).toUTCString(), 21],
  ]) {
    const value = typeof header === 'function' ? header() : header;
    const session = forecastSession(async () =>
      new Response(null, { status: 429, headers: { 'Retry-After': value } }), () => now);
    assert.equal(await session.send(stop, session.review(stop)), 'limited', value);
    now += wait * minute - 1;
    assert.equal(session.limited(), true, value);
    assert.equal(session.review(stop), null, value);
    now++;
    assert.equal(session.limited(), false, value);
    assert.ok(session.review(stop), value);
  }
});
