import test from 'node:test';
import assert from 'node:assert/strict';
import { addExpense, addVisit, createTrip } from '../src/domain/trips.mjs';
import { saveReservation, recordRefund } from '../src/domain/reservations.mjs';
import { saveTask } from '../src/domain/checklist.mjs';
import { confirmVisit, postponeVisit } from '../src/domain/visits.mjs';
import { configureRoute } from '../src/domain/routes.mjs';
import { setPlanning } from '../src/domain/ideas.mjs';
import { approveCharge, previewCharge } from '../src/domain/reconciliation.mjs';
import { tripOverview } from '../src/domain/overview.mjs';

function plan(date = '2030-03-01') {
  return createTrip({ title: 'Spring', startDate: date, endDate: date, currency: 'USD', budgetMinor: 10000 });
}

function stop(trip, name, time, timeZone, estimateMinor = null) {
  return addVisit(trip, trip.days[0].dayId, { name, time, timeZone, estimateMinor });
}

function reserve(trip, index, deadline, changes = {}) {
  const { dayId, date, visits } = trip.days[0];
  const { visitId, time, timeZone } = visits[index];
  return saveReservation(trip, {
    visitId, dayId, date, time, timeZone, attendeeIds: [trip.participants[0].id], status: 'confirmed',
    deadline, amountMinor: 1500, depositMinor: 0, penaltyMinor: 0, feeMinor: 0,
    providerReference: 'Private code', paymentIds: [], ...changes,
  });
}

test('compare stops and deadlines by instant across midnight, preserving order when instants tie', () => {
  let trip = stop(plan(), 'West', '10:00', 'America/Los_Angeles');
  trip = stop(trip, 'East', '16:00', 'Asia/Tokyo');
  trip = stop(trip, 'Second', '07:00', 'UTC');
  trip = reserve(trip, 0, '2030-03-01T02:00');
  trip = reserve(trip, 1, '2030-03-01T08:00');
  const before = structuredClone(trip);
  const summary = tripOverview(trip);
  const current = summary.at(Date.parse('2030-02-28T22:59Z'));
  assert.equal(current.stop.name, 'East');
  assert.equal(current.nextDeadline.reservationId, trip.reservations[1].reservationId);
  assert.equal(current.overdue, 0);
  const after = summary.at(Date.parse('2030-03-01T07:01Z'));
  assert.equal(after.stop.name, 'West');
  assert.equal(after.nextDeadline.reservationId, trip.reservations[0].reservationId);
  assert.equal(after.overdue, 1);
  assert.equal(after.task.reservationId, trip.reservations[1].reservationId);
  assert.doesNotMatch(JSON.stringify(after), /Private code/);
  assert.deepEqual(trip, before);
});

test('skip completed visits, pending stops and completed trips and inherit the day zone', () => {
  let trip = stop(plan(), 'Finished', '07:00', 'UTC');
  trip = stop(trip, 'Deferred', '08:00', 'UTC');
  trip = stop(trip, 'Open', '09:00', '');
  const { dayId, visits } = trip.days[0];
  trip = confirmVisit(trip, visits[0].visitId, { actualDate: '2030-03-01' });
  trip = postponeVisit(trip, visits[1].visitId);
  trip = configureRoute(trip, { days: [{ dayId, timeZone: 'Asia/Tokyo' }] });
  const now = Date.parse('2030-02-28T23:59Z');
  const stopInfo = tripOverview(trip).at(now).stop;
  assert.equal(stopInfo.name, 'Open');
  assert.equal(stopInfo.zone, 'Asia/Tokyo');
  assert.equal(tripOverview(trip).at(now + 120000).stop, null);
  assert.equal(tripOverview(setPlanning(trip, { stage: 'Completed' })).at(now).stop, null);
});

