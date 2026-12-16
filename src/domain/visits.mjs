import { activeReservation } from './reserved-stops.mjs';
import { invalidateVenue } from './route-data.mjs';
import { advanceRoute, validateTrip } from './trips.mjs';

// Keep plans intact when recording what happened. All route consumers use
// this projection so a completed occurrence never occupies a future slot.
function remaining(trip, visits) {
  const completed = new Set(trip.visitFacts?.map(record => record.visitId));
  return visits.filter(visit => !completed.has(visit.visitId));
}

export const upcomingVisits = (trip, day) => remaining(trip, day.visits);
export const pendingVisits = trip => remaining(trip, trip.pendingVisits ?? []);

function locate(trip, visitId) {
  for (const day of [...trip.days, { dayId: null, visits: trip.pendingVisits ?? [] }]) {
    const index = day.visits.findIndex(visit => visit.visitId === visitId);
    if (index !== -1) return { day, index, visit: day.visits[index] };
  }
  throw new TypeError('Activity not found in this trip.');
}

function slot(trip, dayId) {
  if (dayId === null) return trip.pendingVisits ??= [];
  const day = trip.days.find(day => day.dayId === dayId);
  if (!day) throw new TypeError('Select a day in this trip.');
  return day.visits;
}

function minutes(time) {
  const [hour, minute] = time.split(':').map(Number);
  return hour * 60 + minute;
}

// Check local wall times for the editor. Travel feasibility belongs to the
// shared route validator. Do not compare clocks in different time zones.
export function visitWarnings(trip, dayId, candidate) {
  const record = activeReservation(trip, candidate.visitId);
  if (record && (dayId !== record.dayId || candidate.time !== record.time || candidate.timeZone !== record.timeZone)) {
    return 'This changes a reserved visit. The provider reservation stays active at the confirmed time.';
  }
  if (!candidate.time || dayId === null) return '';
  const target = trip.days.findIndex(day => day.dayId === dayId);
  if (target < 0) throw new TypeError('Select a day in this trip.');
  const start = minutes(candidate.time);
  const end = start + (candidate.durationMinutes ?? 1);
  let warning = '';
  for (const day of trip.days.slice(Math.max(0, target - 1), target + 2)) {
    for (const other of upcomingVisits(trip, day)) {
      if (other.visitId === candidate.visitId || !other.time) continue;
      if (candidate.timeZone && other.timeZone && candidate.timeZone !== other.timeZone) {
        warning = 'Check local times across different time zones.';
        continue;
      }
      const otherStart = minutes(other.time) + 1440 * (day.offset - target);
      if (otherStart < end && otherStart + (other.durationMinutes ?? 1) > start) {
        return 'This activity overlaps ' + other.name + '.';
      }
    }
  }
  return warning;
}

const editable = ['name', 'location', 'city', 'timeZone', 'mode', 'time', 'durationMinutes', 'fixed', 'note', 'estimateMinor'];

function change(trip, visitId, patch, options) {
  if (trip.visitFacts?.some(record => record.visitId === visitId)) throw new Error('Activity already completed.');
  if (Object.keys(patch).some(key => !editable.includes(key))) throw new TypeError('Unknown activity field.');
  const next = structuredClone(trip);
  const { day, index, visit } = locate(next, visitId);
  const { dayId = day.dayId, confirmed = false } = options;
  const revised = { ...visit, ...patch };
  day.visits.splice(index, 1);
  const destination = slot(next, dayId);
  const target = options.index ?? (dayId === day.dayId ? index : destination.length);
  if (!Number.isInteger(target) || target < 0 || target > destination.length) throw new TypeError('Invalid activity position.');
  const moved = dayId !== day.dayId || target !== index || ['time', 'timeZone', 'durationMinutes', 'fixed', 'location', 'city']
    .some(key => visit[key] !== revised[key]);
  if (!confirmed && visit.fixed && moved) throw new Error('Confirm the change to this fixed activity.');
  if (!confirmed && moved) {
    const warning = visitWarnings(next, dayId, revised);
    if (warning) throw new Error(warning);
  }
  destination.splice(target, 0, revised);
  invalidateVenue(next, visit, revised);
  // Venue edits invalidate stops and legs, and a restaurant edit can add the
  // first meal rule. Store one independent snapshot, never the ledger or facts.
  advanceRoute(next, {
    visitId, dayId: day.dayId, index, previous: visit,
    previousRouteData: structuredClone(trip.routeData ?? null),
  });
  return validateTrip(next);
}

export function editVisit(trip, visitId, patch, options = {}) {
  return change(trip, visitId, patch, options);
}

export function moveVisit(trip, visitId, dayId, options = {}) {
  return change(trip, visitId, {}, { ...options, dayId });
}

export function postponeVisit(trip, visitId, options = {}) {
  if (locate(trip, visitId).day.dayId === null) throw new Error('Activity already postponed.');
  return moveVisit(trip, visitId, null, options);
}

export function previewCompletion(trip, visitId) {
  const { day, visit } = locate(trip, visitId);
  return { visitId, plannedDate: day.date ?? '', time: visit.time ?? '', durationMinutes: visit.durationMinutes ?? null };
}

export function confirmVisit(trip, visitId, { actualDate, note = '' }) {
  const previous = trip.visitFacts?.find(fact => fact.visitId === visitId);
  if (previous) {
    if (previous.actualDate === actualDate && previous.note === note) return trip;
    throw new Error('Activity already completed.');
  }
  const { plannedDate } = previewCompletion(trip, visitId);
  const next = structuredClone(trip);
  next.visitFacts ??= [];
  next.visitFacts.push({ visitId, plannedDate, actualDate, note });
  next.factsRevision++;
  return validateTrip(next);
}

// Invert only the last route operation. Facts, payments and trip settings
// remain current, including those recorded after that operation.
export function undoRoute(trip, guard = trip.routeUndo) {
  const undo = trip.routeUndo;
  if (!undo || guard?.versionId !== trip.currentVersionId || guard.routeRevision !== trip.routeRevision) {
    throw new Error('The itinerary changed. This action cannot be undone.');
  }
  const next = structuredClone(trip);
  const { day, index, visit } = locate(next, undo.visitId);
  day.visits.splice(index, 1);
  if (undo.previous) {
    if (!Object.hasOwn(undo, 'previousRouteData')) {
      // Older backups cannot recover invalidated estimates.
      invalidateVenue(next, visit, undo.previous);
    } else if (undo.previousRouteData === null) {
      delete next.routeData;
    } else {
      next.routeData = next.routeUndo.previousRouteData;
    }
    slot(next, undo.dayId).splice(undo.index, 0, structuredClone(undo.previous));
  } else if (next.reservations?.some(item => item.visitId === undo.visitId)
      || next.visitFacts?.some(fact => fact.visitId === undo.visitId)
      || next.expenses.some(payment => payment.plannedItemId === undo.visitId)
      || next.forecastSettings?.items.some(item => item.kind === 'visit' && item.itemId === undo.visitId)) {
    // The activity leaves the schedule, but actuals and commitments keep their
    // references. Completed visits stay out of the visible pending list.
    slot(next, null).push(visit);
  }
  advanceRoute(next);
  return validateTrip(next);
}
