// The access registry is read inside every authorized transaction. A single
// bounded string fits beside the summary and activity log, even on rollback.
// Never store payments, membership, notes, receipts or bookings in it.
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { approvalScheduleAllowed } from './shared-itinerary.mjs';
import { advanceRoute } from '../src/domain/trips.mjs';
import { dayRules } from '../src/domain/routes.mjs';
import { invalidateVenue, mergeData } from '../src/domain/route-data.mjs';
import { canonical, requireFields } from '../src/domain/validation.mjs';
import { checkTrip, digest } from './records.mjs';

const maxCount = 5;
const maxStored = 48 * 1024;
const maxExpanded = 1024 * 1024;
const lifetime = 30 * 86400000;
const clockSkew = 5 * 60000;
// Older clients omit these optional fields when the input is empty.
const schedule = visit => ({
  name: visit.name, location: visit.location, city: visit.city, timeZone: visit.timeZone,
  mode: visit.mode, time: visit.time ?? '', durationMinutes: visit.durationMinutes ?? null, fixed: visit.fixed ?? false,
});
const dayFields = ['startTime', 'returnBy', 'origin', 'returnTo', 'returnMode', 'timeZone'];
function daySchedule(trip, day) {
  const rules = dayRules(trip, day);
  return Object.fromEntries(dayFields.map(key => [key, key === 'timeZone' ? rules.timeZone || null : rules[key]]));
}
const calendar = trip => trip.days.map(({ dayId, date }) => ({ dayId, date }));

function route(trip) {
  const rows = visits => visits.map(v => ({ visitId: v.visitId, placeId: v.placeId, ...schedule(v) }));
  return { tripId: trip.tripId, calendar: calendar(trip), rules: trip.days.map(day => daySchedule(trip, day)),
    days: trip.days.map(day => rows(day.visits)), pending: rows(trip.pendingVisits ?? []) };
}

function records({ itineraries, now = Date.now }, time = now()) {
  if (typeof itineraries !== 'string' || Buffer.byteLength(itineraries) > maxStored) return [];
  let entries;
  try { entries = JSON.parse(itineraries); }
  catch { return []; }
  if (!Array.isArray(entries)) return [];
  const valid = [];
  for (const row of entries) {
    // A bad entry must not discard valid neighboring snapshots on rewrite.
    try { requireFields(row, ['at', 'revision', 'data', 'id']); }
    catch { continue; }
    const { at, revision, data, id } = row;
    if (Number.isSafeInteger(at) && at >= 0 && at <= time + clockSkew && at > time - lifetime
        && Number.isSafeInteger(revision) && revision >= 1 && typeof data === 'string'
        && digest([at, revision, data]) === id) valid.push(row);
    if (valid.length === maxCount) break;
  }
  return valid;
}

export function retainItineraries(scope, before, next) {
  const time = scope.now();
  const previous = records(scope, time);
  const value = canonical(route(before));
  if (value !== canonical(route(next)) && Buffer.byteLength(value) <= maxExpanded) {
    // Keep commit order stable when consecutive writes land on different
    // hosts. Only timestamps within the bounded skew qualify above.
    const at = Math.max(time, ...previous.map(row => row.at)), revision = before.revision;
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
    const row = remaining.get(visitId);
    if (!row || !placeId || row.visit.placeId !== placeId) return blocked('missing');
    remaining.delete(visitId);
  }
  const recover = old => {
    const { visit } = before.get(old.visitId);
    const previous = schedule(old);
    if (canonical(schedule(visit)) === canonical(previous)) return { ...visit };
    const next = { ...visit, ...previous };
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
  const dayChanges = [];
  const affected = new Set();
  // Early snapshots predate day schedules. They can only recover stops.
  if (Object.hasOwn(saved, 'rules')) {
    if (!Array.isArray(saved.rules) || saved.rules.length !== current.days.length) changed();
    const updates = [];
    for (const day of current.days) {
      const before = daySchedule(current, day);
      const after = saved.rules[day.offset];
      requireFields(after, dayFields);
      if (canonical(before) === canonical(after)) continue;
      if (before.timeZone !== after.timeZone && day.visits.some(visit =>
        !visit.timeZone && (visit.fixed || protectedIds.has(visit.visitId)))) return blocked('protected');
      dayChanges.push({ day: day.offset + 1, before, after });
      affected.add(day.dayId);
      updates.push({ dayId: day.dayId, ...after });
    }
    if (updates.length) {
      // Seed missing rules so mergeData can invalidate stale estimates
      // even if an old client stored a leg before defining its endpoint.
      const days = updates.map(({ dayId }) => ({ dayId }));
      restored.routeData = mergeData(mergeData(restored.routeData, { days }), { days: updates });
    }
  }
  const changes = [];
  for (const [visitId, { detail }] of positions(restored)) {
    const previous = before.get(visitId).detail;
    if (canonical(previous) === canonical(detail)) continue;
    // Bringing back an earlier stop can renumber a protected appointment.
    // Keep its day and all schedule fields fixed, and still validate the
    // affected routes and times below before permitting the restore.
    if ((protectedIds.has(visitId) || previous.fixed)
        && canonical({ ...previous, position: detail.position }) !== canonical(detail)) return blocked('protected');
    changes.push({ before: previous, after: detail });
  }
  if (!changes.length && !dayChanges.length) return blocked('current');
  // A longer approach or a changed time can conflict with a protected
  // appointment, even when its visit has moved away from the booked day.
  for (const { before, after } of changes) {
    if (before.day) affected.add(current.days[before.day - 1].dayId);
    if (after.day) affected.add(current.days[after.day - 1].dayId);
  }
  if (!approvalScheduleAllowed(current, restored, affected, { reservations: true, spending: true })) {
    return blocked('protected');
  }
  const details = trip => canonical([trip.routeData?.legs ?? [], trip.routeData?.stops ?? []]);
  const invalidatesDetails = details(current) !== details(restored);
  const review = digest(['restoreItinerary', scope.uid, scope.membershipVersion, id, current, changes, dayChanges, invalidatesDetails]);
  advanceRoute(restored);
  restored.revision++;
  checkTrip(restored);
  return { preview: { changes, dayChanges, invalidatesDetails, review }, restored };
}
