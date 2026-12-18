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
  for (const { day: actual, visit: other, record } of appointments(trip)) {
    if (other.visitId === visit.visitId || Math.abs(actual.offset - day.offset) > 2) continue;
    const row = interval(trip, actual, other, clocks, record);
    if (!row || slot.from >= row.to || slot.to <= row.from) continue;
    if (row.protectedStop) blockers.add('This schedule conflicts with a protected stop.');
    else warnings.add('This activity overlaps another visit.');
  }
}

// A reservation stays on the provider's day even after the visit is
// moved or postponed. Resolve it before comparing local times.
function* appointments(trip) {
  const days = new Map(trip.days.map(day => [day.dayId, day]));
  const confirmed = new Map((trip.reservations ?? []).filter(item => item.status === 'confirmed')
    .map(item => [item.visitId, item]));
  for (const source of [...trip.days, { visits: trip.pendingVisits ?? [] }]) {
    for (const visit of upcomingVisits(trip, source)) {
      const record = confirmed.get(visit.visitId);
      const day = record ? days.get(record.dayId) : source;
      if (day?.dayId) yield { day, visit, record };
    }
  }
}

function routeCheck(trip, day) {
  // A booking locks the provider's day, even if its visit has moved.
  const route = trip.reservations?.length
    ? { ...trip, reservations: trip.reservations.filter(row => row.dayId === day.dayId) } : trip;
  const issues = new Map();
  const { missing } = validateRoute(route, day, {
    onBlocker({ kind, targets, amount }) {
      issues.set(JSON.stringify([kind, ...targets]), { targets, amount });
    },
  });
  return { issues, missing };
}

// Keep an unrelated pre-existing issue only if it does not get worse.
// Comparing formatted messages would confuse same-name visits and miss
// a longer overrun of a closing time or daily walking limit.
function routeChanges(before, next, day, edited) {
  const { issues, missing } = routeCheck(next, day);
  if (!issues.size) return { blocked: false, missing };
  const prior = before.days.find(item => item.dayId === day.dayId);
  const earlier = prior && routeCheck(before, prior).issues;
  for (const [key, { targets, amount }] of issues) {
    if (targets.some(id => edited.has(id)) || amount > (earlier?.get(key)?.amount ?? 0)) {
      return { blocked: true, missing };
    }
  }
  return { blocked: false, missing };
}

// A removal or insertion shifts later indices without editing the stops.
// Compare relative order only among visits retained on the same day.
function editedStops(before, next, day) {
  const old = before.days.find(item => item.dayId === day.dayId);
  const ids = new Set(day.visits.map(item => item.visitId));
  if (!old || old.date !== day.date || old.offset !== day.offset ||
      dayRules(before, old).timeZone !== dayRules(next, day).timeZone) return ids;
  const retained = old.visits.filter(item => ids.has(item.visitId));
  const previous = new Map(retained.map(item => [item.visitId, item]));
  const edited = new Set();
  let index = 0;
  for (const visit of day.visits) {
    const prior = previous.get(visit.visitId);
    if (!prior) {
      edited.add(visit.visitId);
      continue;
    }
    if (retained[index++] !== prior || allowed.some(key => prior[key] !== visit[key])) edited.add(visit.visitId);
  }
  return edited;
}

// A proposal can restore many visits at once. Check each affected route
// once and sweep the same local intervals used by an individual review.
// Only visible protected stops can block a neighboring day's overnight visit.
export function approvalScheduleAllowed(previous, next, affected, permissions) {
  const before = guestPlanningView(previous, permissions);
  const visible = guestPlanningView(next, permissions);
  const edited = new Set();
  for (const day of visible.days) {
    if (!affected.has(day.dayId)) continue;
    for (const id of editedStops(before, visible, day)) edited.add(id);
    if (routeChanges(before, visible, day, edited).blocked) return false;
  }
  const clocks = new Map(), slots = [];
  for (const { day, visit, record } of appointments(visible)) {
    const restored = edited.has(visit.visitId);
    if (!restored && !record && !visit.fixed) continue;
    const slot = interval(visible, day, visit, clocks, record);
    if (slot === null && restored) return false;
    if (slot) slots.push(slot);
  }
  let flexibleEnd = -Infinity, protectedEnd = -Infinity;
  for (const slot of slots.sort((a, b) => a.from - b.from)) {
    if (slot.protectedStop) {
      if (slot.from < flexibleEnd) return false;
      protectedEnd = Math.max(protectedEnd, slot.to);
    } else {
      if (slot.from < protectedEnd) return false;
      flexibleEnd = Math.max(flexibleEnd, slot.to);
    }
  }
  return true;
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
  const blockers = scheduleBlockers(trip, next, source, day, updated, permissions, warnings);
  return { next, warnings: [...warnings], blockers: [...blockers] };
}

// The inverse can restore a different day, position and set of route
// details. Validate the actual restored itinerary just like a forward edit.
export function scheduleBlockers(previous, next, source, day, updated, permissions, warnings = new Set()) {
  const blockers = new Set();
  // An overnight check can reach an adjacent day that the owner has
  // restricted. Its visible itinerary supplies the only allowed clocks.
  const before = guestPlanningView(previous, permissions), visible = guestPlanningView(next, permissions);
  conflicts(visible, day, updated, warnings, blockers);
  const edited = new Set([updated.visitId]);
  for (const id of new Set([source.dayId, day.dayId])) {
    const result = routeChanges(before, visible, visible.days.find(item => item.dayId === id), edited);
    if (result.blocked) blockers.add('Resolve the route conflicts before saving this schedule.');
    if (result.missing.length) warnings.add('Some route details are missing. Check travel times and opening hours.');
  }
  return blockers;
}
