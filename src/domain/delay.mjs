import { compareForecast } from './forecast.mjs';
import { localClock, recoverySnapshot, replacementForDay, searchRecovery } from './recovery.mjs';
import { activeReservation, reservationConflict } from './reserved-stops.mjs';
import { mergeData } from './route-data.mjs';
import { compareWalking, dayRules, routeClock, stopRules, tripLegs, validateRoute } from './routes.mjs';
import { validateTrip } from './trips.mjs';
import { canonical, requireFields, validateId } from './validation.mjs';
import { pendingVisits, upcomingVisits } from './visits.mjs';
import { weatherReport, weatherStops } from './weather.mjs';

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
    || compareWalking(a.walkingMinutes, b.walkingMinutes)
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
    ? feasible.sort((a, b) => compareWalking(a.walkingMinutes, b.walkingMinutes))[0]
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

const stalePlan = 'This replan changed. Compare the day again.';
const weatherNeeded = 'Use a fresh rain forecast for this stop or confirm that you see rain.';
const lowOnline = 'The open forecast shows less than 40% rain. Confirm that you see rain at this stop to continue.';
const lowManual = 'Manual weather shows less than 40% rain. Update or remove it in Weather & clothing to use the forecast, or confirm that you see rain.';
const outdatedManual = 'Manual weather is outdated. Update or remove it in Weather & clothing to use a fresh rain forecast, or confirm that you see rain.';

export function validateDisruptionOperation(op) {
  requireFields(op, ['type', 'dayId', 'startTime', 'skipIds', 'move']);
  check(op.type === 'replanDay' && validClock(op.startTime) && Array.isArray(op.skipIds)
    && new Set(op.skipIds).size === op.skipIds.length, stalePlan);
  validateId(op.dayId);
  for (const id of op.skipIds) validateId(id);
  if (op.move !== null) {
    requireFields(op.move, ['visitId', 'index']);
    validateId(op.move.visitId);
    check(Number.isSafeInteger(op.move.index) && op.move.index >= 0, stalePlan);
  }
}

function currentRain(trip, day, query) {
  if (query.reason !== 'rain') return null;
  if (query.observed === true) return { source: 'observed' };
  const stop = weatherStops(trip, day).find(item => item.visitId === query.visitId);
  const { source, entry, stop: saved, expiresAt } = query.weather ?? {};
  check(stop && saved && canonical(stop) === canonical(saved) && entry, weatherNeeded);
  // The saved override still takes priority when the forecast panel is
  // open. Never silently switch sources at review or approval time.
  check(weatherReport(stop, entry, {}, query.now).fresh, source === 'manual' ? outdatedManual : weatherNeeded);
  check(source === 'manual' || (source === 'online' && Number.isSafeInteger(expiresAt)
    && expiresAt > query.now && expiresAt <= entry.checkedAt + 3600000), weatherNeeded);
  check(entry.rain >= 40, source === 'manual' ? lowManual : lowOnline);
  return { source, rain: entry.rain, checkedAt: entry.checkedAt, period: entry.period,
    expiresAt: source === 'online' ? expiresAt : entry.checkedAt + 21600000 };
}

function disruptionBase(trip) {
  return { tripId: trip.tripId, revision: trip.revision, version: trip.currentVersionId,
    route: trip.routeRevision, facts: trip.factsRevision };
}

function disruptedContext(trip, dayId, query) {
  const { reason, visitId, replacementId, baseTime, delayMinutes = 0, now } = query;
  validateTrip(trip);
  const day = trip.days.find(d => d.dayId === dayId);
  check(day?.date && Number.isFinite(now), 'Choose a dated day.');
  check(!reservationMismatch(trip, day), 'Resolve the reservation conflict before comparing routes.');
  const active = upcomingVisits(trip, day);
  check(active.length > 0, 'This day has no unfinished stops.');
  const rules = dayRules(trip, day);
  const zone = rules.timeZone || active[0].timeZone;
  check(zone && rules.origin, 'Set the current start location and day time zone in Route settings.');
  check(['rain', 'delay', 'fatigue', 'cancel'].includes(reason), stalePlan);
  const clock = routeClock(trip, day, zone);
  check(validClock(baseTime) && Number.isInteger(delayMinutes) && delayMinutes >= 0 && delayMinutes < 1440,
    'Enter a local time and a delay between 0 and 1439 minutes.');
  const base = clock.at(baseTime);
  check(base != null, 'Check the missing or repeated local time.');
  const start = base + delayMinutes;
  const startTime = clock.display(start);
  check(!clock.outside(start) && clock.at(startTime) === start, 'Choose an unambiguous start on the same day.');
  // routeClock.at already subtracts the stop's UTC offset. Its minute
  // count is relative to UTC midnight and can be negative or exceed 1440.
  // Both the cutoff and replacement search need this same absolute instant.
  const departure = Date.parse(day.date + 'T00:00:00Z') + start * 60000;
  check(departure >= Math.floor(now / 60000) * 60000,
    'The departure time has passed. Enter the current local time for a fresh preview.');
  const protectedStops = [], flexible = [];
  for (const visit of active) {
    const record = activeReservation(trip, visit.visitId);
    const rest = stopRules(trip, visit.visitId).breakMinutes;
    if (record || visit.fixed || rest) {
      protectedStops.push({ visitId: visit.visitId, name: visit.name, kind: record ? 'booked' : visit.fixed ? 'fixed' : 'rest',
        time: record?.time || visit.time, zone: record?.timeZone || visit.timeZone || zone, rest });
    } else flexible.push(visit);
  }
  const targeted = ['rain', 'cancel'].includes(reason);
  if (targeted) check(flexible.some(v => v.visitId === visitId), 'Choose an unfinished flexible stop without a protected break.');
  const replacement = replacementId && pendingVisits(trip).find(item => item.visitId === replacementId);
  check(!replacementId || (targeted && replacement && !replacement.fixed && !activeReservation(trip, replacementId)),
    'Choose an available activity from Pending.');
  const weather = currentRain(trip, day, query);
  const proof = canonical({ ...disruptionBase(trip), dayId, reason, baseTime, delayMinutes, startTime, weather,
    target: targeted ? visitId : null, replacement: replacementId || null });
  return { trip, day, active, flexible, protectedStops, targeted, zone, startTime, departure, replacement, proof, weather };
}

