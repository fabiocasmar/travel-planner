import { addVisit, createTrip } from '../src/domain/trips.mjs';
import { configureRoute } from '../src/domain/routes.mjs';

export function oceanRoute() {
  let trip = createTrip({ title: 'Private crossing', relativeDays: 3 });
  const stops = [];
  for (const [day, name, lat, lon] of [
    [0, 'Pier', -18, 179.8], [0, 'Hill', -18, -179.7], [0, 'No pin'],
    [1, 'Market', -17.5, -179.4], [1, 'Market', -17.5, -179.4], [2, 'North site', 89, 1],
  ]) {
    trip = addVisit(trip, trip.days[day].dayId, { name, note: 'Private journal', location: 'Private address' });
    if (lat != null) stops.push({ visitId: trip.days[day].visits.at(-1).visitId, latitude: lat, longitude: lon });
  }
  return configureRoute(trip, { stops });
}
