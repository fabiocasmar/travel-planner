import { activeReservation } from './reserved-stops.mjs';
import { dayDefaults, knownMode, legDefaults, legKey, mergeData, stopDefaults } from './route-data.mjs';
import { normalizeMode } from './transport.mjs';
import { advanceRoute, validateTrip } from './trips.mjs';
import { editVisit, pendingVisits, upcomingVisits } from './visits.mjs';

export const routeStatuses = Object.freeze({ blocked: 'blocked', unverified: 'unverified', verified: 'verified' });

export function configureRoute(trip, patch) {
  const next = structuredClone(trip);
  next.routeData = mergeData(next.routeData, patch);
  advanceRoute(next);
  return validateTrip(next);
}

export function saveMeal(trip, visitId, changes, confirmed = false) {
  const next = editVisit(trip, visitId, changes, { confirmed });
  next.routeData = mergeData(next.routeData, { stops: [{ visitId, meal: true }] });
  return validateTrip(next);
}

export function dayRules(trip, day) {
  return trip.routeData?.days.find(item => item.dayId === day.dayId) ?? dayDefaults;
}

export function stopRules(trip, visitId) {
  return trip.routeData?.stops.find(item => item.visitId === visitId) ?? stopDefaults;
}

// The active itinerary supplies the sequence. Saved matrix rows never supply order.
function context(trip, day) {
  const current = trip.days.find(item => item.dayId === day.dayId);
  if (!current) throw new TypeError('Day is outside this trip.');
  const protect = visit => {
    const record = activeReservation(trip, visit.visitId);
    return record ? { ...visit, fixed: true, time: record.time, timeZone: record.timeZone } : visit;
  };
  const stops = upcomingVisits(trip, current).map(protect);
  const pending = pendingVisits(trip).map(protect);
  return {
    trip, day: current, rules: dayRules(trip, current), stops, pending,
    byId: new Map([...stops, ...pending].map(visit => [visit.visitId, visit])),
    saved: new Map(trip.routeData?.legs.filter(leg => leg.dayId === current.dayId).map(leg => [legKey(leg), leg])),
    settings: new Map(trip.routeData?.stops.map(stop => [stop.visitId, stop])),
    clocks: new Map(),
  };
}

function directed(ctx, from, to) {
  const ids = { dayId: ctx.day.dayId, fromId: from?.visitId ?? null, toId: to?.visitId ?? null };
  let mode = normalizeMode(to ? to.mode : ctx.rules.returnMode);
  if (!mode) {
    const matches = [...ctx.saved.values()].filter(l => l.fromId === ids.fromId && l.toId === ids.toId);
    if (matches.length === 1) mode = matches[0].mode;
  }
  const legId = legKey({ ...ids, mode });
  const leg = { ...legDefaults, ...ctx.saved.get(legId), ...ids, legId, mode };
  if (leg.minutes != null) {
    const walking = mode === 'walking' ? leg.minutes : leg.walkingMinutes ?? 0;
    leg.walkingMinutes = Math.ceil(walking * ctx.rules.pacePercent / 100);
    leg.minutes += leg.walkingMinutes - walking;
  }
  return leg;
}

function plan(ctx, order, omitted = []) {
  const ids = order ?? ctx.stops.map(visit => visit.visitId);
  const seen = new Set([...ids, ...omitted]);
  if (seen.size !== ids.length + omitted.length || [...seen].some(id => !ctx.byId.has(id)) ||
      ctx.stops.some(stop => !seen.has(stop.visitId) || (stop.fixed && omitted.includes(stop.visitId)))) {
    throw new TypeError('Keep each active stop once and preserve fixed commitments.');
  }
  const stops = ids.map(id => ctx.byId.get(id));
  const legs = [];
  for (const [i, visit] of stops.entries()) {
    if (i || ctx.rules.origin) legs.push(directed(ctx, stops[i - 1], visit));
  }
  if (stops.length && ctx.rules.returnTo) legs.push(directed(ctx, stops.at(-1), null));
  return { order: ids, stops, legs };
}

export function routeLegs(trip, day, order) {
  return plan(context(trip, day), order).legs;
}

export function tripLegs(trip) {
  return trip.days.filter(day => day.visits.length).flatMap(day => routeLegs(trip, day));
}

