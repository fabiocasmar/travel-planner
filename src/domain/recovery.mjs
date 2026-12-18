import { localClock } from './today.mjs';
export { localClock };
import { canonical } from './validation.mjs';
import { activeReservation } from './reserved-stops.mjs';
import { compareForecast } from './forecast.mjs';
import { mergeData } from './route-data.mjs';
import { compareWalking, dayRules, previewInsertion, routeStatuses, stopRules, tripLegs, validateRoute } from './routes.mjs';
import { validateTrip } from './trips.mjs';
import { pendingVisits, upcomingVisits } from './visits.mjs';

const preferences = ['earliest', 'walking', 'slack'];

function proximity(trip, pending, neighbor) {
  if (!neighbor) return Infinity;
  if (pending.placeId === neighbor.placeId) return 0;
  const a = stopRules(trip, pending.visitId), b = stopRules(trip, neighbor.visitId);
  if (a.latitude == null || b.latitude == null) return Infinity;
  return Math.hypot(a.latitude - b.latitude, a.longitude - b.longitude);
}

// Prioritize both sides of a nearby stop, then check every remaining gap.
// Geographic distance never supplies a missing directed transfer time.
function gaps(trip, pending, now, dayId) {
  const result = [];
  const clocks = new Map();
  for (const day of trip.days) {
    if (dayId && day.dayId !== dayId) continue;
    const stops = upcomingVisits(trip, day);
    const zone = dayRules(trip, day).timeZone || stops[0]?.timeZone || pending.timeZone;
    if (zone && !clocks.has(zone)) clocks.set(zone, localClock(now, zone));
    const clock = clocks.get(zone);
    if (day.date && clock && day.date < clock.date) continue;
    for (let index = 0; index <= stops.length; index++) {
      const previous = stops[index - 1], next = stops[index];
      const distance = Math.min(proximity(trip, pending, previous), proximity(trip, pending, next));
      result.push({ day, index, previous, next, distance, now: clock?.date === day.date ? clock.time : undefined });
    }
  }
  return result.sort((a, b) => a.distance - b.distance);
}

// A postponed visit has already left its old day. Preserve all source days,
// completed occurrences and ledger entries. Only the target timeline changes.
function proposed(trip, pending, option) {
  const next = structuredClone(trip);
  const target = next.days.find(day => day.dayId === option.dayId);
  const index = option.nextId ? target.visits.findIndex(v => v.visitId === option.nextId) : target.visits.length;
  target.visits.splice(index, 0, { ...pending, time: option.timeline[option.index].start });
  next.pendingVisits = next.pendingVisits.filter(visit => visit.visitId !== pending.visitId);
  if (option.adjustment) {
    const adjusted = target.visits.find(visit => visit.visitId === option.adjustment.visitId);
    adjusted.durationMinutes = option.adjustment.toMinutes;
  }
  return validateTrip(next);
}

function costs(trip, after, beforeLegs) {
  const { before, after: result, knownDeltaMinor, deltaMinor, incomplete, days } = compareForecast(trip, after, {
    beforeLegs, afterLegs: tripLegs(after),
  });
  return {
    knownDeltaMinor, deltaMinor, incomplete, beforeMinor: before.knownMinor, afterMinor: result.knownMinor,
    days: days.filter(day => day.knownDeltaMinor || day.before.incomplete !== day.after.incomplete)
      .map(({ dayId, knownDeltaMinor, deltaMinor }) => ({ dayId, knownDeltaMinor, deltaMinor })),
  };
}

function rank(preference) {
  return (a, b) => {
    const difference = a.extraTravelMinutes - b.extraTravelMinutes;
    if (difference) return difference;
    if (preference === 'walking' && a.extraWalkingMinutes !== b.extraWalkingMinutes) {
      return compareWalking(a.extraWalkingMinutes, b.extraWalkingMinutes);
    }
    if (preference === 'slack') {
      const slack = (b.slackMinutes ?? -1) - (a.slackMinutes ?? -1);
      if (slack) return slack;
    }
    return a.date.localeCompare(b.date) || a.timeline[a.index].start.localeCompare(b.timeline[b.index].start)
      || a.candidateId.localeCompare(b.candidateId);
  };
}

