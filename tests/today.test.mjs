import assert from 'node:assert/strict';
import test from 'node:test';
import { addVisit, createTrip } from '../src/domain/trips.mjs';
import { configureRoute, routeLegs } from '../src/domain/routes.mjs';
import { todayPlan, directionsForStop } from '../src/domain/today.mjs';

function tour(date = '2030-03-01') {
  const stops = ['Market', 'Garden', 'Ferry'].map((name, i) => ({
    visitId: 'v' + i, name, time: '0' + (i + 7) + ':00', timeZone: 'Europe/Paris',
    location: i === 2 ? '' : 'Place ' + i, mode: 'walking',
  }));
  return { days: [{ dayId: 'd', date, offset: 0, visits: stops }], visitFacts: [],
    routeData: { days: [{ dayId: 'd', timeZone: 'Europe/Paris', origin: 'Secret hotel' }],
      stops: [{ visitId: 'v1', bufferMinutes: 5 }], legs: [
        { dayId: 'd', fromId: null, toId: 'v0', mode: 'walking', minutes: 10 },
        { dayId: 'd', fromId: 'v0', toId: 'v1', mode: 'walking', minutes: 20 },
      ] },
    currency: 'EUR', expenses: [{ dayId: 'd', amountMinor: 215 }, { dayId: 'other', amountMinor: 700 }] };
}

test('today follows the local calendar, retains a late stop and advances only on completion', () => {
  const trip = tour();
  assert.equal(todayPlan(trip, Date.parse('2030-02-28T22:59Z')).state, 'outside');
  const first = todayPlan(trip, Date.parse('2030-02-28T23:00Z'));
  assert.equal(first.stop.visitId, 'v0');
  assert.equal(first.clock.time, '00:00');
  assert.equal(first.departure.time, '06:50');
  assert.equal(first.paidMinor, 215);
  const late = todayPlan(trip, Date.parse('2030-03-01T06:40Z'));
  assert.equal(late.stop.visitId, 'v0');
  assert.equal(late.minutesUntil, -40);
  trip.visitFacts.push({ visitId: 'v0' });
  const second = todayPlan(trip, Date.parse('2030-03-01T06:40Z'));
  assert.equal(second.stop.name, 'Garden');
  assert.equal(second.departure.time, '07:35');
  assert.equal(second.departure.remaining, -5);
  trip.visitFacts.push({ visitId: 'v1' }, { visitId: 'v2' });
  assert.equal(todayPlan(trip, Date.parse('2030-03-01T22:59Z')).state, 'finished');
  assert.equal(todayPlan(trip, Date.parse('2030-03-01T23:00Z')).state, 'outside');
});

test('departure guidance follows the last recorded stop on this day, even after out-of-order visits', () => {
  const trip = tour(), now = Date.parse('2030-03-01T05:00Z');
  trip.routeData.legs.push({ dayId: 'd', fromId: 'v1', toId: 'v2', mode: 'walking', minutes: 30 });
  trip.days.push({ dayId: 'other', date: '2030-03-02', visits: [{ visitId: 'elsewhere' }] });
  const plan = (...ids) => {
    trip.visitFacts = ids.map(visitId => ({ visitId }));
    const { stop, departure } = todayPlan(trip, now);
    return [stop.visitId, departure?.time ?? null];
  };
  assert.deepEqual(plan('elsewhere'), ['v0', '06:50']);
  assert.deepEqual(plan('v1'), ['v0', null]);
  assert.deepEqual(plan('v1', 'v0'), ['v2', null]);
  assert.deepEqual(plan('v0', 'v1', 'elsewhere'), ['v2', '08:30']);
  assert.deepEqual(plan('v2', 'v0'), ['v1', '07:35']);
});

test('today resolves real elapsed minutes across daylight saving and refuses missing or repeated clocks', () => {
  const spring = tour('2026-03-29');
  const stop = spring.days[0].visits[0];
  stop.time = '03:05';
  const now = Date.parse('2026-03-29T00:50Z');
  assert.equal(todayPlan(spring, now).minutesUntil, 15);
  assert.equal(todayPlan(spring, now).departure.time, '01:55');
  stop.time = '02:30';
  assert.equal(todayPlan(spring, now).problem, 'clock');
  const fall = tour('2026-10-25');
  fall.days[0].visits[0].time = '02:15';
  assert.equal(todayPlan(fall, Date.parse('2026-10-25T01:55Z')).problem, 'clock');
  stop.time = '00:05';
  assert.equal(todayPlan(spring, now).departure.date, '2026-03-28');
});