const mins = clock => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3));
const pad = n => String(n).padStart(2, '0');

// Resolve a calendar clock against the visit's IANA zone, independent of the
// host clock. Missing and repeated daylight-saving times require review.
function calendar(ctx, zone) {
  if (!ctx.clocks.has(zone)) ctx.clocks.set(zone, calendarClock(ctx.day.date, zone));
  return ctx.clocks.get(zone);
}

// Preparation and cancellation deadlines can fall outside the trip dates.
export function calendarClock(date, zone) {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  const base = Date.parse(date + 'T00:00:00Z') || 0;
  const cache = new Map();
  function local(minute) {
    if (!cache.has(minute)) {
      const p = Object.fromEntries(formatter.formatToParts(base + minute * 60000).map(i => [i.type, i.value]));
      const day = Date.parse([p.year.padStart(4, '0'), p.month, p.day].join('-') + 'T00:00:00Z');
      cache.set(minute, (day - base) / 60000 + Number(p.hour) * 60 + Number(p.minute));
    }
    return cache.get(minute);
  }
  const offsets = new Set([-1440, 0, 1440, 2880].map(m => local(m) - m));
  const clock = {
    at(value) {
      const n = mins(value);
      const choices = [...offsets].map(offset => n - offset).filter(time => local(time) === n);
      return choices.length === 1 ? choices[0] : null;
    },
    display(minute) {
      const n = (local(minute) % 1440 + 1440) % 1440;
      return pad(Math.floor(n / 60)) + ':' + pad(n % 60);
    },
    outside(minute) { return local(minute) < 0 || local(minute) >= 1440; },
    overrun(minute) { return Math.max(0, -local(minute), local(minute) - 1439); },
  };
  return clock;
}

// Compare explicit departures and deadlines in elapsed minutes using the same
// date and zone conversion as route validation, including daylight saving.
export function routeClock(trip, day, zone) {
  return calendar(context(trip, day), zone);
}

