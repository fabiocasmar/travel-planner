import { addExpense, addVisit, createTrip } from '../src/domain/trips.mjs';
import { saveReservation, recordRefund } from '../src/domain/reservations.mjs';
import { confirmVisit } from '../src/domain/visits.mjs';
import { setPlanning } from '../src/domain/ideas.mjs';

export function journalTrip(title = 'City break', currency = 'EUR') {
  let trip = createTrip({ title, currency, startDate: '2032-06-07', endDate: '2032-06-08',
    participants: ['Private traveler'] });
  const [{ dayId, date }, second] = trip.days;
  trip = addVisit(trip, dayId, { name: 'Gallery', city: 'Bay', location: 'Private address', note: 'Private note' });
  const { visitId, placeId } = trip.days[0].visits[0];
  trip = addVisit(trip, second.dayId, { name: 'Gallery', city: 'Bay', placeId });
  trip = addVisit(trip, second.dayId, { name: 'Unconfirmed park' });
  trip = confirmVisit(trip, visitId, { actualDate: date, note: 'Private visit' });
  trip = confirmVisit(trip, trip.days[1].visits[0].visitId, { actualDate: second.date });
  trip = addExpense(trip, dayId, { description: 'Private charge', amountMinor: 1200, plannedItemId: visitId });
  trip = saveReservation(trip, {
    visitId, dayId, date, time: '14:00', timeZone: 'UTC', attendeeIds: [trip.participants[0].id],
    status: 'confirmed', deadline: '', amountMinor: 1200, depositMinor: 0, penaltyMinor: 0,
    feeMinor: 0, providerReference: 'Private reference', paymentIds: [],
  });
  trip = recordRefund(trip, trip.reservations[0].reservationId, {
    expenseId: trip.expenses[0].expenseId, amountMinor: 200, date,
  });
  return setPlanning(trip, { stage: 'Completed', notes: 'Private plans' });
}

export function largeJournalTrip() {
  const trip = journalTrip('Large total');
  // Gross expenses reach the exact limit. A partial refund leaves room
  // for 200 more minor units before the combined net total overflows.
  return addExpense(trip, trip.days[0].dayId, {
    description: 'Large expense', amountMinor: Number.MAX_SAFE_INTEGER - 1200,
  });
}

export function reflection(trip) {
  const { visitId, actualDate: date } = trip.visitFacts[0];
  return { entryId: crypto.randomUUID(), date, visitId, country: 'PT', favorite: true, reflection: 'Hidden memory' };
}
