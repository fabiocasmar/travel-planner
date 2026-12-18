import assert from 'node:assert/strict';
import test from 'node:test';
import { addVisit, createTrip } from '../../src/domain/trips.mjs';
import { saveReservation } from '../../src/domain/reservations.mjs';
import { configureRoute } from '../../src/domain/routes.mjs';
import { confirmVisit, editVisit, moveVisit, postponeVisit, undoRoute } from '../../src/domain/visits.mjs';
import { approvalScheduleAllowed, reviewSchedule } from '../shared-itinerary.mjs';

function weekend() {
  let trip = createTrip({ title: 'Old port', startDate: '2030-03-09', endDate: '2030-03-10', currency: 'EUR' });
  trip = addVisit(trip, trip.days[0].dayId, {
    name: 'Library', time: '09:00', timeZone: 'UTC', durationMinutes: 30,
    note: 'Private directions', location: 'Beach', city: 'Port', mode: 'walking', estimateMinor: 5432,
  });
  trip = addVisit(trip, trip.days[1].dayId, {
    name: 'Ferry', time: '11:00', timeZone: 'UTC', durationMinutes: 30,
  });
  const [first, second] = trip.days, [visit] = first.visits;
  const input = { dayId: second.dayId, visitId: visit.visitId, changes: {
    time: '11:10', durationMinutes: 15, timeZone: 'Europe/Lisbon', city: 'Bay', location: 'South', mode: 'train',
  } };
  return { trip, first, second, visit, input };
}

test('one reviewed change moves and edits the same visit, retaining private fields and a single inverse', () => {
  const { trip, visit, input } = weekend();
  const before = structuredClone(trip);
  const { next, warnings, blockers } = reviewSchedule(trip, input);
  assert.deepEqual(trip, before);
  assert.deepEqual(blockers, []);
  assert.ok(warnings.some(text => /overlap/.test(text)));
  assert.ok(warnings.some(text => /time zone/.test(text)));
  assert.ok(warnings.some(text => /destination/.test(text)));
  assert.deepEqual(next.days[1].visits[1], { ...visit, ...input.changes });
  assert.equal(next.days[0].visits.length, 0);
  assert.equal(next.routeRevision, trip.routeRevision + 1);
  assert.deepEqual(undoRoute(next).days, before.days);
  assert.deepEqual(reviewSchedule(trip, { ...input, changes: {} }).next.days[1].visits[1], visit);
});

test('reviews reject unavailable or protected targets without mentioning hidden booking data', () => {
  const { trip, visit, first, input } = weekend();
  const booked = saveReservation(trip, {
    visitId: visit.visitId, dayId: first.dayId, date: first.date, time: '12:00', timeZone: 'UTC',
    attendeeIds: [trip.participants[0].id], status: 'confirmed', deadline: '2030-03-01T12:00',
    amountMinor: 6789, depositMinor: 0, penaltyMinor: 0, feeMinor: 0, providerReference: 'Private code', paymentIds: [],
  });
  const locked = structuredClone(trip);
  locked.days[0].visits[0].fixed = true;
  for (const plan of [locked, booked, confirmVisit(trip, visit.visitId, { actualDate: first.date }), postponeVisit(trip, visit.visitId)]) {
    assert.throws(() => reviewSchedule(plan, input), /Choose an editable activity/);
  }
  assert.throws(() => reviewSchedule(trip, { ...input, dayId: 'missing' }));
  assert.throws(() => reviewSchedule(trip, { ...input, visitId: 'missing' }));
});

test('the schedule contract rejects private, malformed, unknown and ineffective edits', () => {
  const { trip, first, input } = weekend();
  for (const changes of [null, [], true, { note: 'Private' }, { fixed: true }, { estimateMinor: 0 },
    { placeId: 'place' }, { time: '25:00' }, { timeZone: '+0300' }, { timeZone: 'Not/AZone' }, { location: 2 },
    { city: [] }, { mode: 'flight' }, { durationMinutes: 0 }, { durationMinutes: '60' }, { durationMinutes: 1441 }]) {
    assert.throws(() => reviewSchedule(trip, { ...input, changes }), TypeError);
  }
  assert.throws(() => reviewSchedule(trip, { ...input, dayId: first.dayId, changes: { time: '09:00' } }));
  const { next } = reviewSchedule(trip, { ...input, changes: { time: '', timeZone: '', durationMinutes: null, mode: '' } });
  assert.equal(next.days[1].visits[1].durationMinutes, null);
  assert.equal(next.days[1].visits[1].time, '');
});