function checkRoute(ctx, options) {
  const { order, stops, legs } = plan(ctx, options.order, options.omittedIds);
  const { rules } = ctx;
  const blockers = [], missing = [], timeline = [], margins = [];
  let unknownTravel = false;
  const incoming = new Map(legs.map(leg => [leg.toId, leg]));
  const dayZone = rules.timeZone || stops[0]?.timeZone;
  const dayClock = calendar(ctx, dayZone);
  if (stops.length && !ctx.day.date) missing.push('Choose a date for this day.');
  if (stops.length && !dayZone) missing.push('Set a time zone for this day.');
  function time(value, clock = dayClock) {
    const minute = clock.at(value);
    if (minute === null) missing.push('Check a missing or repeated local time.');
    return minute ?? mins(value);
  }
  const departure = options.startTime || rules.startTime || (!rules.origin && stops[0]?.time);
  if (stops.length && !departure) missing.push('Enter a start time.');
  const start = Math.max(departure ? time(departure) : 0, options.now ? time(options.now) : -Infinity);
  let cursor = start, walking = 0, travel = 0, cost = 0, unknownCost = false, unknownTime = false;
  // A shared review can compare failures by stable stop identity and
  // severity. Keep these diagnostics out of the returned route and UI.
  function block(message, kind, targets = [], amount = 1) {
    blockers.push(message);
    options.onBlocker?.({ kind, targets, amount });
  }
  function access(item, label, visitId) {
    if (!rules.accessible) return;
    if (item.accessible === false) {
      if (visitId) block(label + ' is inaccessible.', 'stopAccess', [visitId]);
      else block(label + ' is inaccessible.', 'travelAccess', [item.fromId, item.toId]);
    }
    if (item.accessible == null) missing.push('Confirm accessibility for ' + label + '.');
  }
  function transfer(leg, label) {
    if (!leg) return;
    access(leg, 'travel to ' + label);
    if (leg.minutes == null || !knownMode(leg.mode)) {
      missing.push('Enter the travel mode and minutes to ' + label + '.');
      unknownTime = true;
      unknownTravel = true;
    }
    cursor += leg.minutes ?? 0;
    travel += leg.minutes ?? 0;
    walking += leg.walkingMinutes ?? 0;
    if (leg.estimateMinor == null) unknownCost = true;
    else cost += leg.estimateMinor;
  }
  for (const [i, visit] of stops.entries()) {
    const { visitId, name, fixed, durationMinutes } = visit;
    const stop = ctx.settings.get(visitId) ?? stopDefaults;
    const record = activeReservation(ctx.trip, visitId);
    if (record && record.date !== ctx.day.date) block('The confirmed reservation is on another day.', 'bookingDay', [visitId]);
    const clock = calendar(ctx, visit.timeZone || dayZone);
    const leg = incoming.get(visitId);
    transfer(leg, name);
    access(stop, name, visitId);
    const arrival = cursor;
    const scheduled = visit.time ? time(visit.time, clock) : null;
    if (!durationMinutes) {
      missing.push('Enter a duration for ' + name + '.');
      unknownTime = true;
    }
    if (!fixed && !stop.alwaysOpen && (!stop.opens || !stop.closes)) missing.push('Check opening hours for ' + name + '.');
    if (stop.opens && !stop.alwaysOpen) cursor = Math.max(cursor, time(stop.opens, clock));
    let margin = null;
    if (fixed) {
      margin = scheduled - stop.bufferMinutes - cursor;
      margins.push(margin);
      if (margin < 0) block('Late for ' + name + ' by ' + -margin + ' min.', 'late', [visitId], -margin);
    }
    if (scheduled != null) cursor = Math.max(cursor, scheduled);
    const begin = cursor;
    cursor += durationMinutes ?? 0;
    if (!stop.alwaysOpen && stop.closes) {
      const overtime = cursor - time(stop.closes, clock);
      if (overtime > 0) block(name + ' closes too early.', 'closed', [visitId], overtime);
    }
    cursor += stop.breakMinutes;
    const overrun = Math.max(clock.overrun(begin), clock.overrun(cursor));
    if (overrun) block(name + ' crosses the day boundary.', 'boundary', [visitId], overrun);
    timeline.push({
      visitId, number: i + 1, legId: leg?.legId ?? null, name, meal: stop.meal, fixed: Boolean(fixed),
      arrival: clock.display(arrival), start: clock.display(begin), departure: clock.display(cursor),
      arrivalMinutes: arrival - start, waitMinutes: begin - arrival, durationMinutes,
      breakMinutes: stop.breakMinutes, slackMinutes: margin,
    });
  }
  transfer(incoming.get(null), 'the return stop');
  if (rules.walkingLimit != null && walking > rules.walkingLimit) {
    block('Daily walking limit exceeded.', 'walking', [], walking - rules.walkingLimit);
  }
  if (stops.length && rules.returnBy) {
    if (!rules.returnTo) missing.push('Enter a return location.');
    const margin = time(rules.returnBy) - cursor;
    margins.push(margin);
    if (margin < 0) block('Late return by ' + -margin + ' min.', 'lateReturn', [], -margin);
  }
  if (stops.length && rules.returnTo && dayClock.outside(cursor)) {
    block('Return crosses the day boundary.', 'returnBoundary', [], dayClock.overrun(cursor));
  }
  if (!Number.isSafeInteger(cost)) throw new TypeError('Travel estimate is too large.');
  return {
    order, timeline, legs, blockers, missing,
    status: blockers.length ? routeStatuses.blocked : missing.length ? routeStatuses.unverified : routeStatuses.verified,
    travelMinutes: unknownTravel ? null : travel, walkingMinutes: unknownTravel ? null : walking,
    elapsedMinutes: unknownTime ? null : cursor - start, estimateMinor: unknownCost ? null : cost,
    slackMinutes: unknownTime ? null : margins[0] ?? null, tight: !unknownTime && margins.includes(0),
    returnSlackMinutes: rules.returnBy && !unknownTime ? margins.at(-1) ?? null : null,
  };
}

export function validateRoute(trip, day, options = {}) {
  return checkRoute(context(trip, day), options);
}

const delta = (a, b) => a == null || b == null ? null : a - b;