function adjustedSlot(trip, pending, gap, failed) {
  const { previous, day, index, now } = gap;
  if (!previous || previous.fixed || failed.slackMinutes == null || failed.slackMinutes >= 0) return null;
  const minimum = stopRules(trip, previous.visitId).minimumMinutes;
  if (!minimum || minimum > previous.durationMinutes + failed.slackMinutes) return null;
  // A wait can absorb part of the saving. Find the longest allowed visit that
  // passes the full downstream check, including the protected break and return.
  let lo = minimum, hi = previous.durationMinutes + failed.slackMinutes, result;
  const trial = structuredClone(trip);
  const stop = trial.days.find(item => item.dayId === day.dayId).visits.find(v => v.visitId === previous.visitId);
  while (lo <= hi) {
    const minutes = Math.floor((lo + hi) / 2);
    stop.durationMinutes = minutes;
    const preview = previewInsertion(trial, day, pending.visitId, index, { now });
    if (preview.status === 'verified') {
      const departure = preview.timeline[index - 1].departure;
      const adjustment = { visitId: previous.visitId, name: previous.name, fromMinutes: previous.durationMinutes,
        toMinutes: minutes, departure };
      result = { ...preview, adjustment, extraElapsedMinutes: failed.extraElapsedMinutes - previous.durationMinutes + minutes };
      lo = minutes + 1;
    } else hi = minutes - 1;
  }
  return result;
}

export function searchRecovery(trip, visitId, { now, breakMinutes = 0, preference = 'earliest', dayId } = {}) {
  validateTrip(trip);
  const pending = pendingVisits(trip).find(visit => visit.visitId === visitId);
  if (!pending) throw new TypeError('Choose one pending visit from this trip.');
  if (!Number.isFinite(now) || !Number.isFinite(new Date(now).getTime()) || !preferences.includes(preference)
      || !Number.isInteger(breakMinutes) || breakMinutes < 0 || breakMinutes > 1440) {
    throw new TypeError('Check the clock, tie preference and protected rest.');
  }
  const verified = [], rejected = [], adjustments = [];
  const beforeLegs = tripLegs(trip);
  const draft = structuredClone(trip);
  // A missed flexible time no longer restricts a new slot. Never shorten a saved break.
  const visit = draft.pendingVisits.find(item => item.visitId === visitId);
  if (!visit.fixed) visit.time = '';
  const rest = Math.max(stopRules(trip, visitId).breakMinutes, breakMinutes);
  if (rest) draft.routeData = mergeData(draft.routeData, { stops: [{ visitId, breakMinutes: rest }] });

  function candidate(gap, preview) {
    const { day, index, previous, next } = gap;
    const id = [trip.tripId, trip.currentVersionId, trip.routeRevision, trip.factsRevision, visitId, day.dayId,
      index, rest, preview.adjustment?.visitId, preview.adjustment?.toMinutes].join(':');
    const option = {
      ...preview, tripId: trip.tripId, visitId, candidateId: id, date: day.date, dayNumber: day.offset + 1,
      previousId: previous?.visitId ?? null, nextId: next?.visitId ?? null, index, breakMinutes, preference,
    };
    if (option.status === 'verified') option.forecast = costs(trip, proposed(draft, visit, option), beforeLegs);
    return option;
  }

  const failures = [];
  for (const gap of gaps(draft, visit, now, dayId)) {
    const preview = previewInsertion(draft, gap.day, visitId, gap.index, { now: gap.now });
    if (visit.fixed) {
      preview.status = routeStatuses.blocked;
      preview.blockers.push('Change this fixed commitment manually before rescheduling.');
    }
    const option = candidate(gap, preview);
    if (preview.status === 'verified') verified.push(option);
    else {
      rejected.push(option);
      if (!visit.fixed && preview.status === 'blocked') failures.push([gap, preview]);
    }
  }
  if (!dayId && !verified.length) {
    for (const [gap, failed] of failures) {
      const preview = adjustedSlot(draft, visit, gap, failed);
      if (preview) adjustments.push(candidate(gap, preview));
    }
  }
  const compare = rank(preference);
  return {
    verified: verified.sort(compare), adjustments: adjustments.sort(compare), rejected,
    unresolved: rejected.some(item => item.status === 'unverified'),
  };
}

