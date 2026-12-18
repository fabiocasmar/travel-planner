import assert from 'node:assert/strict';
import test from 'node:test';
import { addExpense, addVisit, createTrip, createVisit, updateTrip, validateTrip } from '../src/domain/trips.mjs';
import { confirmVisit } from '../src/domain/visits.mjs';
import { configureRoute } from '../src/domain/routes.mjs';
import { saveReservation } from '../src/domain/reservations.mjs';
import { preparation, saveTask } from '../src/domain/checklist.mjs';
import { setForecastSettings } from '../src/domain/forecast.mjs';
import { createMemoryTripStorage } from '../src/storage/trips.mjs';
import * as plans from '../src/domain/ideas.mjs';

const options = { title: 'Independent plan', startDate: '2032-02-29', estimates: false, tasks: false, locations: false };

function original() {
  let trip = createTrip({ title: 'Old title', startDate: '2031-03-05', endDate: '2031-03-06',
    currency: 'EUR', budgetMinor: 78000, participants: ['Private traveler'], destinations: ['Coast'],
    planning: { archived: true, stage: 'Completed', notes: 'Private note', timeWindow: 'Secret' } });
  const [day, last] = trip.days;
  trip = addVisit(trip, day.dayId, { name: 'Pier', location: 'North dock', city: 'Bay',
    timeZone: 'UTC', time: '09:00', durationMinutes: 40, fixed: true, estimateMinor: 1400, note: 'Private journal' });
  const first = trip.days[0].visits[0];
  trip = addVisit(trip, day.dayId, { name: 'Dock', placeId: first.placeId, mode: 'walking' });
  const second = trip.days[0].visits[1];
  trip.pendingVisits = [createVisit({ name: 'Lookout', note: 'Private lookout' })];
  trip = configureRoute(trip, {
    days: [{ dayId: day.dayId, origin: 'Start here', returnTo: 'End here', startTime: '08:00' }],
    stops: [{ visitId: first.visitId, meal: true, latitude: 20, longitude: 10 },
      { visitId: trip.pendingVisits[0].visitId, breakMinutes: 5 }],
    legs: [
      { dayId: day.dayId, fromId: null, toId: first.visitId, mode: 'walking', minutes: 10 },
      { dayId: day.dayId, fromId: first.visitId, toId: second.visitId, mode: 'walking', minutes: 15, estimateMinor: 200 },
      { dayId: day.dayId, fromId: second.visitId, toId: null, mode: 'walking', minutes: 20 },
    ],
  });
  trip = saveReservation(trip, {
    visitId: first.visitId, dayId: day.dayId, date: day.date, time: first.time, timeZone: 'UTC',
    attendeeIds: [trip.participants[0].id], status: 'confirmed', deadline: '2031-03-01T10:00',
    amountMinor: 400, depositMinor: 0, penaltyMinor: 0, feeMinor: 0,
    providerReference: 'Sensitive reference', paymentIds: [],
  });
  const { reservationId } = trip.reservations[0];
  trip = saveTask(trip, { reservationId, remind: true });
  trip = saveTask(trip, { title: 'Pack', time: '08:00', daysBefore: 2, zone: 'UTC',
    status: 'done', remind: true, ownerId: trip.participants[0].id });
  trip = addExpense(trip, last.dayId, { description: 'Sensitive purchase', amountMinor: 1234 });
  trip = confirmVisit(trip, second.visitId, { actualDate: day.date });
  trip = setForecastSettings(trip, { cutoffDate: day.date, cashAvailableMinor: 1234, bufferMinor: 100 });
  trip.wrapUp = { reflection: 'Sensitive reflection' };
  trip.selectedScenario = { scenarioId: 'private-scenario', revisionId: 'private-revision' };
  trip.participants[0].budgetMinor = 25000;
  return validateTrip(trip);
}

