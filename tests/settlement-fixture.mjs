import { addExpense, addVisit, createTrip } from '../src/domain/trips.mjs';
import { splitEqually } from '../src/domain/ledger.mjs';
import { recordRefund, saveReservation } from '../src/domain/reservations.mjs';

export function threePayments(refund = false) {
  let trip = createTrip({ title: 'Group outing', currency: 'EUR', participants: ['Alex', 'Alex', 'Sam'],
    startDate: '2036-03-07', endDate: '2036-03-08' });
  const [{ dayId, date }] = trip.days;
  trip = addVisit(trip, dayId, { name: 'Gallery', time: '11:00', timeZone: 'UTC', estimateMinor: 900 });
  const visitId = trip.days[0].visits[0].visitId;
  const ids = trip.participants.map(row => row.id);
  for (const [index, amountMinor] of [900, 600, 300].entries()) {
    trip = addExpense(trip, dayId, { description: ['Tickets', 'Lunch', 'Bus'][index],
      payerId: ids[index], amountMinor, allocations: splitEqually(amountMinor, ids), reimburse: true,
      ...(index === 0 && { plannedItemId: visitId }) });
  }
  if (!refund) return trip;
  const [{ expenseId }] = trip.expenses;
  const reserved = saveReservation(trip, {
    dayId, date, visitId, status: 'confirmed', time: '11:00', timeZone: 'UTC', deadline: '',
    amountMinor: 900, depositMinor: 0, penaltyMinor: 0, feeMinor: 0, providerReference: 'Private entry',
    paymentIds: [expenseId], attendeeIds: ids,
  });
  return recordRefund(reserved, reserved.reservations[0].reservationId, { expenseId, date, amountMinor: 300 });
}
