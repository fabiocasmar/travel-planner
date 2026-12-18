// Server only. A guest can choose the schedule and destination of one
// active visit. The complete trip, including private fields, stays here.
import { guestPlanningView } from './records.mjs';
import { activeReservation } from '../src/domain/reserved-stops.mjs';
import { knownMode } from '../src/domain/route-data.mjs';
import { dayRules, routeClock, validateRoute } from '../src/domain/routes.mjs';
import { validateId } from '../src/domain/validation.mjs';
import { editVisit, upcomingVisits } from '../src/domain/visits.mjs';

const allowed = ['time', 'timeZone', 'durationMinutes', 'location', 'city', 'mode'];

export function editableVisit(trip, visitId) {
  const day = trip.days.find(day => day.visits.some(visit => visit.visitId === visitId));
  const visit = day && upcomingVisits(trip, day).find(item => item.visitId === visitId);
  if (!visit || visit.fixed || activeReservation(trip, visitId)) {
    throw new TypeError('Choose an editable activity.');
  }
  return { day, visit };
}

function interval(trip, day, visit, clocks) {
  const record = activeReservation(trip, visit.visitId);
  const time = record?.time || visit.time;
  if (!time) return;
  const zone = record?.timeZone || visit.timeZone || dayRules(trip, day).timeZone || '';
  const key = day.offset + '/' + zone;
  if (!clocks.has(key)) clocks.set(key, routeClock(trip, day, zone));
  const start = clocks.get(key).at(time);
  if (start === null) return null;
  const from = day.offset * 1440 + start;
  return { from, to: from + (visit.durationMinutes ?? 1), protectedStop: Boolean(record || visit.fixed) };
}

// Only static messages leave this boundary. Raw route diagnostics can
// include protected reservation times, private rules and transfer details.
function conflicts(trip, day, visit, warnings, blockers) {
  const clocks = new Map();
  const slot = interval(trip, day, visit, clocks);
  if (slot === null) blockers.add('This local time is missing or repeated. Choose another time.');
  if (!slot) return;
  for (const neighbor of trip.days) {
    if (Math.abs(neighbor.offset - day.offset) > 2) continue;
    for (const other of upcomingVisits(trip, neighbor)) {
      if (other.visitId === visit.visitId) continue;
      const row = interval(trip, neighbor, other, clocks);
      if (!row || slot.from >= row.to || slot.to <= row.from) continue;
      if (row.protectedStop) blockers.add('This schedule conflicts with a protected stop.');
      else warnings.add('This activity overlaps another visit.');
    }
  }
}

export function reviewSchedule(trip, { dayId, visitId, changes }, permissions = {}) {
  validateId(dayId);
  validateId(visitId);
  const { day: source, visit } = editableVisit(trip, visitId);
  if (!trip.days.some(day => day.dayId === dayId)) throw new TypeError('Choose a day in this trip.');
  if (!changes || typeof changes !== 'object' || Array.isArray(changes)
      || Object.keys(changes).some(key => !allowed.includes(key))
      || Object.entries(changes).some(([key, value]) => key === 'durationMinutes'
        ? value !== null && !Number.isSafeInteger(value) : typeof value !== 'string')
      || (changes.mode && !knownMode(changes.mode))) throw new TypeError('Check the activity details.');
  if (source.dayId === dayId && Object.keys(changes).every(key => changes[key] === visit[key])) {
    throw new TypeError('Choose a different time, day or destination.');
  }
  // A single domain edit captures both the field patch and a day move in
  // one undo record. Recompute every warning before approval in Firestore.
  const next = editVisit(trip, visitId, changes, { dayId, confirmed: true });
  const day = next.days.find(item => item.dayId === dayId);
  const updated = day.visits.find(item => item.visitId === visitId);
  const warnings = new Set(), blockers = new Set();
  if (visit.timeZone !== updated.timeZone || dayRules(trip, source).timeZone !== dayRules(next, day).timeZone) {
    warnings.add('The time zone changed. Check the local time.');
  }
  if (visit.location !== updated.location || visit.city !== updated.city) {
    warnings.add('Changing the destination resets its saved venue and travel details.');
  }
  // An overnight check can reach an adjacent day that the owner has
  // restricted. Its visible itinerary supplies the only allowed clocks.
  conflicts(guestPlanningView(next, permissions), day, updated, warnings, blockers);
  for (const id of new Set([source.dayId, dayId])) {
    const result = validateRoute(next, next.days.find(item => item.dayId === id));
    if (result.blockers.length) blockers.add('Resolve the route conflicts before saving this schedule.');
    if (result.missing.length) warnings.add('Some route details are missing. Check travel times and opening hours.');
  }
  return { next, warnings: [...warnings], blockers: [...blockers] };
}
