import { compareForecast } from './forecast.mjs';
import { localClock, recoverySnapshot, searchRecovery } from './recovery.mjs';
import { activeReservation, reservationConflict } from './reserved-stops.mjs';
import { mergeData } from './route-data.mjs';
import { dayRules, routeClock, stopRules, tripLegs, validateRoute } from './routes.mjs';
import { validateTrip } from './trips.mjs';
import { requireFields, validateId } from './validation.mjs';
import { upcomingVisits } from './visits.mjs';

function check(valid, message = 'Check this delay choice.') {
  if (!valid) throw new TypeError(message);
}

const validClock = time => typeof time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(time);

export function validateDelayOperation(op) {
  requireFields(op, ['type', 'dayId', 'startTime', 'keepId', 'move']);
  check(op.type === 'delayChoice' && validClock(op.startTime));
  validateId(op.dayId);
  if (op.keepId !== null) validateId(op.keepId);
  if (op.move !== null) {
    requireFields(op.move, ['visitId', 'dayId', 'index']);
    validateId(op.move.visitId);
    validateId(op.move.dayId);
    check(Number.isSafeInteger(op.move.index) && op.move.index >= 0);
  }
}

function reservationMismatch(trip, day) {
  return trip.reservations?.some(r => (r.dayId === day.dayId || day.visits.some(v => v.visitId === r.visitId))
    && reservationConflict(trip, r));
}

// Only consider flexible stops before the next deadline. A protected rest is
// tied to its stop, so that stop stays on every route with its full duration.
function situation(trip, dayId, { now, baseTime, delayMinutes = 0 }) {
  validateTrip(trip);
  const day = trip.days.find(d => d.dayId === dayId);
  check(day?.date, 'Choose a dated day.');
  check(!reservationMismatch(trip, day), 'Resolve the reservation conflict before comparing routes.');
  const rules = dayRules(trip, day);
  const active = upcomingVisits(trip, day);
  const zone = rules.timeZone || active[0]?.timeZone;
  check(zone && rules.origin, 'Set the current start location and day time zone in Route settings.');
  const fixed = active.findIndex(v => v.fixed || activeReservation(trip, v.visitId));
  check(fixed !== -1, 'Set a fixed stop or confirmed reservation ahead to compare routes.');
  const target = active[fixed];
  const deadline = activeReservation(trip, target.visitId) ?? target;
  const clock = routeClock(trip, day, zone);
  const due = routeClock(trip, day, deadline.timeZone || zone).at(deadline.time);
  check(validClock(baseTime) && Number.isFinite(now) && Number.isInteger(delayMinutes)
    && delayMinutes >= 0 && delayMinutes < 1440, 'Enter a local time and a delay between 0 and 1439 minutes.');
  const base = clock.at(baseTime);
  check(base != null && due != null, 'Check the missing or repeated local time.');
  const start = base + delayMinutes;
  const startTime = clock.display(start);
  check(!clock.outside(start) && clock.at(startTime) === start, 'Choose an unambiguous start on the same day.');
  const current = localClock(now, zone);
  check(day.date > current.date || (day.date === current.date && startTime >= current.time),
    'The departure time has passed. Enter the current local time for a fresh preview.');
  const dueBy = due - stopRules(trip, target.visitId).bufferMinutes;
  const prefix = active.slice(0, fixed);
  const flexible = prefix.filter(v => !stopRules(trip, v.visitId).breakMinutes);
  // An opening on tomorrow's calendar can already have passed in another
  // time zone. Search from the delayed instant, not the original wall clock.
  const departure = Date.parse(day.date + 'T00:00:00Z') + start * 60000;
  return { trip, day, zone, departure, startTime, start, clock, dueBy, flexible, target,
    targetTime: deadline.time, targetZone: deadline.timeZone || zone };
}

function projection(ctx, keepId) {
  const { trip, day, zone, startTime, flexible } = ctx;
  check(keepId === null || flexible.some(v => v.visitId === keepId), 'Choose a flexible stop before this commitment.');
  const skip = new Set(flexible.filter(v => v.visitId !== keepId).map(v => v.visitId));
  const draft = structuredClone(trip);
  const source = draft.days[day.offset];
  const skipped = source.visits.filter(v => skip.has(v.visitId));
  source.visits = source.visits.filter(v => !skip.has(v.visitId));
  if (skipped.length) (draft.pendingVisits ??= []).push(...skipped);
  draft.routeData = mergeData(draft.routeData, { days: [{ dayId: day.dayId, startTime, timeZone: zone }] });
  return { draft: validateTrip(draft), skipped };
}

function metrics(ctx, route) {
  const { trip, day, start, clock, zone, dueBy } = ctx;
  const index = route.timeline.findIndex(row => row.fixed);
  const target = route.timeline[index];
  const prior = route.timeline.slice(0, index);
  const legs = route.legs.slice(0, index + 1);
  const sum = (values, key) => values.some(item => item[key] == null) ? null
    : values.reduce((n, item) => n + item[key], 0);
  const walkingMinutes = sum(legs, 'walkingMinutes');
  const visitMinutes = sum(prior, 'durationMinutes');
  const restMinutes = sum(prior, 'breakMinutes');
  const waitMinutes = sum(prior, 'waitMinutes');
  const travelMinutes = sum(legs, 'minutes');
  const known = travelMinutes != null && visitMinutes != null;
  const durationMinutes = known ? target.arrivalMinutes : null;
  // Work backwards so opening waits can absorb a later departure, but never
  // move the end of a visit past its closing time.
  let latest = dueBy;
  if (known) {
    for (let i = index; i >= 0; i--) {
      if (i < index) {
        const row = prior[i];
        const rule = stopRules(trip, row.visitId);
        latest -= row.breakMinutes;
        if (!rule.alwaysOpen && rule.closes) {
          const stop = day.visits.find(v => v.visitId === row.visitId);
          const close = routeClock(trip, day, stop.timeZone || zone).at(rule.closes);
          latest = Math.min(latest, close ?? -Infinity);
        }
        latest -= row.durationMinutes;
      }
      latest -= legs[i].minutes;
    }
  }
  const latestStart = known && Number.isFinite(latest) && !clock.outside(latest)
    && clock.at(clock.display(latest)) === latest ? clock.display(latest) : null;
  return { durationMinutes, walkingMinutes, travelMinutes, visitMinutes, restMinutes, waitMinutes,
    slackMinutes: known ? dueBy - start - durationMinutes : null, latestStart };
}