test('today uses only permitted spending, explicit locations and directed transfer data', () => {
  const now = Date.parse('2030-03-01T05:30Z');
  const trip = tour();
  delete trip.expenses;
  assert.equal(todayPlan(trip, now).paidMinor, undefined);
  const first = trip.days[0].visits[0];
  first.location = 'Plaza & Pier #2';
  const target = new URL(directionsForStop(first));
  assert.equal(target.origin, 'https://www.google.com');
  assert.equal(target.searchParams.get('destination'), first.location);
  assert.equal(target.searchParams.get('travelmode'), 'walking');
  assert.deepEqual([...target.searchParams.keys()].sort(), ['api', 'destination', 'travelmode']);
  assert.equal(directionsForStop(trip.days[0].visits[2]), null);
  first.mode = 'ferry';
  assert.equal(todayPlan(trip, now).departure, null);
  assert.equal(new URL(directionsForStop(first)).searchParams.get('travelmode'), 'transit');
  first.time = '';
  assert.equal(todayPlan(trip, now).problem, 'time');
  first.timeZone = '';
  delete trip.routeData;
  // With no stop or day zone the date comes from the device clock.
  const localNoon = new Date(2030, 2, 1, 12).getTime();
  assert.equal(todayPlan(trip, localNoon).problem, 'zone');
  trip.days[0].date = '';
  assert.equal(todayPlan(trip, now).state, 'undated');
  assert.equal(todayPlan({ days: [] }, now).state, 'undated');
});

test('today honors visible appointment time and does not infer hidden expenses from the offline projection', () => {
  const trip = tour();
  trip.reservations = [{ visitId: 'v0', status: 'confirmed', date: '2030-03-01', time: '09:15',
    timeZone: 'Europe/Paris', providerReference: 'Not for display' }];
  const now = Date.parse('2030-03-01T06:40Z');
  const state = todayPlan(trip, now);
  assert.equal(state.time, '09:15');
  assert.equal(state.minutesUntil, 95);
  assert.doesNotMatch(JSON.stringify(state), /Not for display|Secret hotel/);
  assert.equal(todayPlan({ ...trip, offlineDay: true, expenses: [] }, now).paidMinor, undefined);
  trip.days[0].visits = [];
  assert.equal(todayPlan(trip, now).state, 'open');
});

test('an unsupported zone or damaged offline time never produces a misleading departure', () => {
  const trip = tour();
  const stop = trip.days[0].visits[0];
  const noon = Date.parse('2030-03-01T12:00Z');
  trip.days[0].visits = [stop];
  stop.timeZone = 'Unsupported/Place';
  assert.equal(todayPlan(trip, noon).state, 'unknown');
  stop.timeZone = 'Europe/Paris';
  stop.time = '27:45';
  assert.equal(todayPlan(trip, noon).problem, 'clock');
  assert.equal(todayPlan(trip, noon).departure, null);
  stop.time = 'bad';
  assert.equal(todayPlan(trip, noon).problem, 'clock');
});

test('a multi-zone day can contain a completed stop and a later active stop across midnight', () => {
  const trip = tour();
  trip.days[0].visits[0].timeZone = 'Asia/Tokyo';
  trip.days[0].visits[1].timeZone = 'Europe/London';
  const time = Date.parse('2030-03-01T23:30Z');
  const current = todayPlan(trip, time);
  assert.equal(current.stop.visitId, 'v1');
  assert.equal(current.clock.date, trip.days[0].date);
  assert.equal(current.departure, null, 'The preceding stop has not been visited');
  trip.visitFacts = [{ visitId: 'v1' }];
  assert.equal(todayPlan(trip, time).state, 'finished');
});

