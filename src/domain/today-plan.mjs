// Served as the shared reader's standalone Today module. The planner can
// compute an approach locally. Readers receive only the projected lead.
const mins = clock => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3));
const pad = n => String(n).padStart(2, '0');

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

export function localClock(now, zone) {
  const format = new Intl.DateTimeFormat('en', {
    timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  const parts = Object.fromEntries(format.formatToParts(now).map(part => [part.type, part.value]));
  return { date: [parts.year, parts.month, parts.day].join('-'), time: parts.hour + ':' + parts.minute };
}

// The travel-time estimate includes walking only once, adjusted for
// the itinerary's walking pace even when it is part of a transit leg.
export function pacedLeg(leg, pacePercent = 100) {
  if (leg.minutes == null) return leg;
  const walking = leg.mode === 'walking' ? leg.minutes : leg.walkingMinutes;
  if (walking == null) return leg;
  const walkingMinutes = Math.ceil(walking * pacePercent / 100);
  return { ...leg, walkingMinutes, minutes: leg.minutes + walkingMinutes - walking };
}

function spending(trip, day) {
  if (trip.offlineDay || !trip.currency || !Array.isArray(trip.expenses)) return {};
  // Both planner and shared rows are posted payments. Holds live in
  // reconciliation and refunds on reservations, outside this gross total.
  const paidMinor = trip.expenses.reduce((sum, e) => sum + (e.dayId === day.dayId ? e.amountMinor : 0), 0);
  return Number.isSafeInteger(paidMinor) ? { paidMinor, currency: trip.currency } : {};
}

// Use the same starting clock as the route. A completed first visit
// still anchors later visits that do not have their own time zone.
export function dayClockZone(day, configured) {
  const first = day.visits[0];
  return configured || day.timeZone || first?.timeZone || first?.zone;
}

// Confirmed visits and then queued visits are in recording order. A leg
// starts at the last stop recorded on this day, or at the unused origin.
export function followsProgress(day, index, facts = []) {
  if (!facts.length) return index === 0;
  const stops = new Set(day.visits.map(visit => visit.visitId));
  let last;
  for (const { visitId } of facts) if (stops.has(visitId)) last = visitId;
  return day.visits[index - 1]?.visitId === last;
}

// Take the first unfinished stop in itinerary order, even if already late.
// Whether a date is today depends on the stop's own local calendar.
export function todayPlan(trip, now = Date.now(), approach) {
  const done = new Set(trip.visitFacts?.map(f => f.visitId));
  const calendar = new Map();
  const nowHere = zone => {
    if (!calendar.has(zone)) {
      try { calendar.set(zone, localClock(now, zone || undefined)); }
      catch { calendar.set(zone, null); }
    }
    return calendar.get(zone);
  };
  let inactive, early, previous;
  let unknown = false;
  // A local date can differ from UTC by a day in either direction.
  // A device on the other side of the date line is not a safe reference.
  const utcDay = Math.floor(now / 86400000);
  const couldBeToday = date => Math.abs(Date.parse(date + 'T00:00:00Z') / 86400000 - utcDay) <= 1;
  const considered = new Set(), unresolved = new Map();
  const itineraryOnly = trip.itineraryOnly || trip.offlineDay;
  if (trip.planning?.stage === 'Completed' || trip.completed === true) return { state: 'completed' };
  for (const day of trip.days) {
    if (!day.date) continue;
    const fallback = dayClockZone(day, trip.routeData?.days.find(rule => rule.dayId === day.dayId)?.timeZone);
    if (!day.visits.length) {
      const clock = nowHere(fallback);
      if (!clock) unknown ||= couldBeToday(day.date);
      else if (day.date === clock.date) inactive ??= { state: 'open', clock, zone: fallback, ...spending(trip, day) };
      continue;
    }
    for (const [index, visit] of day.visits.entries()) {
      const appointment = trip.reservations?.find(row =>
        row.status === 'confirmed' && row.visitId === visit.visitId);
      const date = appointment?.date || day.date;
      const time = appointment?.time || visit.time;
      const zone = appointment?.timeZone || visit.timeZone || visit.zone || fallback;
      const clock = nowHere(zone);
      if (!clock) {
        if (!done.has(visit.visitId) && couldBeToday(date)) {
          unknown = true;
          if (!unresolved.has(date)) unresolved.set(date, { state: 'unknown' });
        }
        continue;
      }
      const difference = Date.parse(date) - Date.parse(clock.date);
      // If a day has no starting zone, the device date alone cannot
      // rule out an earlier unfinished stop on a sibling's local date.
      if (!zone && difference !== 0 && !done.has(visit.visitId) && !unresolved.has(date)) {
        unresolved.set(date, { state: 'unknown', problem: 'zone' });
      }
      const yesterday = difference === -86400000;
      const tomorrow = difference === 86400000;
      if (difference !== 0 && !yesterday && !tomorrow) continue;
      // Do not skip an unresolved earlier visit on this local date.
      if (unresolved.has(date)) {
        if (difference === 0) return previous?.plan ?? unresolved.get(date);
        continue;
      }
      if (tomorrow && (early || considered.has(date))) continue;
      const scheduled = day.date === clock.date ? day : trip.days.find(d => d.date === clock.date);
      const common = { clock, zone, ...(scheduled && spending(trip, scheduled)) };
      if (done.has(visit.visitId)) {
        if (difference === 0) inactive ??= { ...common, state: 'finished', dayId: day.dayId };
        continue;
      }
      // Only the first unfinished visit tomorrow can supply an overnight
      // departure. A valid unfinished stop today always takes precedence.
      if (tomorrow) considered.add(date);
      const { visitId, name, location, mode } = visit;
      const stop = { visitId, name, location, mode };
      const active = { ...common, state: 'next', stop, dayId: day.dayId, offset: day.offset, time, departure: null };
      const start = zone && /^([01]\d|2[0-3]):[0-5]\d$/.test(time) ? calendarClock(date, zone).at(time) : null;
      if (start === null) {
        if (tomorrow || yesterday) continue;
        return previous?.plan ?? { ...active, problem: !zone ? 'zone' : !time ? 'time' : 'clock' };
      }
      const instant = Date.parse(date + 'T00:00:00Z') + start * 60000;
      if (itineraryOnly) active.problem = 'itinerary';
      else active.minutesUntil = Math.floor(instant / 60000) - Math.floor(now / 60000);
      const lead = visit.lead ?? approach?.(trip, day, index).lead;
      // A saved estimate can predate an out-of-order completion.
      if (Number.isSafeInteger(lead) && lead >= 0 && date === day.date && followsProgress(day, index, trip.visitFacts)) {
        active.departure = localClock(instant - lead * 60000, zone);
        if (!itineraryOnly) active.departure.remaining = active.minutesUntil - lead;
      }
      if (yesterday) {
        // Give the latest late arrival two elapsed hours across midnight.
        // The completion and permitted spending still use today's date.
        if (now >= instant && now - instant <= 7200000 && (!previous || previous.instant < instant)) {
          previous = { instant, plan: { ...active, previousDate: date } };
        }
        continue;
      }
      if (!tomorrow) return previous?.plan ?? active;
      if (active.departure?.date === clock.date) early = { ...active, upcomingDate: date };
    }
  }
  if (previous) return previous.plan;
  if (inactive && unresolved.has(inactive.clock.date)) return unresolved.get(inactive.clock.date);
  return early ?? inactive ?? { state: unknown ? 'unknown' : trip.days.some(day => day.date) ? 'outside' : 'undated' };
}

// Construct the destination URL only on the traveler's explicit command.
// A starting address and private trip context are never sent.
export function directionsForStop(stop) {
  const destination = stop.location?.trim();
  if (!destination) return null;
  const params = new URLSearchParams({ api: '1', destination });
  const mode = { walking: 'walking', cycling: 'bicycling', vehicle: 'driving',
    bus: 'transit', subway: 'transit', transit: 'transit', train: 'transit', ferry: 'transit', 'cable-car': 'transit' };
  if (Object.hasOwn(mode, stop.mode)) params.set('travelmode', mode[stop.mode]);
  return 'https://www.google.com/maps/dir/?' + params;
}
