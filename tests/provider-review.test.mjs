import assert from 'node:assert/strict';
import test from 'node:test';
import { addVisit, addExpense, createTrip, toBackup, fromBackup } from '../src/domain/trips.mjs';
import { activeReservation, saveReservation } from '../src/domain/reservations.mjs';
import { reminders, preparation, saveTask } from '../src/domain/checklist.mjs';
import { forecast } from '../src/domain/forecast.mjs';
import {
  readConfirmation, reviewConfirmation, planCancellation, setDeadlineReminder, disableReservationReminders,
} from '../src/domain/provider-review.mjs';

function setup() {
  const startDate = '2038-07-09';
  let trip = createTrip({ title: 'Sunset', startDate, endDate: startDate, currency: 'EUR', participants: ['Kai', 'Lee'] });
  const dayId = trip.days[0].dayId;
  trip = addVisit(trip, dayId, {
    name: 'Dinner', time: '20:00', timeZone: 'Europe/Paris', estimateMinor: 8000,
  });
  const visitId = trip.days[0].visits[0].visitId;
  trip = addExpense(trip, dayId, { description: 'Advance', plannedItemId: visitId, amountMinor: 4000 });
  const wanted = { date: startDate, time: '20:00', timeZone: 'Europe/Paris', deadline: '2038-07-06T18:30',
    attendeeIds: trip.participants.map(p => p.id), total: '130.90', deposit: '40', penalty: '32' };
  return { trip, dayId, visitId, wanted };
}

const text = [
  'Private unstructured line', 'Status: Confirmed', 'Date: 2038-07-09', 'Time: 20:00',
  'Time zone: Europe/Paris', 'Attendees: kai, Lee', 'Total: EUR 130.90', 'Deposit: 40 EUR',
  'Potential penalty: EUR 32', 'Cancellation deadline: 2038-07-06 18:30',
  'Reference: private-number', 'Link: https://invalid.example/', 'Notes: hidden',
].join('\r\n');

test('only supported confirmation fields survive parsing and saving needs explicit approval', () => {
  const { trip, dayId, visitId, wanted } = setup();
  const before = structuredClone(trip);
  assert.deepEqual(readConfirmation(trip, text), wanted);
  const review = reviewConfirmation(trip, dayId, { ...wanted, visitId, remind: true });
  assert.equal(review.dueMinor, 9090);
  assert.deepEqual(review.attendees, ['Kai', 'Lee']);
  assert.throws(() => review.approve(), /verify/i);
  assert.throws(() => review.approve('true'), /verify/i);
  assert.deepEqual(trip, before);
  const saved = review.approve(true);
  const record = saved.reservations[0];
  assert.equal(record.status, 'confirmed');
  assert.equal(record.providerReference, '');
  assert.deepEqual([record.amountMinor, record.depositMinor, record.penaltyMinor], [13090, 4000, 3200]);
  assert.deepEqual(saved.expenses, trip.expenses);
  assert.equal(forecast(saved).forecastMinor, 13090);
  assert.doesNotMatch(JSON.stringify(saved), /private-number|unstructured|invalid.example|hidden/);
  assert.deepEqual(reminders(saved), [{ owner: 'Kai', due: wanted.deadline, zone: wanted.timeZone }]);
  assert.throws(() => reviewConfirmation(saved, dayId, { ...wanted, visitId }));
});

test('missing, duplicate, malformed or foreign prices and unknown attendees are never guessed', () => {
  const { trip, dayId, visitId, wanted } = setup();
  const fields = readConfirmation(trip, [
    'Date: 2038-02-30', 'Time: 25:00', 'Time zone: unsafe/link', 'Attendees: Kai, Stranger',
    'Total: EUR 2.55', 'Total cost: EUR 7', 'Penalty: USD 10', 'Deposit: 0',
  ].join('\n'));
  assert.deepEqual(fields, { date: '', time: '', timeZone: '', deadline: '', attendeeIds: [],
    total: '', penalty: '', deposit: '' });
  assert.equal(readConfirmation(trip, 'Currency: EUR\nDeposit: 0').deposit, '0');
  assert.equal(readConfirmation(trip, 'Total: EUR 12.999').total, '');
  assert.equal(readConfirmation(trip, 'Currency: USD\nTotal: EUR 900').total, '');
  assert.throws(() => readConfirmation(trip, 'Status: Cancellation requested'), /provider/i);
  assert.throws(() => readConfirmation(trip, text + '\nStatus: Canceled'), /provider/i);
  assert.throws(() => readConfirmation(trip, 'x'.repeat(17000)));
  for (const patch of [
    { visitId: 'other' }, { attendeeIds: [] }, { attendeeIds: ['other'] }, { penalty: '' }, { total: '2' },
    { date: '2038-07-10' }, { deadline: '', remind: true }, { status: 'canceled' }, { providerReference: 'x' },
  ]) assert.throws(() => reviewConfirmation(trip, dayId, { ...wanted, visitId, ...patch }));
  assert.deepEqual(trip.reservations, undefined);
});