test('copying reconstructs the route without private content, history, money or reused identities', async () => {
  const source = original(), before = structuredClone(source);
  const copy = await plans.duplicateTrip(source, options);
  assert.deepEqual(source, before);
  assert.equal(copy.title, options.title);
  assert.deepEqual(copy.days.map(d => d.date), ['2032-02-29', '2032-03-01']);
  assert.deepEqual(copy.days[0].visits.map(v => v.name), ['Pier', 'Dock']);
  const [a, b] = copy.days[0].visits;
  assert.equal(a.placeId, b.placeId);
  assert.equal(a.fixed, false);
  assert.equal(a.time, '09:00');
  assert.equal(a.estimateMinor, null);
  assert.equal(copy.budgetMinor, null);
  assert.equal(copy.pendingVisits[0].name, 'Lookout');
  assert.equal(copy.routeData.stops[0].visitId, a.visitId);
  assert.equal(copy.routeData.stops[0].latitude, null);
  assert.equal(copy.routeData.stops[1].visitId, copy.pendingVisits[0].visitId);
  assert.equal(copy.routeData.legs.length, 1);
  assert.equal(copy.routeData.legs[0].fromId, a.visitId);
  assert.equal(copy.routeData.legs[0].toId, b.visitId);
  assert.equal(copy.routeData.legs[0].estimateMinor, null);
  assert.equal(copy.routeData.legs[0].dayId, copy.days[0].dayId);
  assert.equal(copy.routeData.days[0].dayId, copy.days[0].dayId);
  assert.deepEqual(copy.expenses, []);
  assert.equal(copy.revision + copy.factsRevision + copy.routeRevision, 0);
  assert.deepEqual(copy.planning, { stage: 'Planning', timeWindow: '', notes: '', archived: false });
  assert.equal(copy.participants.length, 1);
  assert.equal(copy.participants[0].name, '');
  assert.equal(copy.participants[0].budgetMinor, undefined);
  for (const field of ['visitFacts', 'reservations', 'checklist', 'wrapUp', 'forecastSettings', 'selectedScenario',
    'routeUndo', 'proposalUndo', 'proposalReceipts', 'reconciliation']) assert.ok(!Object.hasOwn(copy, field), field);
  const output = JSON.stringify(copy);
  assert.doesNotMatch(output, /Private|Sensitive|Secret|North dock|Start here|End here|2031-/i);
  for (const id of JSON.stringify(source).match(/[a-f0-9-]{36}/g)) assert.ok(!output.includes(id));
  copy.routeData.stops[0].meal = false;
  assert.deepEqual(source, before);
});

test('explicit opt-ins remap endpoints and anchors and reset relative tasks and do not copy reservation deadlines', async () => {
  const source = original();
  const copy = await plans.duplicateTrip(source, { ...options, estimates: true, locations: true, tasks: true });
  const [a, b] = copy.days[0].visits;
  assert.equal(a.location, 'North dock');
  assert.equal(a.estimateMinor, 1400);
  assert.equal(copy.budgetMinor, source.budgetMinor);
  assert.equal(copy.routeData.stops[0].latitude, 20);
  assert.equal(copy.routeData.legs[1].estimateMinor, 200);
  assert.deepEqual(copy.routeData.legs.map(l => [l.fromId, l.toId]), [[null, a.visitId], [a.visitId, b.visitId], [b.visitId, null]]);
  assert.equal(copy.checklist.length, 1);
  const [task] = preparation(copy);
  assert.deepEqual([task.title, task.due, task.ownerId, task.status, task.remind], ['Pack', '2032-02-27T08:00', null, 'open', false]);
  assert.notEqual(task.taskId, source.checklist[1].taskId);
  assert.doesNotMatch(JSON.stringify(copy), /Sensitive|Private|Secret|2031-/i);
});

test('undated ideas can stay relative or receive a leap year schedule, including ideas without days', async () => {
  const source = createTrip({ title: 'Idea', relativeDays: 3 });
  const relative = await plans.duplicateTrip(source, { ...options, startDate: '' });
  assert.equal(relative.planning.stage, 'Dreaming');
  assert.deepEqual(relative.days.map(day => day.date), ['', '', '']);
  assert.equal((await plans.duplicateTrip(source, options)).endDate, '2032-03-02');
  const empty = createTrip({ title: 'Blank' });
  assert.equal((await plans.duplicateTrip(empty, { ...options, startDate: '' })).days.length, 0);
  assert.equal((await plans.duplicateTrip(empty, options)).endDate, options.startDate);
  assert.equal((await plans.duplicateTrip(original(), { ...options, startDate: '' })).startDate, '2031-03-05');
  for (const fields of [{ startDate: '2031-02-29' }, { startDate: '9999-12-31' }, { startDate: null },
    { tasks: 1 }, { title: '' }, { title: 'a'.repeat(201) }, { guests: [] }, { payments: true }]) {
    await assert.rejects(plans.duplicateTrip(source, { ...options, ...fields }), TypeError);
  }
  await assert.rejects(plans.duplicateTrip(original(), { ...options, tasks: true, startDate: '0001-01-01' }), TypeError);
});

