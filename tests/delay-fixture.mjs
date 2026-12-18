import { addVisit, createTrip } from '../src/domain/trips.mjs';
import { configureRoute } from '../src/domain/routes.mjs';
import { saveReservation } from '../src/domain/reservations.mjs';
import { confirmVisit, editVisit } from '../src/domain/visits.mjs';

export const now = Date.parse('2034-06-01T17:20:00Z');
export const clock = { now, baseTime: '17:20', delayMinutes: 50 };

export function gallery() {
  let trip = createTrip({ title: 'Evening out', startDate: '2034-06-01', endDate: '2034-06-02', currency: 'EUR' });
  const [day, second] = trip.days;
  const add = (target, name, durationMinutes, extra) => {
    trip = addVisit(trip, target.dayId, {
      name, durationMinutes, timeZone: 'UTC', mode: 'walking', estimateMinor: 0, ...extra,
    });
    return trip.days[target.offset].visits.at(-1).visitId;
  };
  const done = add(day, 'Gallery', 30);
  trip = confirmVisit(trip, done, { actualDate: day.date, note: 'Finished' });
  const lookout = add(day, 'Lookout', 25, { estimateMinor: 500 });
  const book = add(day, 'Bookshop', 20, { estimateMinor: 2000 });
  // Only the reservation makes this a fixed commitment.
  const dinner = add(day, 'Dinner', 45, { time: '19:30', estimateMinor: 3000 });
  const museum = add(second, 'Museum', 45, { fixed: true, time: '11:00' });
  trip = saveReservation(trip, {
    dayId: day.dayId, visitId: dinner, date: day.date, time: '19:30', timeZone: 'UTC',
    attendeeIds: [trip.participants[0].id], status: 'confirmed', deadline: '',
    amountMinor: 3000, depositMinor: 0, penaltyMinor: 0, feeMinor: 0,
    providerReference: 'Private table', paymentIds: [],
  });
  function leg(fromId, toId, minutes, target = day) {
    return { dayId: target.dayId, fromId, toId, minutes, mode: 'walking', estimateMinor: 100 };
  }
  trip = configureRoute(trip, {
    days: [
      { dayId: day.dayId, origin: 'Gallery', startTime: '17:20', timeZone: 'UTC' },
      { dayId: second.dayId, origin: 'Café', startTime: '09:45', timeZone: 'UTC' },
    ],
    stops: [
      { visitId: lookout, alwaysOpen: true }, { visitId: book, opens: '09:00', closes: '20:00' },
      { visitId: dinner, bufferMinutes: 10, meal: true }, { visitId: museum, bufferMinutes: 33 },
    ],
    legs: [
      leg(null, lookout, 15), leg(lookout, book, 10), leg(book, dinner, 15),
      leg(null, dinner, 10), leg(lookout, dinner, 20),
      leg(null, museum, 12, second), leg(null, book, 8, second), leg(book, museum, 9, second),
    ],
  });
  return { trip, dayId: day.dayId, second, done, lookout, book, dinner, museum, leg };
}

export function transitWalks({ original = 5, skip = null, direct = 0 } = {}) {
  const fixture = gallery();
  const { trip, lookout, book, dinner, leg } = fixture;
  const route = configureRoute(editVisit(trip, dinner, { mode: 'transit' }), { legs: [
    { ...leg(book, dinner, 15), mode: 'transit', walkingMinutes: original },
    { ...leg(lookout, dinner, 20), mode: 'transit', walkingMinutes: skip },
    { ...leg(null, dinner, 40), mode: 'transit', walkingMinutes: direct },
  ] });
  return { ...fixture, trip: route };
}

export function longerWalks(directMinutes = 20) {
  const fixture = gallery();
  const { trip, lookout, book, dinner, leg } = fixture;
  // The original transit connection avoids a long walk from the origin.
  const route = configureRoute(editVisit(trip, lookout, { mode: 'transit' }), { legs: [
    { ...leg(null, lookout, 5), mode: 'transit', walkingMinutes: 0 },
    leg(lookout, book, 10), leg(book, dinner, 5),
    leg(null, book, 20), leg(lookout, dinner, directMinutes), leg(null, dinner, 30),
  ] });
  return { ...fixture, trip: route };
}
