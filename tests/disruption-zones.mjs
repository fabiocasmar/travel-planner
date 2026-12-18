import { configureRoute } from '../src/domain/routes.mjs';
import { addVisit, createTrip } from '../src/domain/trips.mjs';
import { postponeVisit } from '../src/domain/visits.mjs';

// Independent expected instants, including the prior and following UTC dates.
export const zones = [
  { zone: 'UTC', date: '2034-06-01', baseTime: '17:20', delayMinutes: 50, start: '18:10',
    now: '2034-06-01T17:00Z', at: '2034-06-01T18:10Z' },
  { zone: 'Pacific/Honolulu', date: '2034-06-01', baseTime: '17:20', delayMinutes: 20, start: '17:40',
    now: '2034-06-02T03:00Z', at: '2034-06-02T03:40Z' },
  { zone: 'Asia/Tokyo', date: '2034-06-01', baseTime: '17:20', delayMinutes: 50, start: '18:10',
    now: '2034-06-01T08:00Z', at: '2034-06-01T09:10Z' },
  { zone: 'Asia/Tokyo', date: '2034-06-01', baseTime: '00:10', delayMinutes: 10, start: '00:20',
    now: '2034-05-31T15:05Z', at: '2034-05-31T15:20Z' },
  { zone: 'America/New_York', date: '2026-03-08', baseTime: '01:50', delayMinutes: 20, start: '03:10',
    now: '2026-03-08T06:30Z', at: '2026-03-08T07:10Z', ambiguous: '02:15' },
  { zone: 'America/New_York', date: '2026-11-01', baseTime: '00:50', delayMinutes: 140, start: '02:10',
    now: '2026-11-01T04:30Z', at: '2026-11-01T07:10Z', ambiguous: '01:15' },
];

export function dayInZone({ zone, date, baseTime }) {
  let trip = createTrip({ title: 'Workshop', startDate: date, endDate: date, currency: 'EUR' });
  const { dayId } = trip.days[0];
  const add = (name, extra = {}) => {
    trip = addVisit(trip, dayId, { name, timeZone: zone, mode: 'walking', durationMinutes: 10, estimateMinor: 0, ...extra });
    return trip.days[0].visits.at(-1).visitId;
  };
  const visitId = add('Market');
  const fixed = add('Dinner', { fixed: true, time: '19:30' });
  const replacementId = add('Studio');
  trip = postponeVisit(trip, replacementId);
  const leg = (fromId, toId) => ({ dayId, fromId, toId, mode: 'walking', minutes: 5, estimateMinor: 0 });
  trip = configureRoute(trip, {
    days: [{ dayId, timeZone: zone, startTime: baseTime, origin: 'Station' }],
    stops: [{ visitId, alwaysOpen: true }, { visitId: replacementId, alwaysOpen: true }],
    legs: [leg(null, visitId), leg(null, fixed), leg(visitId, fixed), leg(null, replacementId), leg(replacementId, fixed)],
  });
  return { trip, dayId, visitId, fixed, replacementId };
}
