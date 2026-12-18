import { knownMode } from './route-data.mjs';
import { normalizeMode } from './transport.mjs';
import { dayClockZone, directionsForStop as directions, followsProgress, pacedLeg, todayPlan as plan } from './today-plan.mjs';

export { calendarClock, localClock, pacedLeg } from './today-plan.mjs';

export function directionsForStop(stop) {
  return directions({ location: stop.location, mode: normalizeMode(stop.mode) });
}

// Keep the route matrix in the planner and server. The public reader
// needs only the default clock zone and a verified approach duration.
export function approach(trip, day, index, { includeBuffer = true } = {}) {
  const visit = day.visits[index];
  const { timeZone, pacePercent, origin } = trip.routeData?.days.find(row => row.dayId === day.dayId) ?? {};
  const zone = dayClockZone(day, timeZone);
  const timing = !visit.timeZone && zone ? { zone } : {};
  const fromId = day.visits[index - 1]?.visitId ?? null;
  if (fromId === null && !origin) return timing;
  // Save future legs so an offline reader can advance, but never project
  // an estimate from an origin or completed stop already left behind.
  const future = fromId !== null && !trip.visitFacts?.some(fact => fact.visitId === fromId);
  if (!future && !followsProgress(day, index, trip.visitFacts)) return timing;
  const mode = normalizeMode(visit.mode);
  const matches = trip.routeData?.legs.filter(row => row.dayId === day.dayId && row.fromId === fromId
    && row.toId === visit.visitId && (!mode || row.mode === mode));
  // Without a mode the route planner accepts a single directed match.
  if (matches?.length !== 1 || !knownMode(matches[0].mode)) return timing;
  const leg = pacedLeg(matches[0], pacePercent);
  const buffer = includeBuffer
    ? trip.routeData.stops.find(row => row.visitId === visit.visitId)?.bufferMinutes ?? 0
    : 0;
  if (Number.isSafeInteger(leg.minutes) && leg.minutes >= 0) timing.lead = leg.minutes + buffer;
  return timing;
}

export function todayPlan(trip, now) {
  return plan(trip, now, approach);
}
