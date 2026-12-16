import { paymentTargets } from './forecast.mjs';
import { reservationCost } from './reserved-stops.mjs';
import { validateTrip } from './trips.mjs';

export { activeReservation, reservationConflict } from './reserved-stops.mjs';

function find(trip, id) {
  const record = trip.reservations?.find(r => r.reservationId === id);
  if (!record) throw new TypeError('Choose a reservation in this trip.');
  return record;
}

export function saveReservation(trip, input) {
  const next = structuredClone(trip);
  const records = next.reservations ??= [];
  if (input.reservationId) {
    const record = find(next, input.reservationId);
    if (input.visitId !== record.visitId) throw new TypeError('Keep the original activity.');
    const previous = [record.deadline, record.timeZone];
    Object.assign(record, structuredClone(input), { refunds: record.refunds });
    if (record.status !== 'confirmed') delete record.cancellationPlanned;
    const task = next.checklist?.find(t => t.reservationId === record.reservationId);
    if (task) {
      if (!record.deadline || record.status !== 'confirmed') next.checklist = next.checklist.filter(t => t !== task);
      else if (previous[0] !== record.deadline || previous[1] !== record.timeZone) task.status = 'open';
    }
  } else {
    const id = crypto.randomUUID();
    records.push({ ...structuredClone(input), reservationId: id, refunds: [] });
  }
  return validateTrip(next);
}

export function removeReservation(trip, id) {
  if (find(trip, id).refunds.length) throw new TypeError('Keep this record to preserve its refunds.');
  const next = structuredClone(trip);
  if (next.checklist) next.checklist = next.checklist.filter(t => t.reservationId !== id);
  next.reservations = next.reservations.filter(r => r.reservationId !== id);
  return validateTrip(next);
}

export function recordRefund(trip, id, input) {
  const next = structuredClone(trip);
  const record = find(next, id);
  const refund = { ...input, refundId: input.refundId ?? crypto.randomUUID() };
  const prior = record.refunds.find(r => r.refundId === refund.refundId);
  if (prior && ['expenseId', 'date', 'amountMinor'].every(key => prior[key] === refund[key])) return trip;
  record.refunds.push(refund);
  return validateTrip(next);
}

export function reservationPayment(trip, record) {
  const targets = paymentTargets(trip);
  const payments = trip.expenses.filter(e => targets.get(e.expenseId) === record.visitId);
  const paidMinor = payments.reduce((n, e) => n + e.amountMinor, 0);
  const refundedMinor = record.refunds.reduce((n, r) => n + r.amountMinor, 0);
  const netMinor = paidMinor - refundedMinor;
  const dueMinor = Math.max(0, reservationCost(record) - netMinor);
  const status = refundedMinor && !netMinor ? 'Refunded' : dueMinor ? (netMinor ? 'Part paid' : 'Unpaid')
    : netMinor ? 'Paid' : 'No charge';
  return { payments, paidMinor, refundedMinor, netMinor, dueMinor, status };
}