// Recompute instead of accepting an externally supplied itinerary. Local review
// owns approval, revision increments, undo and the only storage write.
export function recoverySnapshot(trip, candidate, { now, confirmAdjustment = false } = {}) {
  const { visitId, breakMinutes, preference } = candidate;
  const report = searchRecovery(trip, visitId, { now, breakMinutes, preference });
  const fresh = [...report.verified, ...report.adjustments].find(item => item.candidateId === candidate.candidateId);
  if (!fresh || canonical(candidate) !== canonical(fresh)) {
    throw new Error('The slot or its impact changed. Review a fresh preview.');
  }
  if (fresh.adjustment && confirmAdjustment !== true) throw new Error('Confirm the shorter visit separately.');
  const draft = structuredClone(trip);
  const visit = draft.pendingVisits.find(item => item.visitId === visitId);
  const rest = fresh.timeline[fresh.index].breakMinutes;
  if (rest) draft.routeData = mergeData(draft.routeData, { stops: [{ visitId, breakMinutes: rest }] });
  return proposed(draft, visit, fresh);
}

// Only a real pending activity may replace a disrupted stop. Require an
// unadjusted slot on the selected day. No change to a second day or
// shortening of an existing visit is implied by this choice.
export function replacementForDay(trip, dayId, visitId, now) {
  validateTrip(trip);
  const draft = structuredClone(trip);
  const day = draft.days.find(item => item.dayId === dayId);
  const pending = pendingVisits(draft).find(item => item.visitId === visitId);
  if (!pending) throw new TypeError('Choose one pending visit from this trip.');
  if (!day || !Number.isFinite(now) || !Number.isFinite(new Date(now).getTime())) throw new TypeError('Choose a dated day.');
  if (pending.fixed || activeReservation(draft, visitId)) {
    return { rejected: [{ blockers: ['Change this fixed commitment manually before rescheduling.'], missing: [] }] };
  }
  pending.time = '';
  const stops = upcomingVisits(draft, day).map(stop => stop.visitId);
  const slots = [], rejected = [];
  // The skipped draft may need a direct transfer that no inserted route
  // uses. Check the actual order at each gap, including the return leg.
  for (const gap of gaps(draft, pending, now, dayId)) {
    const order = [...stops];
    order.splice(gap.index, 0, visitId);
    const route = validateRoute(draft, day, { order, now: gap.now });
    if (route.status !== routeStatuses.verified) rejected.push(route);
    else slots.push({ ...route, dayId, index: gap.index, nextId: gap.next?.visitId, now: gap.now });
  }
  // Compare absolute totals since the skipped draft may have no known
  // walking time. Ordinary recovery still ranks by extra travel first.
  slots.sort((a, b) => compareWalking(a.walkingMinutes, b.walkingMinutes)
    || a.travelMinutes - b.travelMinutes || a.index - b.index);
  for (const slot of slots) {
    const next = proposed(draft, pending, slot);
    // Saving the calculated wall time can reveal a repeated local time.
    const route = validateRoute(next, day, { now: slot.now });
    if (route.status === routeStatuses.verified) return { trip: next, index: slot.index };
    rejected.push(route);
  }
  return { rejected };
}
