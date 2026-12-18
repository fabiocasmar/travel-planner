// The access registry is read inside every authorized transaction. A single
// bounded string fits beside the summary and activity log, even on rollback.
// Never store payments, membership, notes, receipts or bookings in it.
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { validateRoute } from '../src/domain/routes.mjs';
import { advanceRoute } from '../src/domain/trips.mjs';
import { invalidateVenue } from '../src/domain/route-data.mjs';
import { canonical, requireFields } from '../src/domain/validation.mjs';
import { checkTrip, digest } from './records.mjs';

const maxCount = 5;
const maxStored = 48 * 1024;
const maxExpanded = 1024 * 1024;
const lifetime = 30 * 86400000;
const fields = ['name', 'location', 'city', 'timeZone', 'mode', 'time', 'durationMinutes', 'fixed'];
const schedule = visit => Object.fromEntries(fields.filter(k => Object.hasOwn(visit, k)).map(k => [k, visit[k]]));
const calendar = trip => trip.days.map(({ dayId, date }) => ({ dayId, date }));

function route(trip) {
  const rows = visits => visits.map(v => ({ visitId: v.visitId, placeId: v.placeId, ...schedule(v) }));
  return { tripId: trip.tripId, calendar: calendar(trip),
    days: trip.days.map(day => rows(day.visits)), pending: rows(trip.pendingVisits ?? []) };
}

function records({ itineraries, now = Date.now }) {
  if (typeof itineraries !== 'string' || Buffer.byteLength(itineraries) > maxStored) return [];
  try {
    const entries = JSON.parse(itineraries);
    if (!Array.isArray(entries) || entries.length > maxCount) return [];
    const time = now();
    return entries.filter(row => {
      requireFields(row, ['at', 'revision', 'data', 'id']);
      const { at, revision, data, id } = row;
      return Number.isSafeInteger(at) && at >= 0 && at <= time && at > time - lifetime
        && Number.isSafeInteger(revision) && revision >= 1 && typeof data === 'string'
        && digest([at, revision, data]) === id;
    });
  } catch {
    // A corrupt archive cannot lock out ordinary edits or grant access.
    return [];
  }
}

export function retainItineraries(scope, before, next) {
  const previous = records(scope);
  const value = canonical(route(before));
  if (value !== canonical(route(next)) && Buffer.byteLength(value) <= maxExpanded) {
    const at = scope.now(), revision = before.revision;
    const data = deflateRawSync(value).toString('base64');
    const row = { at, revision, data, id: digest([at, revision, data]) };
    if (Buffer.byteLength(JSON.stringify([row])) <= maxStored) previous.unshift(row);
  }
  const retained = previous.slice(0, maxCount);
  while (Buffer.byteLength(JSON.stringify(retained)) > maxStored) retained.pop();
  return JSON.stringify(retained);
}

export function listItineraries(scope) {
  return records(scope).map(({ id, at, revision }) => ({ id, at, revision }));
}

function changed() {
  throw new Error('Itinerary history changed. Compare again.');
}

function priorRoute(scope, current, id) {
  const row = records(scope).find(entry => entry.id === id);
  if (!row || row.revision >= current.revision) changed();
  let saved;
  try {
    saved = JSON.parse(inflateRawSync(Buffer.from(row.data, 'base64'), { maxOutputLength: maxExpanded }));
  } catch { changed(); }
  if (saved?.tripId !== current.tripId) changed();
  return saved;
}

function positions(trip) {
  const rows = new Map();
  function include(visits, day) {
    visits.forEach((visit, index) => rows.set(visit.visitId,
      { visit, detail: { day, position: index + 1, ...schedule(visit) } }));
  }
  for (const day of trip.days) include(day.visits, day.offset + 1);
  include(trip.pendingVisits ?? [], null);
  return rows;
}

// Rebuild the candidate only from live records and the schedule allowlist.
// Never recreate deleted stops. A later addition stays available in Pending.
export function compareItinerary(scope, current, id) {
  const saved = priorRoute(scope, current, id);
  const blocked = reason => ({ preview: { reason } });
  if (canonical(saved.calendar) !== canonical(calendar(current))) return blocked('calendar');
  const before = positions(current);
  const remaining = new Map(before);
  const restored = structuredClone(current);
  const oldVisits = [...saved.days.flat(), ...saved.pending];
  for (const { visitId, placeId } of oldVisits) {
    if (remaining.get(visitId)?.visit.placeId !== placeId) return blocked('missing');
    remaining.delete(visitId);
  }
  const recover = old => {
    const { visit } = before.get(old.visitId);
    const next = { ...visit };
    for (const key of fields) delete next[key];
    Object.assign(next, schedule(old));
    invalidateVenue(restored, visit, next);
    return next;
  };
  for (const day of restored.days) day.visits = saved.days[day.offset].map(recover);
  const pending = [...saved.pending.map(recover), ...[...remaining.values()].map(row => row.visit)];
  if (pending.length || current.pendingVisits) restored.pendingVisits = pending;

  const protectedIds = new Set([
    ...(current.visitFacts ?? []).map(fact => fact.visitId),
    ...(current.reservations ?? []).filter(row => row.status === 'confirmed').map(row => row.visitId),
  ]);
  const changes = [];
  for (const [visitId, { detail }] of positions(restored)) {
    const previous = before.get(visitId).detail;
    if (canonical(previous) === canonical(detail)) continue;
    if (protectedIds.has(visitId) || previous.fixed) return blocked('protected');
    changes.push({ before: previous, after: detail });
  }
  if (!changes.length) return blocked('current');
  // A longer approach can make even a stationary booking unreachable.
  // Compare the route engine's local-time margins with the live schedule.
  for (const day of restored.days) {
    if (!day.visits.some(v => v.fixed || protectedIds.has(v.visitId))) continue;
    const prior = new Map(validateRoute(current, current.days[day.offset]).timeline.map(v => [v.visitId, v.slackMinutes]));
    const late = validateRoute(restored, day).timeline.some(v =>
      v.fixed && v.slackMinutes < 0 && v.slackMinutes < (prior.get(v.visitId) ?? 0));
    if (late) return blocked('protected');
  }
  const invalidatesDetails = canonical(current.routeData ?? null) !== canonical(restored.routeData ?? null);
  const review = digest(['restoreItinerary', scope.uid, scope.membershipVersion, id, current, changes, invalidatesDetails]);
  advanceRoute(restored);
  restored.revision++;
  checkTrip(restored);
  return { preview: { changes, invalidatesDetails, review }, restored };
}