for (const [date, time] of [['2030-03-10', '02:30'], ['2030-11-03', '01:30']]) {
  test('flag a missing or repeated local clock instead of inventing a deadline at ' + date, () => {
    const zone = 'America/New_York';
    let trip = stop(plan(date), 'Museum', time, zone);
    trip = reserve(trip, 0, date + 'T' + time);
    const info = tripOverview(trip).at(Date.parse(date + 'T06:00Z'));
    assert.equal(info.stop.problem, 'clock');
    assert.equal(info.nextDeadline.problem, 'clock');
    assert.equal(info.unknownTasks, 1);
    assert.equal(info.overdue, 0);
  });
}

test('a blank trip and an undated outline leave dates and missing prices unknown', () => {
  const empty = tripOverview(createTrip({ title: 'Later' }));
  assert.equal(empty.plan.remainingMinor, null);
  assert.equal(empty.plan.forecastMinor, null);
  assert.equal(empty.at(0).stop, null);
  assert.equal(empty.at(0).nextDeadline, null);
  assert.equal(empty.at(0).task, null);
  let trip = createTrip({ title: 'Outline', relativeDays: 1, currency: 'USD', budgetMinor: 1000 });
  trip = stop(trip, 'Unscheduled', '', '');
  trip = saveTask(trip, { title: 'Book', daysBefore: 1, time: '10:00', zone: 'UTC' });
  const summary = tripOverview(trip);
  assert.equal(summary.at(0).stop.problem, 'date');
  assert.equal(summary.at(0).unknownTasks, 1);
  assert.equal(summary.at(0).overdue, 0);
  assert.equal(summary.plan.projectedRemainingMinor, null);
  assert.equal(summary.plan.remainingMinor, 1000);
});

test('ignore waived, completed and canceled records, distinguish unknown deadlines from past due', () => {
  let trip = stop(plan(), 'Bookshop', '14:00', 'UTC');
  trip = stop(trip, 'Canceled', '15:00', 'UTC');
  trip = reserve(trip, 0, '');
  trip = reserve(trip, 1, '2030-02-27T10:00', { status: 'canceled' });
  for (const status of ['done', 'waived', 'open']) {
    trip = saveTask(trip, { title: status, status, daysBefore: 1, time: '15:30', zone: 'Asia/Tokyo' });
  }
  const summary = tripOverview(trip);
  assert.equal(summary.at(Date.parse('2030-02-28T06:29Z')).overdue, 0);
  const info = summary.at(Date.parse('2030-02-28T06:31Z'));
  assert.equal(info.overdue, 1);
  assert.equal(info.task.taskId, trip.checklist[2].taskId);
  assert.equal(info.nextDeadline.problem, 'date');
  assert.equal(info.bookingCount, 1);
});

test('actual money nets refunds and converted receipt totals while projections account for unpaid commitments', () => {
  let trip = stop(plan(), 'Tour', '12:00', 'UTC', 3000);
  const { dayId, date } = trip.days[0];
  trip = addExpense(trip, dayId, { description: 'Tour payment', amountMinor: 1500, date });
  const { expenseId } = trip.expenses[0];
  trip = reserve(trip, 0, '', { paymentIds: [expenseId] });
  trip = recordRefund(trip, trip.reservations[0].reservationId,
    { expenseId, refundId: 'credit', date, amountMinor: 200 });
  const payerId = trip.participants[0].id;
  const review = previewCharge(trip, {
    expenseId: 'meal', payment: { dayId, description: 'Food', payerId, budgetOwnerId: payerId },
    entry: { entryId: 'receipt', kind: 'final', currency: 'EUR', subtotalMinor: 1000,
      tipMinor: 150, rate: '1.125', date, rateDate: date },
  });
  trip = approveCharge(trip, review, { confirmed: true });
  const { plan: totals } = tripOverview(trip);
  assert.equal(totals.currency, 'USD');
  assert.equal(totals.paidMinor, 2594);
  assert.equal(totals.remainingMinor, 7406);
  assert.equal(totals.projectedRemainingMinor, 7206);
  assert.equal(totals.committedMinor, 200);
});

