import { addExpense, addVisit, createTrip } from '../src/domain/trips.mjs';
import { setPlanning } from '../src/domain/ideas.mjs';
import { confirmVisit, postponeVisit } from '../src/domain/visits.mjs';
import { configureRoute } from '../src/domain/routes.mjs';

export function pastTrip(title = 'Canary source', currency = 'EUR') {
  const date = '2030-04-20';
  let trip = createTrip({ title, currency, participants: ['Canary companion'], startDate: date, endDate: date });
  const { dayId } = trip.days[0];
  for (const name of ['Canary gallery', 'Exhibition', 'Old pier', 'Private garden']) {
    trip = addVisit(trip, dayId, { name, city: 'Bay', mode: 'walking', location: 'Canary address', note: 'Canary extra' });
  }
  const [first, second, , pending] = trip.days[0].visits;
  trip = configureRoute(trip, {
    legs: [{ dayId, fromId: first.visitId, toId: second.visitId, mode: 'walking', minutes: 7 }],
  });
  for (const item of [first, second]) {
    trip = confirmVisit(trip, item.visitId, { actualDate: date, note: 'Canary log' });
  }
  trip = postponeVisit(trip, pending.visitId);
  trip = addExpense(trip, dayId, { description: 'Canary charge', amountMinor: 12345 });
  return setPlanning(trip, { stage: 'Completed', notes: 'Canary private' });
}