test('a local cancellation plan leaves the provider status, payment and deadline intact', () => {
  const { trip, dayId, visitId, wanted } = setup();
  const saved = reviewConfirmation(trip, dayId, { ...wanted, visitId, remind: true }).approve(true);
  const id = saved.reservations[0].reservationId;
  const planned = planCancellation(saved, id, true);
  assert.equal(activeReservation(planned, visitId).cancellationPlanned, true);
  assert.deepEqual(forecast(planned), forecast(saved));
  assert.deepEqual(planned.expenses, saved.expenses);
  assert.deepEqual(reminders(planned), reminders(saved));
  assert.equal(Object.hasOwn(toBackup(planned).trip.reservations[0], 'cancellationPlanned'), false);
  assert.deepEqual(planCancellation(planned, id, false), saved);
  const canceled = saveReservation(planned, { ...planned.reservations[0], status: 'canceled', feeMinor: 500 });
  assert.equal(canceled.reservations[0].cancellationPlanned, undefined);
  assert.equal(activeReservation(canceled, visitId), undefined);
  assert.deepEqual(reminders(canceled), []);
  assert.throws(() => planCancellation(canceled, id, true));
});

test('reminder consent defaults off, can be revoked and stays off across edits and reload', () => {
  const { trip, dayId, visitId, wanted } = setup();
  const saved = reviewConfirmation(trip, dayId, { ...wanted, visitId }).approve(true);
  const id = saved.reservations[0].reservationId;
  assert.deepEqual(reminders(saved), []);
  const on = setDeadlineReminder(saved, id, true);
  const waived = saveTask(on, { reservationId: id, status: 'waived' });
  const off = setDeadlineReminder(waived, id, false);
  assert.equal(preparation(off)[0].status, 'waived');
  const again = setDeadlineReminder(off, id, true);
  assert.equal(reminders(again).length, 1);
  const disabled = setDeadlineReminder(again, id, false);
  const changed = saveReservation(disabled, { ...saved.reservations[0], deadline: '2038-07-08T09:00' });
  assert.deepEqual(reminders(fromBackup(toBackup(changed))), []);
  assert.deepEqual(changed.expenses, saved.expenses);
});

test('the review cannot be mutated into a different charge or guest list before approval', () => {
  const { trip, dayId, visitId, wanted } = setup();
  const review = reviewConfirmation(trip, dayId, { ...wanted, visitId });
  assert.throws(() => { review.amountMinor = 0; });
  assert.throws(() => review.attendees.splice(0, 1));
  assert.equal(review.attendeeIds, undefined);
  const confirmed = review.approve(true);
  assert.equal(confirmed.reservations[0].amountMinor, 13090);
  assert.equal(confirmed.reservations[0].attendeeIds.length, 2);
});

test('turning off all reservation reminders preserves unrelated tasks and clears future alerts', () => {
  const { trip, dayId, visitId, wanted } = setup();
  const first = reviewConfirmation(trip, dayId, { ...wanted, visitId, remind: true }).approve(true);
  const both = addVisit(first, dayId, { name: 'Show' });
  const show = both.days[0].visits[1].visitId;
  const second = reviewConfirmation(both, dayId, { ...wanted, visitId: show, remind: true }).approve(true);
  const prepared = saveTask(second, { title: 'Pack', daysBefore: 1, time: '08:00', zone: 'UTC', remind: true });
  assert.equal(reminders(prepared).length, 3);
  const disabled = disableReservationReminders(prepared);
  assert.deepEqual(reminders(disabled), [{ owner: 'Unassigned', zone: 'UTC', due: '2038-07-08T08:00' }]);
  assert.deepEqual(disabled.reservations, second.reservations);
  assert.equal(reminders(prepared).length, 3);
});
