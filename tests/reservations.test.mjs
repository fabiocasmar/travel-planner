import test from 'node:test';
import assert from 'node:assert/strict';
import { addVisit, addExpense, createTrip, fromBackup, toBackup, updateTrip } from '../src/domain/trips.mjs';
import { moveVisit, postponeVisit, undoRoute, visitWarnings } from '../src/domain/visits.mjs';
import { configureRoute, validateRoute } from '../src/domain/routes.mjs';
import { makeProposal, previewProposal, approveProposal } from '../src/domain/proposals.mjs';
import { forecast, forecastExport, setCommitment } from '../src/domain/forecast.mjs';
import { ledgerSummary, correctExpense, splitEqually } from '../src/domain/ledger.mjs';
import {
  activeReservation, saveReservation, removeReservation, recordRefund, reservationConflict, reservationPayment,
} from '../src/domain/reservations.mjs';

function plan() {
  let trip = createTrip({
    title: 'Visit', startDate: '2038-04-01', endDate: '2038-04-02', currency: 'EUR', participants: ['First', 'Second'],
  });
  const [a, b] = trip.days;
  trip = addVisit(trip, a.dayId, { name: 'Gallery', time: '11:00', timeZone: 'UTC', durationMinutes: 20, estimateMinor: 10000 });
  const visit = trip.days[0].visits[0];
  const input = {
    visitId: visit.visitId, dayId: a.dayId, date: a.date, time: visit.time, timeZone: visit.timeZone,
    attendeeIds: [trip.participants[0].id], status: 'confirmed', deadline: '2038-03-31T10:00',
    amountMinor: 10000, depositMinor: 4000, penaltyMinor: 1000, feeMinor: 0,
    providerReference: 'Local private value', paymentIds: [],
  };
  return { trip, a, b, visit, input };
}

test('moving and postponing a confirmed visit warn without changing provider details, and undo retains the link', () => {
  const { trip, b, visit, input } = plan();
  const saved = saveReservation(trip, input);
  assert.match(visitWarnings(saved, b.dayId, visit), /reservation/i);
  assert.throws(() => moveVisit(saved, visit.visitId, b.dayId), /reservation/i);
  const moved = moveVisit(saved, visit.visitId, b.dayId, { confirmed: true });
  const item = activeReservation(moved, visit.visitId);
  assert.equal(item.date, input.date);
  assert.equal(item.time, input.time);
  assert.match(reservationConflict(moved, item), /reservation/i);
  const adjusted = saveReservation(moved, { ...item, dayId: b.dayId, date: b.date });
  assert.equal(reservationConflict(adjusted, adjusted.reservations[0]), '');
  const pending = postponeVisit(adjusted, visit.visitId, { confirmed: true });
  assert.match(reservationConflict(pending, pending.reservations[0]), /provider/i);
  const undone = undoRoute(saved);
  assert.equal(undone.pendingVisits[0].visitId, visit.visitId);
  assert.equal(undone.reservations[0].providerReference, input.providerReference);
});

test('chat changes cannot move a confirmed stop or leak private details and a late arrival blocks the route', async () => {
  const { trip, a, b, visit, input } = plan();
  const saved = saveReservation(trip, input);
  const access = { now: Date.parse('2038-03-01T12:00Z'), canEdit: true };
  const change = makeProposal(saved, [{ type: 'moveVisit', visitId: visit.visitId, dayId: b.dayId }], 'move');
  const preview = await previewProposal(saved, change, access);
  assert.match(preview.blockers.join(' '), /reservation/i);
  assert.doesNotMatch(JSON.stringify(preview), /Local private value|attendeeIds|providerReference/);
  await assert.rejects(approveProposal(saved, preview, access));
  const late = configureRoute(saved, { days: [{ dayId: a.dayId, startTime: '11:15', timeZone: 'UTC' }] });
  assert.equal(validateRoute(late, a).status, 'blocked');
  assert.equal(saved.reservations[0].time, input.time);
  const backup = toBackup(saved);
  assert.doesNotMatch(JSON.stringify(backup), /Local private value/);
  assert.deepEqual(fromBackup(backup).reservations, [{ ...saved.reservations[0], providerReference: '' }]);
  assert.equal(saved.reservations[0].providerReference, input.providerReference);
});