test('sensitive labels cannot smuggle contact or booking references into opted-in route details', async () => {
  const source = original();
  const fictional = 'SAMPLE' + '7'.repeat(4);
  source.destinations.push('Booking ref: ' + fictional);
  source.days[0].visits[0].name = 'Confirmation #' + fictional;
  source.days[0].visits[0].location = 'https://example.test/private';
  source.days[0].visits[0].city = ['person', 'example.test'].join('@');
  source.checklist[1].title = 'PNR ' + fictional;
  source.routeData.days[0].origin = 'Booking number: ' + fictional;
  const copy = await plans.duplicateTrip(source, { ...options, tasks: true, locations: true });
  assert.ok(!JSON.stringify(copy).includes(fictional));
  assert.doesNotMatch(JSON.stringify(copy), /example\.test/);
  assert.equal(copy.days[0].visits[0].name, 'Unnamed activity');
  assert.equal(copy.routeData.days[0].origin, '');
  assert.equal(copy.routeData.legs[0].fromId, copy.days[0].visits[0].visitId);
  assert.equal(preparation(copy).length, 0);
});

test('a concurrent save, stale preview or repeated submission never overwrites a local trip', async () => {
  const store = createMemoryTripStorage();
  const source = await store.saveTrip(original());
  const submit = () => store.duplicateTrip(source, options);
  const attempts = await Promise.allSettled([submit(), submit()]);
  assert.deepEqual(attempts.map(a => a.status).sort(), ['fulfilled', 'rejected']);
  const copy = attempts.find(a => a.status === 'fulfilled').value;
  await assert.rejects(submit(), /already exists/);
  assert.equal((await store.listTrips()).length, 2);
  await store.saveTrip(updateTrip(copy, { title: 'Independent edit' }), copy.revision);
  assert.deepEqual(await store.loadTrip(source.tripId), source);
  await store.saveTrip(updateTrip(source, { title: 'Another session' }), source.revision);
  await assert.rejects(store.duplicateTrip(source, { ...options, title: 'Stale' }), /changed/);
  assert.equal((await store.listTrips()).length, 2);
});

test('reference detection handles tight separators independently of generic label checks', () => {
  const sample = 'SAMPLE' + '5'.repeat(3);
  for (const separator of [':', '#', '=', '-', ' · ', '.', '. ', '.: ', ' ', '']) {
    for (const prefix of ['Booking', 'Booking ref', 'Confirmation', 'Reservation ID', 'PNR', 'Record locator', 'Confirmation no', 'Reservation nr', 'Booking num']) {
      const text = 'Gate · ' + prefix + separator + sample;
      assert.ok(plans.hasBookingReference(text));
    }
  }
  for (const marker of ['Booking ref.', 'Confirmation no.', 'Reservation nr.', 'Booking num.', 'Reserva núm.']) {
    assert.equal(plans.hasBookingReference(marker + ' ' + sample), true);
  }
  for (const marker of ['Booking no.', 'Confirmation no:', 'Reservation nr#', 'Reserva noº']) {
    assert.equal(plans.hasBookingReference(marker + ' ALPHABET'), true);
  }
  for (const label of ['Port', 'Bookingham village', 'Reservations', 'Confirm attendance',
    'Booking office no. 5 entrance', 'Reservation desk at noon', 'Reserva natural',
    'Reservation no longer needed', 'Booking no later than Friday', 'Reserva no necesaria', 'Reserva no requerida']) {
    assert.equal(plans.hasBookingReference(label), false);
  }
});

test('tight references never enter a copy or preview through selected labels', async () => {
  const trip = original();
  const sample = 'SAMPLE' + '7'.repeat(4);
  trip.title = 'Record locator:' + sample;
  trip.destinations.push('Booking ID=' + sample);
  trip.days[0].visits[0].name = 'Booking ref#' + sample;
  trip.days[0].visits[0].location = 'Reservation-' + sample;
  trip.days[0].visits[0].city = 'Confirmation=' + sample;
  trip.checklist[1].title = 'Record locator#' + sample;
  trip.routeData.days[0].origin = 'PNR:' + sample;
  trip.routeData.days[0].returnTo = 'ReservationID-' + sample;
  const selected = { ...options, tasks: true, locations: true };
  assert.equal(plans.copyName(trip), 'New trip');
  for (const plan of [plans.previewDuplicate(trip, selected), await plans.duplicateTrip(trip, selected)]) {
    assert.ok(!JSON.stringify(plan).includes(sample));
    assert.equal(plan.days[0].visits[0].name, 'Unnamed activity');
    assert.equal(plan.checklist.length, 0);
  }
  await assert.rejects(plans.duplicateTrip(trip, { ...selected, title: trip.title }), /booking details/);
});

