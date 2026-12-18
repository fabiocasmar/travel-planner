// Server only. A guest can choose the schedule and destination of one
// active visit. The complete trip, including private fields, stays here.
import { guestPlanningView } from './records.mjs';
import { activeReservation } from '../src/domain/reserved-stops.mjs';
import { knownMode } from '../src/domain/route-data.mjs';
import { dayRules, routeClock, validateRoute } from '../src/domain/routes.mjs';
import { validateId } from '../src/domain/validation.mjs';
import { editVisit, upcomingVisits, visitWarnings } from '../src/domain/visits.mjs';

const allowed = ['time', 'timeZone', 'durationMinutes', 'location', 'city', 'mode'];

export function editableVisit(trip, visitId) {
  const day = trip.days.find(day => day.visits.some(visit => visit.visitId === visitId));
  const visit = day && upcomingVisits(trip, day).find(item => item.visitId === visitId);
  if (!visit || visit.fixed || activeReservation(trip, visitId)) {
    throw new TypeError('Choose an editable activity.');
  }
  return { day, visit };
}

function interval(trip, day, visit, clocks, record) {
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
  // A reservation stays on the provider's day even after the visit is
  // moved or postponed. Resolve the actual day before filtering nearby
  // dates and before converting the local time across daylight changes.
  const days = new Map(trip.days.map(item => [item.dayId, item]));
  const confirmed = new Map((trip.reservations ?? []).filter(item => item.status === 'confirmed')
    .map(item => [item.visitId, item]));
  for (const neighbor of [...trip.days, { visits: trip.pendingVisits ?? [] }]) {
    for (const other of upcomingVisits(trip, neighbor)) {
      if (other.visitId === visit.visitId) continue;
      const record = confirmed.get(other.visitId);
      const actual = record ? days.get(record.dayId) : neighbor;
      if (!actual.dayId || Math.abs(actual.offset - day.offset) > 2) continue;
      const row = interval(trip, actual, other, clocks, record);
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
  const warnings = new Set();
  // Match the local editor's confirmation checks before building its
  // proposed edit. A transport-only change does not move an activity.
  const moved = source.dayId !== dayId || Object.entries(changes)
    .some(([key, value]) => key !== 'mode' && visit[key] !== value);
  if (moved) {
    const warning = visitWarnings(guestPlanningView(trip, permissions), dayId, { ...visit, ...changes });
    // The visit itself cannot be booked. Keep the fixed time-zone warning
    // and replace any overlap diagnosis containing another activity's name.
    const zones = 'Check local times across different time zones.';
    if (warning) warnings.add(warning === zones ? zones : 'This activity overlaps another visit.');
  }
  // A single domain edit captures both the field patch and a day move in
  // one undo record. Recompute every warning before approval in Firestore.
  const next = editVisit(trip, visitId, changes, { dayId, confirmed: true });
  const day = next.days.find(item => item.dayId === dayId);
  const updated = day.visits.find(item => item.visitId === visitId);
  if (visit.timeZone !== updated.timeZone || dayRules(trip, source).timeZone !== dayRules(next, day).timeZone) {
    warnings.add('The time zone changed. Check the local time.');
  }
  if (visit.location !== updated.location || visit.city !== updated.city) {
    warnings.add('Changing the destination resets its saved venue and travel details.');
  }
  const blockers = scheduleBlockers(next, source, day, updated, permissions, warnings);
  return { next, warnings: [...warnings], blockers: [...blockers] };
}

// The inverse can restore a different day, position and set of route
// details. Validate the actual restored itinerary just like a forward edit.
export function scheduleBlockers(next, source, day, updated, permissions, warnings = new Set()) {
  const blockers = new Set();
  // An overnight check can reach an adjacent day that the owner has
  // restricted. Its visible itinerary supplies the only allowed clocks.
  conflicts(guestPlanningView(next, permissions), day, updated, warnings, blockers);
  for (const id of new Set([source.dayId, day.dayId])) {
    // Route validation treats a reservation as fixed where its visit
    // appears. Only apply bookings for this day to the route itself.
    const route = next.reservations?.length
      ? { ...next, reservations: next.reservations.filter(row => row.dayId === id) } : next;
    const result = validateRoute(route, next.days.find(item => item.dayId === id));
    if (result.blockers.length) blockers.add('Resolve the route conflicts before saving this schedule.');
    if (result.missing.length) warnings.add('Some route details are missing. Check travel times and opening hours.');
  }
  return blockers;
}