test('a cancellation releases the estimate and keeps confirmed fees separate from possible penalties', () => {
  const { trip, input } = plan();
  const saved = saveReservation(trip, input);
  assert.equal(forecast(saved).forecastMinor, 10000);
  assert.equal(forecast(saved).committedMinor, 10000);
  const canceled = saveReservation(saved, { ...saved.reservations[0], status: 'canceled' });
  assert.equal(forecast(canceled).forecastMinor, 0);
  assert.equal(activeReservation(canceled, input.visitId), undefined);
  const penalty = saveReservation(canceled, { ...canceled.reservations[0], feeMinor: 500 });
  assert.equal(forecast(penalty).forecastMinor, 500);
  assert.equal(penalty.expenses.length, 0);
  assert.deepEqual(removeReservation(canceled, canceled.reservations[0].reservationId).reservations, []);
});

test('an imported payment covers a linked reservation and commitment once, and a refund restores the exact shares', () => {
  const { trip, a, input } = plan();
  const paid = addExpense(trip, a.dayId, { description: 'Pass', expenseId: 'ticket', amountMinor: 10000,
    allocations: splitEqually(10000, trip.participants.map(p => p.id)), reimburse: true });
  const manual = setCommitment(paid, { dayId: a.dayId, kind: 'visit', itemId: input.visitId, label: 'Gallery',
    remainingMinor: 0, released: true, paymentIds: ['ticket'] });
  const saved = saveReservation(manual, { ...input, paymentIds: ['ticket'] });
  const item = saved.reservations[0];
  assert.equal(reservationPayment(saved, item).status, 'Paid');
  assert.equal(forecast(saved).forecastMinor, 10000);
  assert.deepEqual(saved.expenses, paid.expenses);
  const canceled = saveReservation(saved, { ...item, status: 'canceled' });
  assert.equal(forecast(canceled).forecastMinor, 10000);
  const refund = { expenseId: 'ticket', refundId: 'refund-A', date: '2038-04-03', amountMinor: 1001 };
  const partial = recordRefund(canceled, item.reservationId, refund);
  assert.equal(ledgerSummary(partial).spentMinor, 8999);
  assert.equal(forecast(partial).paidMinor, 8999);
  assert.equal(forecastExport(partial).allocations.reduce((n, owner) => n + owner.amountMinor, 0), 8999);
  assert.deepEqual(recordRefund(partial, item.reservationId, refund), partial);
  assert.throws(() => recordRefund(partial, item.reservationId, { ...refund, refundId: 'refund-B', amountMinor: 9000 }));
  assert.throws(() => removeReservation(partial, item.reservationId));
  const full = recordRefund(partial, item.reservationId, { ...refund, refundId: 'refund-C', amountMinor: 8999 });
  assert.equal(reservationPayment(full, full.reservations[0]).status, 'Refunded');
  assert.equal(forecast(full).forecastMinor, 0);
  assert.equal(ledgerSummary(full).spentMinor, 0);
  assert.deepEqual(ledgerSummary(full).debts, []);
  assert.deepEqual(full.expenses, paid.expenses);
  assert.equal(forecast(fromBackup(toBackup(full))).forecastMinor, 0);
  assert.throws(() => correctExpense(full, 'ticket', { amountMinor: 9999, allocations: undefined }));
});

test('invalid references and ambiguous provider data never enter a trip or restored copy', () => {
  const { trip, input } = plan();
  const saved = saveReservation(trip, input);
  assert.throws(() => saveReservation(saved, input));
  assert.throws(() => updateTrip(saved, { participants: ['Second'] }));
  assert.throws(() => updateTrip(saved, { currency: 'USD' }));
  for (const patch of [
    { attendeeIds: [] }, { attendeeIds: ['missing'] }, { visitId: 'missing' }, { dayId: 'foreign' },
    { date: '2038-04-32' }, { time: '24:00' }, { deadline: '2038-10-01T12:00' }, { timeZone: 'Wrong' },
    { amountMinor: -1 }, { feeMinor: 10 }, { depositMinor: 11000 }, { paymentIds: ['other'] },
    { providerReference: {} }, { status: 'unknown' }, { metadata: {} },
  ]) {
    const envelope = toBackup(saved);
    Object.assign(envelope.trip.reservations[0], patch);
    assert.throws(() => fromBackup(envelope));
  }
});