test('today matches paced walking and unambiguous directed legs when no mode was selected', () => {
  const trip = tour();
  trip.routeData.days[0].pacePercent = 150;
  const now = Date.parse('2030-03-01T05:00Z');
  const stop = trip.days[0].visits[0];
  assert.equal(todayPlan(trip, now).departure.time, '06:45');
  stop.mode = '';
  assert.equal(todayPlan(trip, now).departure.time, '06:45');
  trip.routeData.legs.push({ dayId: 'd', fromId: null, toId: stop.visitId, mode: 'bus', minutes: 20, walkingMinutes: 5 });
  assert.equal(todayPlan(trip, now).departure, null);
  stop.mode = 'bus';
  assert.equal(todayPlan(trip, now).departure.time, '06:37');
});

test('an unavailable zone on another day cannot hide a current stop or the finished state', () => {
  const trip = tour();
  const earlier = { date: '2030-02-28', dayId: 'old', timeZone: 'Unsupported/Place', visits: [] };
  const later = { date: '2030-03-02', dayId: 'later', visits: [{ visitId: 'f', timeZone: 'Unsupported/Other' }] };
  const now = Date.parse('2030-03-01T12:00Z');
  trip.days.unshift(earlier);
  trip.days.push(later);
  assert.equal(todayPlan(trip, now).stop.name, 'Market');
  earlier.visits.push({ visitId: 'before', timeZone: 'Unsupported/Place' });
  assert.equal(todayPlan(trip, now).stop.name, 'Market');
  trip.visitFacts = trip.days[1].visits.map(({ visitId }) => ({ visitId }));
  assert.equal(todayPlan(trip, now).state, 'finished');
});

test('an overnight departure uses today’s paid amount and never takes the place of an unfinished stop today', () => {
  const trip = tour('2026-03-29');
  trip.days[0].visits[0].time = '00:05';
  trip.routeData.legs[0].minutes = 20;
  const now = Date.parse('2026-03-28T22:45Z');
  const early = todayPlan(trip, now);
  assert.equal(early.stop.visitId, 'v0');
  assert.equal(early.upcomingDate, '2026-03-29');
  assert.equal(early.departure.time, '23:45');
  assert.equal(early.departure.remaining, 0);
  assert.equal(early.paidMinor, undefined);
  trip.days.unshift({ dayId: 'other', date: '2026-03-28', visits: [
    { visitId: 'prior', name: 'Dinner', time: '23:00', timeZone: 'Europe/Paris' },
  ] });
  assert.equal(todayPlan(trip, now).stop.visitId, 'prior');
  trip.visitFacts = [{ visitId: 'prior' }];
  assert.equal(todayPlan(trip, now).paidMinor, 700);
  assert.equal(todayPlan(trip, Date.parse('2026-03-28T23:00Z')).paidMinor, 215);
  trip.routeData.legs[0].minutes = 0;
  assert.equal(todayPlan(trip, now).state, 'finished');
});

test('an unresolvable unfinished stop on this date cannot be bypassed or counted as complete', () => {
  const trip = tour();
  const now = Date.parse('2030-03-01T10:15Z');
  trip.days[0].visits[0].timeZone = 'Unsupported/Place';
  assert.equal(todayPlan(trip, now).state, 'unknown');
  trip.visitFacts = [{ visitId: 'v1' }, { visitId: 'v2' }];
  assert.equal(todayPlan(trip, now).state, 'unknown');
  trip.days[0].visits.reverse();
  assert.equal(todayPlan(trip, now).state, 'unknown');
  trip.visitFacts = [{ visitId: 'v0' }];
  assert.equal(todayPlan(trip, now).stop.visitId, 'v2');
});

test('itinerary-only timing carries no late or leave countdown when current bookings cannot be verified', () => {
  const trip = tour();
  for (const visibility of [{ offlineDay: true }, { itineraryOnly: true }]) {
    const plan = todayPlan({ ...trip, ...visibility }, Date.parse('2030-03-01T06:40Z'));
    assert.equal(plan.problem, 'itinerary');
    assert.equal(plan.minutesUntil, undefined);
    assert.equal(plan.departure.remaining, undefined);
    assert.equal(plan.departure.time, '06:50');
  }
});