test('schedule review blocks impossible local clocks and protected conflicts, including across midnight', () => {
  const { trip, input, first, second } = weekend();
  const gap = reviewSchedule(trip, { ...input, changes: { time: '02:30', timeZone: 'America/New_York' } });
  assert.ok(gap.blockers.some(text => /local time/.test(text)));
  second.visits[0].fixed = true;
  const clash = reviewSchedule(trip, input);
  assert.ok(clash.blockers.length);
  second.visits[0].time = '00:05';
  const midnight = reviewSchedule(trip, { ...input, dayId: first.dayId, changes: { time: '23:55' } });
  assert.ok(midnight.blockers.length);
  assert.doesNotMatch(JSON.stringify([clash.blockers, midnight.blockers]), /Private|5432|11:00|00:05/);
});

test('an adjacent private booking cannot be inferred from detailed overnight overlap probes', () => {
  const { trip, first, second, visit } = weekend();
  const plan = saveReservation(trip, {
    visitId: second.visits[0].visitId, dayId: second.dayId, date: second.date, time: '00:05', timeZone: 'UTC',
    attendeeIds: [trip.participants[0].id], status: 'confirmed', deadline: '2030-03-01T12:00',
    amountMinor: 6789, depositMinor: 0, penaltyMinor: 0, feeMinor: 0, providerReference: 'Private code', paymentIds: [],
  });
  const input = { visitId: visit.visitId, dayId: first.dayId, changes: { time: '23:55' } };
  const hidden = reviewSchedule(plan, input, { reservations: false });
  const visible = reviewSchedule(plan, input, { reservations: true });
  assert.deepEqual(hidden.blockers, reviewSchedule(trip, input).blockers);
  assert.deepEqual(hidden.warnings, reviewSchedule(trip, input).warnings);
  assert.ok(visible.blockers.some(message => /protected stop/.test(message)));
});

test('a moved or postponed booking occupies its reserved day using that day’s daylight offset', () => {
  const { trip, first, second, visit } = weekend();
  const bookedId = second.visits[0].visitId;
  const booked = saveReservation(trip, {
    visitId: bookedId, dayId: second.dayId, date: second.date, time: '10:00', timeZone: 'America/New_York',
    attendeeIds: [trip.participants[0].id], status: 'confirmed', deadline: '',
    amountMinor: 0, depositMinor: 0, penaltyMinor: 0, feeMinor: 0, providerReference: '', paymentIds: [],
  });
  for (const plan of [moveVisit(booked, bookedId, first.dayId, { confirmed: true }),
    postponeVisit(booked, bookedId, { confirmed: true })]) {
    const review = (day, time) => reviewSchedule(plan, {
      visitId: visit.visitId, dayId: day.dayId, changes: { time, timeZone: 'UTC' },
    }, { reservations: true });
    // The New York clocks advance on the second day. The provider slot
    // starts at 14:00 UTC despite the itinerary move to the previous day.
    assert.ok(review(second, '14:10').blockers.some(text => /protected stop/.test(text)));
    assert.deepEqual(review(second, '14:30').blockers, []);
    assert.deepEqual(review(first, '15:10').blockers, []);
  }
});

test('domain scheduling warnings include an adjacent zone even on a verified route with unchanged local zone', () => {
  const { trip, first, second, visit } = weekend();
  second.visits[0].timeZone = 'Asia/Tokyo';
  second.visits[0].name = 'Sensitive name';
  const { visitId } = visit;
  const clean = configureRoute(trip, { stops: [{ visitId, alwaysOpen: true }] });
  const changes = { time: '09:30' };
  assert.throws(() => editVisit(clean, visitId, changes), /different time zones/);
  const review = reviewSchedule(clean, { dayId: first.dayId, visitId, changes });
  assert.deepEqual(review.blockers, []);
  assert.deepEqual(review.warnings, ['Check local times across different time zones.']);
  assert.doesNotMatch(JSON.stringify(review.warnings), /Sensitive|Tokyo|11:00/);
  const sameZone = structuredClone(clean);
  sameZone.days[1].visits[0].timeZone = visit.timeZone;
  assert.deepEqual(reviewSchedule(sameZone, { dayId: first.dayId, visitId, changes }).warnings, []);
  assert.deepEqual(reviewSchedule(clean, { dayId: first.dayId, visitId, changes: { mode: 'bus' } }).warnings, []);
  const overlap = reviewSchedule(sameZone, { dayId: second.dayId, visitId, changes: { time: '11:05' } });
  assert.equal(overlap.warnings.filter(text => text === 'This activity overlaps another visit.').length, 1);
  assert.doesNotMatch(JSON.stringify(overlap.warnings), /Sensitive|11:00/);
});