test('ordinary booking language survives in every selected part of a trip', async () => {
  const source = original();
  source.title = 'Reservation desk tour';
  source.destinations = ['Reservation Island', 'Booking office'];
  const [first, second] = source.days[0].visits;
  first.name = 'Dinner (reservation required)';
  first.location = 'Reservation desk tour';
  first.city = 'Reservation Island';
  second.name = 'Booking office';
  const route = source.routeData.days[0];
  route.origin = 'Booking office';
  route.returnTo = 'Reservation desk';
  source.checklist[1].title = 'Print booking confirmation';
  const title = plans.copyName(source);
  assert.equal(title, 'Copy of Reservation desk tour');
  const selected = { ...options, title, tasks: true, locations: true };
  for (const copy of [plans.previewDuplicate(source, selected), await plans.duplicateTrip(source, selected)]) {
    assert.deepEqual(copy.destinations, source.destinations);
    assert.deepEqual(copy.days[0].visits.map(v => v.name), [first.name, second.name]);
    assert.equal(copy.days[0].visits[0].location, first.location);
    assert.equal(copy.days[0].visits[0].city, first.city);
    assert.equal(copy.routeData.days[0].origin, route.origin);
    assert.equal(copy.routeData.days[0].returnTo, route.returnTo);
    assert.equal(copy.routeData.legs.length, source.routeData.legs.length);
    assert.deepEqual(copy.checklist.map(task => task.title), ['Print booking confirmation']);
  }
  for (const phrase of ['Check booking details', 'Confirm reservation with hotel', 'Reservation required',
    'Booking confirmation', 'Reservation desk', ['Booking', 'office'].join(': '), 'Confirmation pending']) {
    assert.equal(plans.hasBookingReference(phrase), false, phrase);
    assert.equal(plans.previewDuplicate(source, { ...options, title: phrase }).title, phrase);
  }
});

test('clear identifiers with no digits are excluded from a copy without echoing the private value', () => {
  const letters = ['FIC', 'TIVE'].join('');
  for (const prefix of ['PNR ', 'Booking ref ', 'Reservation ID ', 'Record locator ', 'Confirmation #', 'Booking: ', 'Booking confirmation ']) {
    assert.ok(plans.hasBookingReference(prefix + letters));
  }
  const source = original();
  source.title = 'PNR ' + letters;
  source.destinations.push('Booking ref ' + letters);
  source.days[0].visits[0].location = 'Confirmation #' + letters;
  source.checklist[1].title = 'Reservation ID ' + letters;
  const summary = plans.inspectDuplicate(source, { ...options, tasks: true, locations: true });
  assert.deepEqual(summary.excluded, { labels: 3, tasks: 1 });
  assert.ok(!JSON.stringify(summary).includes(letters));
  assert.deepEqual(plans.inspectDuplicate(source, options).excluded, { labels: 2, tasks: 0 });
});

test('one hosted dialog keeps an insert identity while a later dialog can create the same plan', async () => {
  const source = original();
  const first = { ...options, attemptId: crypto.randomUUID() };
  const second = { ...options, attemptId: crypto.randomUUID() };
  const copy = await plans.duplicateTrip(source, first);
  assert.equal((await plans.duplicateTrip(source, { ...first })).tripId, copy.tripId);
  assert.equal((await plans.duplicateTrip(source, { ...first, title: 'Renamed', locations: true })).tripId, copy.tripId);
  assert.notEqual((await plans.duplicateTrip(source, second)).tripId, copy.tripId);
  assert.ok(!JSON.stringify(copy).includes(first.attemptId));
  for (const attemptId of ['', null, 3, {}, 'bad/path', 'x'.repeat(101)]) {
    await assert.rejects(plans.duplicateTrip(source, { ...options, attemptId }), TypeError);
  }
});

test('ISO date ranges and scheduled times are retained, while a phone next to a date remains private', async () => {
  const source = original();
  const title = 'Outing 2032-03-01 - 2032-03-08';
  source.destinations = [title];
  const first = source.days[0].visits[0];
  first.name = 'Ferry 2032-03-01 09:00';
  first.location = 'Pier 2032-03-01 08:30';
  source.checklist[1].title = 'Call ahead 2032-03-01 08:15';
  for (const copy of [plans.previewDuplicate(source, { ...options, title, tasks: true, locations: true }),
    await plans.duplicateTrip(source, { ...options, title, tasks: true, locations: true })]) {
    assert.equal(copy.title, title);
    assert.deepEqual(copy.destinations, [title]);
    assert.equal(copy.days[0].visits[0].name, first.name);
    assert.equal(copy.days[0].visits[0].location, first.location);
    assert.equal(copy.checklist[0].title, source.checklist[1].title);
  }
  const phone = ['+1', '202', '555', '0124'].join(' ');
  assert.throws(() => plans.previewDuplicate(source, { ...options, title: title + ' ' + phone }), /contact/);
});