test('zero estimates stay known, missing route fares keep the projected balance unknown', () => {
  const free = stop(plan(), 'Free', '12:00', 'UTC', 0);
  assert.equal(tripOverview(free).plan.projectedRemainingMinor, 10000);
  const withFare = stop(free, 'Also free', '13:00', 'UTC', 0);
  assert.equal(tripOverview(withFare).plan.projectedRemainingMinor, null);
});

test('an earlier flexible day stays visible before a later timed stop without choosing a time zone', () => {
  let trip = createTrip({ title: 'Flexible', startDate: '2030-03-01', endDate: '2030-03-02' });
  trip = stop(trip, 'Market', '', 'UTC');
  trip = addVisit(trip, trip.days[1].dayId, { name: 'Gallery', time: '08:30', timeZone: 'Asia/Tokyo' });
  const summary = tripOverview(trip);
  const first = summary.at(Date.parse('2030-02-28T12:00Z')).stop;
  assert.equal(first.name, 'Market');
  assert.equal(first.problem, 'time');
  assert.equal(summary.at(Date.parse('2030-03-02T00:01Z')).stop, null);
  const unknown = stop(plan(), 'Tentative', '01:00', '');
  assert.equal(tripOverview(unknown).at(Date.parse('2030-02-28T12:00Z')).stop.problem, 'zone');
});

test('the next stop uses the confirmed time and date while retaining the original visit editor', () => {
  const start = createTrip({ title: 'Moving slots', startDate: '2030-03-01', endDate: '2030-03-02', currency: 'EUR' });
  const trip = stop(stop(start, 'Museum', '11:00', 'UTC'), 'Walk', '12:00', 'UTC');
  for (const date of ['2030-03-01', '2030-03-02']) {
    const overview = tripOverview(reserve(trip, 0, '', { date, time: '15:00', timeZone: 'Europe/Paris' }));
    assert.equal(overview.at(Date.parse('2030-03-01T10:00Z')).stop.name, 'Walk');
    const next = overview.at(Date.parse(date + 'T13:30Z')).stop;
    assert.equal(next.name, 'Museum');
    assert.equal(next.offset, 0);
    assert.equal(next.date, date);
    assert.equal(next.zone, 'Europe/Paris');
    assert.equal(next.time, '15:00');
    assert.equal(next.instant, Date.parse(date + 'T14:00Z'));
    assert.equal(overview.at(next.instant + 60000).stop, null);
  }
});

test('completed trips suppress outstanding preparation and cancellation reminders without erasing records', () => {
  const trip = reserve(stop(plan(), 'Museum', '10:00', 'UTC'), 0, '2030-02-28T10:00');
  const before = setPlanning(trip, { stage: 'Completed' });
  const after = tripOverview(before).at(Date.parse('2030-03-01T11:00Z'));
  assert.equal(after.nextDeadline, null);
  assert.equal(after.pastBookings, 0);
  assert.equal(after.task, null);
  assert.equal(after.overdue, 0);
  assert.equal(before.reservations.length, 1);
  assert.equal(tripOverview(trip).at(Date.parse('2030-03-01T11:00Z')).overdue, 1);
});

test('unknown task takes priority over a future deadline until a task is overdue', () => {
  let trip = createTrip({ title: 'Spring', startDate: '2030-03-10', endDate: '2030-03-10' });
  trip = saveTask(trip, { title: 'Known', daysBefore: 5, time: '09:00', zone: 'UTC' });
  trip = saveTask(trip, { title: 'Skipped hour', daysBefore: 0, time: '02:30', zone: 'America/New_York' });
  const summary = tripOverview(trip);
  const before = summary.at(Date.parse('2030-03-04T12:00Z'));
  assert.equal(before.unknownTasks, 1);
  assert.equal(before.task.problem, 'clock');
  const after = summary.at(Date.parse('2030-03-06T12:00Z'));
  assert.equal(after.overdue, 1);
  assert.notEqual(after.task.taskId, before.task.taskId);
  assert.equal(after.unknownTasks, 1);
});