function afterHours() {
  const { first, second, trip, visit } = weekend();
  visit.time = '16:00';
  const next = addVisit(trip, first.dayId, { name: 'Gallery', location: 'Port', timeZone: 'UTC', durationMinutes: 15 });
  const target = next.days[0].visits[1];
  const local = configureRoute(next, { stops: [{ visitId: visit.visitId, opens: '07:00', closes: '15:45' }] });
  return { local, target, first, second, visit };
}

test('an existing route conflict permits unrelated transport, duration and day edits, but still protects its own visit', () => {
  const { local, target, first, second, visit } = afterHours();
  const review = (changes, dayId = first.dayId, visitId = target.visitId) => reviewSchedule(local, { dayId, visitId, changes });
  for (const result of [review({ mode: 'bus' }), review({ durationMinutes: 20 }), review({}, second.dayId)]) {
    assert.deepEqual(result.blockers, []);
    assert.doesNotMatch(JSON.stringify(result.warnings), /15:45|16:00|Library|Private directions/);
  }
  assert.ok(review({ mode: 'train' }, first.dayId, visit.visitId).blockers.length);
  assert.ok(review({ time: '16:30' }, first.dayId, visit.visitId).blockers.length);
  assert.deepEqual(review({ time: '11:00' }, first.dayId, visit.visitId).blockers, []);
});

test('stable stop identities distinguish new and worsened closing violations even with duplicate names', () => {
  const { local, first, target, visit } = afterHours();
  const [early, late] = local.days[0].visits;
  early.name = late.name = 'Duplicate';
  late.time = '16:45';
  const both = configureRoute(local, {
    stops: [{ visitId: target.visitId, opens: '07:00', closes: '17:05' }],
  });
  const review = (trip, visitId, changes) => reviewSchedule(trip, { dayId: first.dayId, visitId, changes });
  assert.deepEqual(review(both, target.visitId, { mode: 'bus' }).blockers, []);
  const newConflict = review(both, target.visitId, { durationMinutes: 40 });
  assert.ok(newConflict.blockers.length);
  assert.doesNotMatch(JSON.stringify(newConflict.blockers), /Duplicate|17:05/);
  const shifted = structuredClone(local);
  shifted.days[0].visits.reverse();
  shifted.days[0].visits[0].time = '15:30';
  // The earlier stop delays the already late one despite identical blocker text.
  assert.ok(review(shifted, target.visitId, { durationMinutes: 65 }).blockers.length);
  assert.deepEqual(review(shifted, target.visitId, { durationMinutes: 20 }).blockers, []);
  assert.ok(review(local, visit.visitId, { mode: 'bus' }).blockers.length);
});

test('approval inverses compare unchanged conflicts without reopening an edited or newly blocked stop', () => {
  const { local, first, target, visit } = afterHours();
  const affected = new Set([first.dayId]);
  const current = editVisit(local, target.visitId, { mode: 'bus' }, { confirmed: true });
  const repaired = editVisit(local, visit.visitId, { time: '11:00' }, { confirmed: true });
  assert.equal(approvalScheduleAllowed(current, local, affected, {}), true);
  assert.equal(approvalScheduleAllowed(repaired, local, affected, {}), false);
  const locked = addVisit(local, first.dayId, { name: 'Timed entry', time: '16:05', timeZone: 'UTC',
    durationMinutes: 15, fixed: true });
  const other = editVisit(locked, target.visitId, { mode: 'bus' }, { confirmed: true });
  assert.equal(approvalScheduleAllowed(other, locked, affected, {}), true);
});