function choicesFor(ctx, draft, visitId) {
  const report = searchRecovery(draft, visitId, { now: ctx.departure });
  const moves = report.verified.filter(slot => {
    const day = draft.days[slot.dayNumber - 1];
    if (day.offset < ctx.day.offset || reservationMismatch(draft, day)) return false;
    // Same-day recovery must follow the protected commitment, never undo
    // the choice by inserting the omitted visit back into the original gap.
    return day.offset > ctx.day.offset || slot.index > slot.order.indexOf(ctx.target.visitId);
  });
  return { moves, unresolved: report.unresolved };
}

function option(ctx, kind, keepId) {
  const { trip, day, startTime } = ctx;
  const { draft, skipped } = projection(ctx, keepId);
  const route = validateRoute(draft, draft.days[day.offset]);
  return { kind, route, ...metrics(ctx, route), draft,
    pending: skipped.map(({ visitId, name }) => ({ visitId, name })),
    operation: { type: 'delayChoice', dayId: day.dayId, startTime, keepId, move: null } };
}

function describe(ctx, { draft, ...item }) {
  const moves = [];
  let unresolved = false;
  if (item.route.status === 'verified') {
    for (const visit of item.pending) {
      const result = choicesFor(ctx, draft, visit.visitId);
      if (result.moves.length) moves.push(result.moves[0]);
      unresolved ||= result.unresolved;
    }
  }
  const forecast = compareForecast(ctx.trip, draft, { beforeLegs: tripLegs(ctx.trip), afterLegs: tripLegs(draft) });
  return { ...item, moves, unresolved, forecast };
}

export function compareDelay(trip, dayId, options) {
  const ctx = situation(trip, dayId, options);
  const { goal = 'auto', tired = dayRules(trip, ctx.day).pacePercent > 100, familyStopId = '' } = options;
  check(['auto', 'walk', 'keep'].includes(goal));
  const route = validateRoute(trip, ctx.day, { startTime: ctx.startTime });
  const original = { route, ...metrics(ctx, route) };
  const preference = goal !== 'auto' ? goal : tired ? 'walk' : 'keep';
  // Compare the direct route to the best one-stop alternative. Family
  // preferences only affect the ranking among equally feasible routes.
  const status = { verified: 0, blocked: 1, unverified: 2 };
  const family = item => Number(item.operation.keepId === familyStopId);
  const rank = (a, b) => status[a.route.status] - status[b.route.status] || family(b) - family(a)
    || (a.walkingMinutes ?? Infinity) - (b.walkingMinutes ?? Infinity)
    || b.slackMinutes - a.slackMinutes;
  let kept;
  for (const visit of ctx.flexible) {
    const candidate = option(ctx, 'keep', visit.visitId);
    if (!kept || rank(candidate, kept) < 0) kept = candidate;
  }
  const choices = [option(ctx, 'walk', null)];
  if (kept) choices.push(kept);
  const feasible = choices.filter(item => item.route.status === 'verified');
  const recommended = preference === 'walk'
    ? feasible.sort((a, b) => a.walkingMinutes - b.walkingMinutes)[0]
    : feasible.find(o => o.kind === 'keep') ?? feasible[0];
  return {
    startTime: ctx.startTime, dueBy: ctx.clock.display(ctx.dueBy), availableMinutes: ctx.dueBy - ctx.start,
    zone: ctx.zone, target: ctx.target.name, targetTime: ctx.targetTime, targetZone: ctx.targetZone,
    bufferMinutes: stopRules(trip, ctx.target.visitId).bufferMinutes,
    original, options: choices.map(choice => describe(ctx, choice)), recommended: recommended?.kind ?? null,
  };
}

// The proposal carries IDs, a single absolute local departure and an optional
// selected gap. Rebuild all route and price details from this trip at review.
export function delaySnapshot(trip, op, now) {
  validateDelayOperation(op);
  const ctx = situation(trip, op.dayId, { now, baseTime: op.startTime });
  const { draft, skipped } = projection(ctx, op.keepId);
  check(validateRoute(draft, draft.days[ctx.day.offset]).status === 'verified',
    'The route is no longer verified. Check the clock and saved details.');
  if (!op.move) return draft;
  const { visitId, dayId, index } = op.move;
  check(skipped.some(v => v.visitId === visitId), 'Only move a skipped visit.');
  const candidate = choicesFor(ctx, draft, visitId).moves.find(m => m.dayId === dayId && m.index === index);
  check(candidate, 'The selected slot changed. Preview the routes again.');
  return recoverySnapshot(draft, candidate, { now: ctx.departure });
}
