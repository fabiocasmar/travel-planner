import test from 'node:test';
import assert from 'node:assert/strict';
import { gallery, clock } from '../../tests/delay-fixture.mjs';
import { saveReservation } from '../../src/domain/reservations.mjs';
import { saveTask } from '../../src/domain/checklist.mjs';
import { delayReport } from '../shared-delay.mjs';
import { validateTrip } from '../../src/domain/trips.mjs';
import { guestPlanningView } from '../records.mjs';
import { guestPermissions } from '../access.mjs';
import { canUseReservationTiming, sharedView } from '../plans.mjs';

test('guest permission choices require exactly two explicit booleans and default to a private itinerary', () => {
  const none = { spending: false, reservations: false };
  assert.deepEqual(guestPermissions(), none);
  for (const value of [null, {}, [], 1, 'editor', { spending: true }, { reservations: true },
    { ...none, spending: 1 }, { ...none, reservations: 'true' }, { ...none, privateNotes: true }]) {
    assert.throws(() => guestPermissions(value), TypeError);
  }
  const granted = { spending: true, reservations: true, spendingVersion: 2 };
  assert.deepEqual(guestPermissions(granted), granted);
  assert.notEqual(guestPermissions(granted), granted);
});

for (const spending of [false, true]) for (const reservations of [false, true]) {
  test('guest field allowlist with spending ' + spending + ' and reservations ' + reservations, () => {
    const trip = {
      tripId: 'plan', title: 'Town', currency: 'EUR', planning: { notes: 'Private' }, budgetMinor: 500,
      days: [{ dayId: 'day', visits: [{ visitId: 'visit', name: 'Pier', note: 'Private note' }] }],
      participants: [{ id: 'paying', name: ['Private', 'example.invalid'].join('@'), budgetMinor: 9124 }],
      expenses: [{ dayId: 'day', expenseId: 'paid', description: 'Ticket', amountMinor: 300,
        payerId: 'paying', budgetOwnerId: 'paying' }],
      reservations: [{ dayId: 'day', visitId: 'visit', time: '10:30', status: 'confirmed',
        amountMinor: 1275, providerReference: 'Private reference', attendeeIds: ['Private guest'], refunds: [], paymentIds: [] }],
      visitFacts: [{ visitId: 'visit', actualDate: '2032-02-29', note: 'Private reflection' }],
    };
    for (const role of ['viewer', 'editor']) {
      const view = sharedView(trip, role, { spending, reservations });
      assert.equal(view.days[0].visits[0].name, 'Pier');
      assert.equal(Object.hasOwn(view, 'currency'), spending);
      assert.equal(Object.hasOwn(view, 'expenses'), spending);
      assert.equal(Object.hasOwn(view, 'reservations'), reservations);
      assert.equal(view.days[0].visits[0].fixed, reservations);
      assert.doesNotMatch(JSON.stringify(view), /Private|example.invalid|providerReference|notes?|budgetMinor|refunds|attendeeIds|1275/);
      assert.equal(Object.hasOwn(view, 'travelers'), spending);
      assert.equal(Object.hasOwn(view, 'spending'), spending);
      if (!spending) assert.doesNotMatch(JSON.stringify(view), /paying|payerId|allocations|beneficiaryIds|spentMinor/);
      if (reservations) assert.equal(view.reservations[0].time, '10:30');
      if (spending) assert.equal(view.expenses[0].description, 'Ticket');
    }
  });
}

test('only confirmed reservation timing restricts delay and delegated proposals', () => {
  const canceled = { status: 'canceled' };
  const confirmed = { status: 'confirmed' };
  for (const reservations of [undefined, [], [canceled], [canceled, canceled]]) {
    assert.equal(canUseReservationTiming({ reservations }, false), true);
  }
  for (const reservations of [[confirmed], [canceled, confirmed], [confirmed, canceled]]) {
    assert.equal(canUseReservationTiming({ reservations }, false), false);
    assert.equal(canUseReservationTiming({ reservations }, true), true);
  }
});

test('a day-specific delay guard covers both the booking day and the current day of a moved visit', () => {
  const first = { dayId: 'first', visits: [{ visitId: 'lookout' }] };
  const moved = { dayId: 'second', visits: [{ visitId: 'table' }] };
  const booked = { dayId: 'third', visits: [] };
  const trip = { days: [first, moved, booked], reservations: [
    { dayId: 'first', visitId: 'lookout', status: 'canceled' },
    { dayId: 'third', visitId: 'table', status: 'confirmed' },
  ] };
  assert.equal(canUseReservationTiming(trip, false, first), true);
  for (const day of [moved, booked, undefined]) {
    assert.equal(canUseReservationTiming(trip, false, day), false);
    assert.equal(canUseReservationTiming(trip, true, day), true);
  }
});

