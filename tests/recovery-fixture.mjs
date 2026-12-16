import { addVisit, createTrip } from '../src/domain/trips.mjs';
import { postponeVisit } from '../src/domain/visits.mjs';
import { configureRoute } from '../src/domain/routes.mjs';

export const now = Date.parse('2034-06-02T08:30:00Z');

export function bookshop({ flexible = false } = {}) {
  let trip = createTrip({ title: 'Field trip', currency: 'EUR', startDate: '2034-06-01', endDate: '2034-06-03' });
  const [first, second, third] = trip.days;
  function add(day, name, extra = {}) {
    trip = addVisit(trip, day.dayId, { name, mode: 'walking', durationMinutes: 20, estimateMinor: 0, ...extra });
    return trip.days[day.offset].visits.at(-1).visitId;
  }
  const book = add(first, 'Bookshop', { time: '15:00', estimateMinor: 2000 });
  trip = postponeVisit(trip, book);
  const cafe = flexible ? add(second, 'Café', { durationMinutes: 30 }) : null;
  const museum = add(second, 'Museum', { time: '11:00', fixed: true });
  const hall = add(third, 'Hall', { time: '11:30', fixed: true });
  function leg(day, fromId, toId, minutes) {
    return { dayId: day.dayId, fromId, toId, minutes, mode: 'walking', estimateMinor: 300 };
  }
  trip = configureRoute(trip, {
    days: [
      { dayId: first.dayId, timeZone: 'UTC', startTime: '10:00' },
      { dayId: second.dayId, timeZone: 'UTC', startTime: flexible ? '09:15' : '09:45', origin: flexible ? '' : 'Café' },
      { dayId: third.dayId, timeZone: 'UTC', startTime: '11:00', origin: 'Square' },
    ],
    stops: [
      { visitId: book, opens: '09:00', closes: '18:00', latitude: 1, longitude: 1 },
      { visitId: museum, bufferMinutes: 33, latitude: 2, longitude: 2 },
      { visitId: hall, latitude: 1, longitude: 1 },
      ...(flexible ? [{ visitId: cafe, alwaysOpen: true, minimumMinutes: 25 }] : []),
    ],
    legs: [
      leg(second, cafe, museum, 12), leg(second, cafe, book, 8), leg(second, book, museum, 9),
      leg(third, null, hall, 10), leg(third, null, book, 12), leg(third, book, hall, 12),
    ],
  });
  return { trip, first, second, third, cafe, book, museum, hall };
}