// Produce bounded alternatives from saved directed legs. Missing travel
// data is never filled in with a coordinate estimate or a provider request.
function disruptionChoices(trip, dayId, query) {
  const ctx = disruptedContext(trip, dayId, query);
  const { day, active, flexible, protectedStops, targeted, zone, startTime, departure, replacement, proof, weather } = ctx;
  const original = validateRoute(trip, day, { startTime });
  const choices = [], blockers = new Set(), replacementBlockers = new Set();
  const rules = dayRules(trip, day);
  const beforeLegs = tripLegs(trip);
  const attempted = new Set();
  let minimumExcludedWalk = null;
  function consider(draft, skipped, move = null) {
    const route = validateRoute(draft, draft.days[day.offset]);
    if (route.status !== 'verified') {
      const problems = move ? replacementBlockers : blockers;
      for (const issue of [...route.blockers, ...route.missing]) problems.add(issue);
      return;
    }
    if (query.reason === 'fatigue' && route.walkingMinutes == null) {
      blockers.add('Enter walking minutes for each transfer to compare walking times.');
      return;
    }
    if (query.reason === 'fatigue' && original.walkingMinutes != null && route.walkingMinutes > original.walkingMinutes) {
      // Only count verified alternatives. Missing legs and missed commitments
      // keep their own explanations even when a longer walk would work.
      minimumExcludedWalk = Math.min(minimumExcludedWalk ?? Infinity, route.walkingMinutes);
      return;
    }
    const operation = { type: 'replanDay', dayId, startTime, skipIds: skipped.map(v => v.visitId), move };
    const forecast = compareForecast(trip, draft, { beforeLegs, afterLegs: tripLegs(draft) });
    choices.push({ draft, operation, route, forecast,
      skipped: skipped.map(({ visitId, name }) => ({ visitId, name })),
      replacement: move ? { visitId: move.visitId, name: replacement.name } : null });
  }
  function trySkipping(rows) {
    const identifier = canonical(rows.map(v => v.visitId));
    if (attempted.has(identifier) || (!rows.length && rules.startTime === startTime)) return;
    attempted.add(identifier);
    const { draft, skipped } = projection({ ...ctx, flexible: rows }, null);
    if (rows.length < active.length) consider(draft, skipped);
    if (replacement && rows.length === 1) {
      const result = replacementForDay(draft, dayId, replacement.visitId, departure);
      if (result.trip) consider(result.trip, skipped, { visitId: replacement.visitId, index: result.index });
      else {
        for (const slot of result.rejected) {
          for (const issue of [...slot.blockers, ...slot.missing]) replacementBlockers.add(issue);
        }
      }
    }
  }
  if (targeted) {
    trySkipping(flexible.filter(v => v.visitId === query.visitId));
  } else {
    trySkipping([]);
    // Retain a short list of single-stop alternatives even on long days.
    for (const visit of flexible) {
      if (choices.length >= 6) break;
      trySkipping([visit]);
    }
  }
  trySkipping(flexible);
  // Only fatigue prioritizes a shorter walk over keeping other visits.
  choices.sort((a, b) => {
    const walking = compareWalking(a.route.walkingMinutes, b.route.walkingMinutes);
    return (query.reason === 'fatigue' ? walking : 0)
      || a.skipped.length - b.skipped.length
      || Number(a.route.walkingMinutes == null) - Number(b.route.walkingMinutes == null)
      || Number(Boolean(b.replacement)) - Number(Boolean(a.replacement))
      || (targeted ? walking : 0)
      || a.route.elapsedMinutes - b.route.elapsedMinutes;
  });
  return { proof, weather, zone, startTime, protected: protectedStops, original, choices,
    minimumExcludedWalk: choices.length ? null : minimumExcludedWalk,
    blockers: [...blockers], replacementBlockers: [...replacementBlockers] };
}

export function compareDisruption(trip, dayId, query) {
  const { choices, ...report } = disruptionChoices(trip, dayId, query);
  return { ...report, options: choices.map(({ draft, ...item }) => item) };
}

// Weather and observed conditions stay in the owner's open review. An
// imported file or shared request cannot supply this separate consent.
export function disruptionSnapshot(trip, op, context, now) {
  validateDisruptionOperation(op);
  check(context?.query && typeof context.proof === 'string', stalePlan);
  // A new owner revision can change a stop's label without advancing
  // its route version. Reject the old plan before interpreting its weather.
  let reviewed;
  try { reviewed = JSON.parse(context.proof); } catch { throw new TypeError(stalePlan); }
  check(Object.entries(disruptionBase(trip)).every(([key, value]) => reviewed?.[key] === value), stalePlan);
  const report = disruptionChoices(trip, op.dayId, { ...context.query, now });
  check(report.proof === context.proof, stalePlan);
  const match = report.choices.find(item => canonical(item.operation) === canonical(op));
  check(match, stalePlan);
  return match.draft;
}