test('a hidden booking and its reminder cannot change a spending-only delay estimate or candidate', () => {
  const { trip, book, dayId } = gallery();
  const [record] = trip.reservations;
  trip.days[0].visits.at(-1).fixed = true;
  trip.reservations = [];
  const query = { dayId, baseTime: clock.baseTime, delayMinutes: clock.delayMinutes };
  const scope = { uid: 'guest', role: 'editor', membershipVersion: 'version', now: () => clock.now,
    permissions: { spending: true, reservations: false, spendingVersion: 2 } };
  const baseline = delayReport(trip, query, scope);
  assert.equal(baseline.options[0].knownDeltaMinor, -2700);
  const other = trip.days[1];
  const { reservationId, ...details } = record;
  trip.reservations.push({ ...record, visitId: other.visits[0].visitId, dayId: other.dayId,
    date: other.date, time: '11:00', deadline: other.date + 'T10:00' });
  const canceled = saveReservation(trip, { ...details, visitId: book, status: 'canceled', feeMinor: 250 });
  const scheduled = saveTask(canceled, { reservationId });
  assert.deepEqual(delayReport(scheduled, query, scope), baseline);
  assert.equal(scheduled.reservations.length, 2);
  assert.equal(scheduled.checklist.length, 1);
});

test('the planning copy removes a hidden reminder with its booking and remains valid', () => {
  const { trip } = gallery();
  const [record] = trip.reservations;
  record.deadline = record.date + 'T12:00';
  const { reservationId } = record;
  const scheduled = saveTask(trip, { reservationId });
  assert.throws(() => validateTrip({ ...scheduled, reservations: [] }), /confirmed reservation/);
  const visible = guestPlanningView(scheduled, { reservations: false });
  assert.deepEqual(validateTrip(visible).reservations, []);
  assert.deepEqual(visible.checklist, []);
  assert.equal(guestPlanningView(scheduled, { reservations: true }), scheduled);
  assert.equal(scheduled.checklist.length, 1);
});

test('Today projects one named clock for an empty dated day and normalizes legacy stop modes', () => {
  const days = [
    { dayId: 'full', date: '2030-03-01', visits: [
      { visitId: 'tower', name: 'Tower', mode: ' ON foot ', timeZone: 'Europe/Paris' },
      { visitId: 'museum', name: 'Museum', mode: 'rail', timeZone: 'Europe/Paris' },
    ] },
    { dayId: 'empty', date: '2030-03-02', visits: [] },
    { dayId: 'relative', visits: [] },
  ];
  const routeData = { days: days.map(({ dayId }) => ({
    dayId, timeZone: 'Europe/London', origin: 'Private origin', returnTo: 'Private destination',
  })), stops: [], legs: [] };
  const view = () => sharedView({ days, routeData }, 'viewer', { spending: false, reservations: false });
  const projected = view();
  assert.deepEqual(projected.days.map(day => day.timeZone), [undefined, 'Europe/London', undefined]);
  assert.deepEqual(projected.days[0].visits.map(stop => stop.mode), ['walking', 'train']);
  assert.doesNotMatch(JSON.stringify(projected), /Private|routeData|origin|returnTo|expenses|reservations/);
  for (const invalid of ['+09:00', 'Invalid/Place', '', null, {}, 'x'.repeat(101)]) {
    routeData.days[1].timeZone = invalid;
    assert.equal(Object.hasOwn(view().days[1], 'timeZone'), false);
  }
});

for (const role of ['editor', 'viewer']) test('Today keeps private entry buffers out of every ' + role + ' estimate without booking access', () => {
  const dayId = 'day';
  const visits = ['arch', 'garden'].map(visitId => ({ visitId, name: visitId, mode: 'walking' }));
  const trip = {
    currency: 'EUR', participants: [{ id: 'payer', name: 'Aster' }], expenses: [],
    days: [{ dayId, visits }],
    reservations: [{ dayId, visitId: 'arch', status: 'confirmed', paymentIds: [] }],
    routeData: {
      days: [{ dayId, origin: 'Private departure', timeZone: 'Europe/Lisbon' }],
      legs: visits.map(({ visitId }, i) => ({ dayId, fromId: i ? 'arch' : null, toId: visitId, mode: 'walking', minutes: 20 })),
      stops: [{ visitId: 'arch', bufferMinutes: 14 }, { visitId: 'garden', bufferMinutes: 8 }],
    },
  };
  const stops = (reservations, access = role) => sharedView(trip, access, { reservations }).days[0].visits;
  const leads = rows => rows.map(stop => stop.lead);
  const limited = stops(false);
  assert.deepEqual(leads(limited), [20, 20]);
  assert.equal(limited[0].fixed, false);
  assert.equal(limited[0].zone, 'Europe/Lisbon');
  assert.deepEqual(leads(stops(true)), [34, 28]);
  assert.deepEqual(leads(stops(false, 'owner')), [34, 28]);
  trip.routeData.stops[0].bufferMinutes = 53;
  assert.deepEqual(stops(false), limited);
  assert.deepEqual(leads(stops(true)), [73, 28]);
  trip.reservations = [];
  assert.deepEqual(stops(false), limited);
});

test('Today preserves the literal label of an unrecognized shared travel mode', () => {
  const custom = 'Harbor shuttle';
  const trip = { days: [{ dayId: 'day', visits: [{ visitId: 'arch', name: 'Arch', mode: custom }] }] };
  for (const role of ['editor', 'viewer']) {
    const view = sharedView(trip, role, { spending: false, reservations: false });
    assert.equal(view.days[0].visits[0].mode, custom);
  }
});
