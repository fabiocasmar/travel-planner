import test from 'node:test';
import assert from 'node:assert/strict';
import { addVisit, createTrip, fromBackup, toBackup, updateTrip } from '../src/domain/trips.mjs';
import { datedCopy } from '../src/domain/ideas.mjs';
import { saveReservation, removeReservation } from '../src/domain/reservations.mjs';
import { preparation, reminders, saveTask, addSuggestions } from '../src/domain/checklist.mjs';

const zone = 'Europe/Paris';
const manual = { title: 'Check document details in private', daysBefore: 2, time: '09:15', zone, remind: true };

test('dates anchor tasks to the chosen local clock across a DST change and remap owners on copy', async () => {
  const idea = createTrip({ title: 'Spring', participants: ['One', 'Two'] });
  const source = saveTask(idea, { ...manual, ownerId: idea.participants[1].id });
  assert.equal(preparation(source)[0].due, null);
  assert.deepEqual(reminders(source), []);
  const dated = await datedCopy(source, { startDate: '2030-04-01', endDate: '2030-04-02' });
  const [task] = preparation(dated);
  assert.equal(task.due, '2030-03-30T09:15');
  assert.notEqual(task.taskId, source.checklist[0].taskId);
  assert.equal(task.ownerId, dated.participants[1].id);
  const changed = updateTrip(dated, { startDate: '2030-04-04', endDate: '2030-04-05' });
  assert.deepEqual(reminders(changed), [{ owner: 'Two', due: '2030-04-02T09:15', zone }]);
  assert.equal(preparation(dated)[0].due, task.due);
  assert.deepEqual(fromBackup(toBackup(changed)).checklist, changed.checklist);
  assert.throws(() => updateTrip(changed, { participants: ['One'] }), /owner/);
  const reversed = updateTrip(changed, { participants: ['Two', 'One'] });
  assert.equal(reminders(reversed)[0].owner, 'Two');
});

test('suggestions can be added once, a manual task can be completed, waived and reopened', () => {
  const trip = createTrip({ title: 'Short break', startDate: '2030-04-05', endDate: '2030-04-06' });
  const ready = addSuggestions(addSuggestions(saveTask(trip, manual), zone), zone);
  assert.equal(preparation(ready).length, 8);
  const taskId = ready.checklist[0].taskId;
  let next = ready;
  for (const status of ['done', 'waived', 'open']) {
    next = saveTask(next, { taskId, status });
    assert.equal(reminders(next).length, status === 'open' ? 1 : 0);
    assert.deepEqual(next.expenses, []);
  }
  for (const patch of [{ ownerId: 'unknown' }, { daysBefore: -2 }, { zone: 'Nowhere' },
    { time: '30:31' }, { remind: 'yes' }, { status: 'paid' }, { taskId: 'missing' }]) {
    assert.throws(() => saveTask(next, { taskId, ...patch }));
  }
  const broken = toBackup(ready);
  broken.trip.checklist.push(broken.trip.checklist[0]);
  assert.throws(() => fromBackup(broken), /Duplicate/);
});

test('live cancellation deadlines stay fixed when dates move and never change the booking', () => {
  let trip = createTrip({ title: 'Gallery', currency: 'EUR', startDate: '2030-04-05', endDate: '2030-04-06' });
  const { dayId, date } = trip.days[0];
  trip = addVisit(trip, dayId, { name: 'Entry' });
  const deadline = '2030-04-02T12:30';
  trip = saveReservation(trip, {
    visitId: trip.days[0].visits[0].visitId, dayId, date, time: '14:00', timeZone: zone,
    attendeeIds: [trip.participants[0].id], status: 'confirmed', deadline,
    amountMinor: 1500, depositMinor: 0, penaltyMinor: 500, feeMinor: 0,
    providerReference: 'Private token', paymentIds: [],
  });
  const [fixed] = preparation(trip);
  const [record] = trip.reservations;
  const { reservationId } = record;
  assert.equal(fixed.due, deadline);
  const flagged = saveTask(trip, { reservationId, remind: true });
  assert.equal(reminders(flagged)[0].due, deadline);
  const moved = updateTrip(flagged, { startDate: '2030-04-09', endDate: '2030-04-10' });
  assert.equal(preparation(moved)[0].due, deadline);
  const completed = saveTask(moved, { reservationId, status: 'done' });
  assert.deepEqual(completed.reservations, trip.reservations);
  assert.deepEqual(reminders(completed), []);
  const edited = saveReservation(completed, { ...record, deadline: '2030-04-01T10:30' });
  assert.equal(preparation(edited)[0].status, 'open');
  assert.equal(preparation(edited)[0].due, '2030-04-01T10:30');
  assert.deepEqual(preparation(saveReservation(edited, { ...record, status: 'canceled' })), []);
  assert.deepEqual(preparation(removeReservation(edited, record.reservationId)), []);
  assert.throws(() => saveTask(moved, { reservationId, daysBefore: 5 }));
});