function compare(ctx, before, after, fromIndex = 0) {
  const next = after.timeline.slice(fromIndex).find(stop => stop.fixed);
  const original = next && before.timeline.find(stop => stop.visitId === next.visitId);
  const elapsed = next && original ? delta(next.arrivalMinutes, original.arrivalMinutes)
    : delta(after.elapsedMinutes, before.elapsedMinutes);
  const missing = [...new Set([...after.missing, ...before.missing])];
  return {
    ...after, missing, currentVersionId: ctx.trip.currentVersionId, factsRevision: ctx.trip.factsRevision,
    routeRevision: ctx.trip.routeRevision, dayId: ctx.day.dayId,
    status: missing.length && after.status === 'verified' ? routeStatuses.unverified : after.status,
    slackMinutes: after.elapsedMinutes == null ? null : next?.slackMinutes ?? after.returnSlackMinutes,
    extraTravelMinutes: delta(after.travelMinutes, before.travelMinutes),
    extraWalkingMinutes: delta(after.walkingMinutes, before.walkingMinutes),
    extraElapsedMinutes: before.elapsedMinutes == null || after.elapsedMinutes == null ? null : elapsed,
    costDeltaMinor: delta(after.estimateMinor, before.estimateMinor),
  };
}

export function previewInsertion(trip, day, visitId, index, options = {}) {
  const ctx = context(trip, day);
  if (!ctx.pending.some(item => item.visitId === visitId) || !Number.isInteger(index) || index < 0 || index > ctx.stops.length) {
    throw new TypeError('Choose a pending visit and a valid gap.');
  }
  const order = ctx.stops.map(visit => visit.visitId);
  const before = checkRoute(ctx, { ...options, order: [...order] });
  order.splice(index, 0, visitId);
  const after = checkRoute(ctx, { ...options, order });
  return compare(ctx, before, after, index + 1);
}

// Preserve locked positions. Search all small flexible permutations, then
// compare local swaps on longer routes. A suggestion need not be a global optimum.
function* alternatives(ctx) {
  const order = ctx.stops.map(v => v.visitId);
  const slots = ctx.stops.flatMap((visit, i) => visit.fixed ? [] : [i]);
  function* permute(i) {
    if (i === slots.length) return yield [...order];
    for (let j = i; j < slots.length; j++) {
      const a = slots[i], b = slots[j];
      [order[a], order[b]] = [order[b], order[a]];
      yield* permute(i + 1);
      [order[a], order[b]] = [order[b], order[a]];
    }
  }
  if (slots.length <= 6) return yield* permute(0);
  for (let i = 0; i < Math.min(64, slots.length); i++) {
    for (let j = i + 1; j < Math.min(i + 5, slots.length); j++) {
      const copy = [...order], a = slots[i], b = slots[j];
      [copy[a], copy[b]] = [copy[b], copy[a]];
      yield copy;
    }
  }
}

function distance(ctx, order) {
  const points = order.map(id => ctx.settings.get(id));
  if (points.some(point => point?.latitude == null)) return 0;
  return points.slice(1).reduce((sum, point, i) =>
    sum + Math.hypot(point.latitude - points[i].latitude, point.longitude - points[i].longitude), 0);
}

export function suggestOrder(trip, day) {
  const ctx = context(trip, day);
  const before = checkRoute(ctx, {});
  let best = before;
  for (const order of alternatives(ctx)) {
    const candidate = checkRoute(ctx, { order });
    if (candidate.status !== 'verified') continue;
    if (best.status !== 'verified' || candidate.travelMinutes < best.travelMinutes ||
      (candidate.travelMinutes === best.travelMinutes && distance(ctx, order) < distance(ctx, best.order))) best = candidate;
  }
  return { ...compare(ctx, before, best), changed: best !== before };
}

export function applyOrder(trip, day, preview) {
  const fresh = suggestOrder(trip, day);
  if (!fresh.changed || fresh.status !== 'verified' || JSON.stringify(preview) !== JSON.stringify(fresh)) {
    throw new Error('Check the updated route before applying changes.');
  }
  const next = structuredClone(trip);
  const target = next.days.find(item => item.dayId === day.dayId);
  const visits = new Map(target.visits.map(visit => [visit.visitId, visit]));
  let index = 0;
  target.visits = target.visits.map(visit => fresh.order.includes(visit.visitId) ? visits.get(fresh.order[index++]) : visit);
  advanceRoute(next);
  return validateTrip(next);
}