test('a recent unfinished stop remains actionable past midnight in its own zone and expires after two hours', () => {
  const trip = tour();
  const yesterday = trip.days[0];
  yesterday.visits[1].time = '22:55';
  yesterday.visits[2].time = '23:30';
  trip.days.push({ dayId: 'other', date: '2030-03-02', offset: 1,
    visits: [{ visitId: 'v3', name: 'Cafe', time: '09:10', timeZone: 'Europe/Paris' }] });
  const now = Date.parse('2030-03-01T23:10Z');
  const plan = todayPlan(trip, now);
  assert.equal(plan.stop.visitId, 'v2');
  assert.equal(plan.previousDate, '2030-03-01');
  assert.equal(plan.minutesUntil, -40);
  assert.equal(plan.paidMinor, 700);
  assert.equal(plan.clock.date, '2030-03-02');
  assert.equal(todayPlan({ ...trip, itineraryOnly: true }, now).minutesUntil, undefined);
  assert.equal(todayPlan(trip, Date.parse('2030-03-02T00:31Z')).stop.visitId, 'v3');
  trip.visitFacts.push({ visitId: 'v2', actualDate: '2030-03-02' });
  assert.equal(todayPlan(trip, now).stop.visitId, 'v1');
  trip.visitFacts.push({ visitId: 'v1', actualDate: '2030-03-02' });
  assert.equal(todayPlan(trip, now).stop.visitId, 'v3');
});

for (const completedFirst of [false, true]) test('a new day with an unsupported zone preserves the previous arrival ' +
  (completedFirst ? 'after a completed stop' : 'before a later stop'), () => {
  const trip = tour();
  trip.days[0].visits[2].time = '23:30';
  const unresolved = { visitId: 'unresolved', timeZone: 'Unsupported/Place' };
  const sibling = { visitId: 'known', time: '09:00', timeZone: 'Europe/Paris' };
  trip.days.push({ dayId: 'other', date: '2030-03-02', offset: 1,
    visits: completedFirst ? [sibling, unresolved] : [unresolved, sibling] });
  if (completedFirst) trip.visitFacts.push({ visitId: 'known' });
  const plan = todayPlan(trip, Date.parse('2030-03-01T23:10Z'));
  assert.equal(plan.stop?.visitId, 'v2');
  assert.equal(plan.minutesUntil, -40);
  assert.equal(plan.paidMinor, 700);
  assert.equal(todayPlan(trip, Date.parse('2030-03-02T00:30Z')).stop.visitId, 'v2');
  assert.equal(todayPlan(trip, Date.parse('2030-03-02T00:31Z')).state, 'unknown');
});

test('Today ignores a saved origin leg after the origin is cleared, retaining the route time zone', () => {
  const date = '2030-03-01', now = Date.parse(date + 'T05:00Z');
  let trip = createTrip({ title: 'Outing', startDate: date, endDate: date });
  const [{ dayId }] = trip.days;
  trip = addVisit(trip, dayId, { name: 'Pier', time: '08:00', mode: 'walking' });
  trip = configureRoute(trip, { days: [{ dayId, timeZone: 'UTC', origin: 'Starting point' }],
    legs: [{ dayId, fromId: null, toId: trip.days[0].visits[0].visitId, minutes: 20, mode: 'walking' }] });
  assert.equal(todayPlan(trip, now).departure.time, '07:40');
  // Clearing just the origin drops old legs. A combined update or a
  // saved route can still include one whose origin no longer exists.
  const cleared = configureRoute(trip, { days: [{ dayId, origin: '' }] });
  assert.equal(cleared.routeData.legs.length, 0);
  assert.equal(todayPlan(cleared, now).departure, null);
  trip = configureRoute(trip, { days: [{ dayId, origin: '' }], legs: trip.routeData.legs });
  assert.equal(trip.routeData.legs.length, 1);
  assert.deepEqual(routeLegs(trip, trip.days[0]), []);
  assert.equal(todayPlan(trip, now).zone, 'UTC');
  assert.equal(todayPlan(trip, now).departure, null);
});

test('Today uses canonical travel modes and refuses unknown or ambiguous saved durations', () => {
  const trip = tour(), now = Date.parse('2030-03-01T05:00Z');
  const [visit] = trip.days[0].visits;
  const [leg] = trip.routeData.legs;
  visit.mode = ' ON foot ';
  assert.equal(todayPlan(trip, now).departure.time, '06:50');
  visit.mode = 'drive';
  assert.equal(todayPlan(trip, now).departure, null);
  leg.mode = 'vehicle';
  assert.equal(todayPlan(trip, now).departure.time, '06:50');
  leg.mode = visit.mode = 'unknown-mode';
  assert.equal(todayPlan(trip, now).departure, null);
  visit.mode = '';
  assert.equal(todayPlan(trip, now).departure, null);
  leg.mode = 'walking';
  assert.equal(todayPlan(trip, now).departure.time, '06:50');
  trip.routeData.legs.push({ ...leg, mode: 'vehicle', minutes: 35 });
  assert.equal(todayPlan(trip, now).departure, null);
  visit.mode = 'car';
  assert.equal(todayPlan(trip, now).departure.time, '06:25');
});

test('unavailable zones matter only on plausible local dates within one day of UTC', () => {
  const unknown = 'Unsupported/Place';
  const date = '2030-03-01';
  for (const instant of ['2030-03-01T00:10Z', '2030-03-01T23:50Z']) {
    const now = Date.parse(instant);
    for (const visits of [[], [{ visitId: 'next', timeZone: unknown }]]) {
      const trip = { days: [{ dayId: 'other', date, timeZone: unknown, visits }] };
      for (const day of ['2030-02-28', date, '2030-03-02']) {
        trip.days[0].date = day;
        assert.equal(todayPlan(trip, now).state, 'unknown', day);
      }
      for (const day of ['2030-02-25', '2030-02-27', '2030-03-03', '2030-03-12']) {
        trip.days[0].date = day;
        assert.equal(todayPlan(trip, now).state, 'outside', day);
        const empty = { dayId: 'today', date, timeZone: 'UTC', visits: [] };
        assert.equal(todayPlan({ days: [...trip.days, empty] }, now).state, 'open');
      }
    }
  }
});

test('unknown appointment zones use the actual booking date even when it differs from the itinerary', () => {
  const trip = tour('2030-03-12');
  const now = Date.parse('2030-03-01T23:58Z');
  const booking = { visitId: 'v0', date: '2030-03-02', timeZone: 'Unsupported/Place', status: 'confirmed' };
  trip.reservations = [booking];
  assert.equal(todayPlan(trip, now).state, 'unknown');
  booking.date = '2030-03-03';
  assert.equal(todayPlan(trip, now).state, 'outside');
});

test('Today directions keep recognized modes and aliases without sending the origin or operator data', () => {
  for (const [expected, modes] of [
    ['transit', ['train', 'ferry', 'cable-car', 'rail', 'Cable Car', 'cablecar', 'public_transport', 'metro', 'subway', 'bus']],
    ['walking', ['walking', ' ON foot ']], ['driving', ['car', 'Taxi', 'vehicle']], ['bicycling', ['bike', 'cycling']],
    [null, ['unknown', 'toString', 'constructor', '', undefined]],
  ]) for (const mode of modes) {
    const url = new URL(directionsForStop({ location: 'Pier & lighthouse', mode, origin: 'Private origin',
      city: 'Private city', note: 'Private note' }));
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      api: '1', destination: 'Pier & lighthouse', ...(expected && { travelmode: expected }),
    }, String(mode));
  }
});

test('today keeps an unfinished stop on the first visit clock across device calendar boundaries', async () => {
  const { approach } = await import('../src/domain/today.mjs');
  const { todayPlan: readerPlan } = await import('../src/domain/today-plan.mjs');
  const trip = tour();
  delete trip.routeData;
  const [day] = trip.days;
  day.visits.length = 2;
  day.visits[1].time = '09:00';
  day.visits[1].timeZone = '';
  trip.visitFacts.push({ visitId: 'v0', actualDate: day.date });
  for (const time of ['2030-03-01T08:00Z', '2030-03-01T14:00Z']) {
    const now = Date.parse(time);
    for (const result of [todayPlan(trip, now), readerPlan(trip, now), readerPlan({ ...trip, offlineDay: true }, now)]) {
      assert.equal(result.state, 'next');
      assert.equal(result.stop.visitId, 'v1');
      assert.equal(result.zone, 'Europe/Paris');
      assert.equal(result.clock.date, day.date);
    }
  }
  assert.deepEqual(approach(trip, day, 1), { zone: 'Europe/Paris' });
  day.timeZone = 'Asia/Tokyo';
  assert.equal(todayPlan(trip, Date.parse('2030-03-01T08:00Z')).zone, 'Asia/Tokyo');
  assert.deepEqual(approach(trip, day, 1), { zone: 'Asia/Tokyo' });
});
