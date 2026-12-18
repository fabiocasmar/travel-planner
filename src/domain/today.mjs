// Shared by the planner, guest projection and saved reader. Keep this module
// independent of storage and private route configuration.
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
  const walking = leg.mode === 'walking' ? leg.minutes : leg.walkingMinutes ?? 0;
  const walkingMinutes = Math.ceil(walking * pacePercent / 100);
  return { ...leg, walkingMinutes, minutes: leg.minutes + walkingMinutes - walking };
}

// Share only the clock zone and duration of the approach. Never expose
// a private origin, coordinates or a price from the route matrix.
export function approach(trip, day, index) {
  const visit = day.visits[index];
  const { timeZone, pacePercent } = trip.routeData?.days.find(row => row.dayId === day.dayId) ?? {};
  const fromId = day.visits[index - 1]?.visitId ?? null;
  const matches = trip.routeData?.legs.filter(row => row.dayId === day.dayId && row.fromId === fromId
    && row.toId === visit.visitId && (!visit.mode || row.mode === visit.mode));
  const leg = matches?.length === 1 ? pacedLeg(matches[0], pacePercent) : null;
  const buffer = trip.routeData?.stops.find(row => row.visitId === visit.visitId)?.bufferMinutes ?? 0;
  return {
    ...(!visit.timeZone && timeZone && { zone: timeZone }),
    ...(Number.isInteger(leg?.minutes) && { lead: leg.minutes + buffer }),
  };
}

function spending(trip, day) {
  if (trip.offlineDay || !trip.currency || !Array.isArray(trip.expenses)) return {};
  const paidMinor = trip.expenses.reduce((sum, e) => sum + (e.dayId === day.dayId ? e.amountMinor : 0), 0);
  return Number.isSafeInteger(paidMinor) ? { paidMinor, currency: trip.currency } : {};
}

// Take the first unfinished stop in itinerary order, even if already late.
// Whether a date is today depends on the stop's own local calendar.
export function todayPlan(trip, now = Date.now()) {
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
  const considered = new Set(), unresolved = new Set();
  const itineraryOnly = trip.itineraryOnly || trip.offlineDay;
  if (trip.planning?.stage === 'Completed') return { state: 'completed' };
  for (const day of trip.days) {
    if (!day.date) continue;
    const fallback = trip.routeData?.days.find(rule => rule.dayId === day.dayId)?.timeZone || day.timeZone;
    if (!day.visits.length) {
      const clock = nowHere(fallback);
      if (!clock) unknown = true;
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
        if (!done.has(visit.visitId)) {
          unknown = true;
          unresolved.add(date);
        }
        continue;
      }
      const difference = Date.parse(date) - Date.parse(clock.date);
      const yesterday = difference === -86400000;
      const tomorrow = difference === 86400000;
      if (difference !== 0 && !yesterday && !tomorrow) continue;
      // Do not skip an unresolved earlier visit on this local date.
      if (unresolved.has(date)) {
        if (difference === 0) return { state: 'unknown' };
        continue;
      }
      if (tomorrow && (early || considered.has(date))) continue;
      const scheduled = day.date === clock.date ? day : trip.days.find(d => d.date === clock.date);
      const common = { clock, zone, ...(scheduled && spending(trip, scheduled)) };
      if (done.has(visit.visitId)) {
        if (difference === 0) inactive ??= { ...common, state: 'finished' };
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
      const lead = visit.lead ?? approach(trip, day, index).lead;
      if (Number.isSafeInteger(lead) && lead >= 0 && date === day.date) {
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
  if (inactive && unresolved.has(inactive.clock.date)) return { state: 'unknown' };
  return previous?.plan ?? early ?? inactive ?? { state: unknown ? 'unknown' : trip.days.some(day => day.date) ? 'outside' : 'undated' };
}

// Construct the destination URL only on the traveler's explicit command.
// A starting address and private trip context are never sent.
export function directionsForStop(stop) {
  const destination = stop.location?.trim();
  if (!destination) return null;
  const params = new URLSearchParams({ api: '1', destination });
  const mode = { walking: 'walking', cycling: 'bicycling', vehicle: 'driving',
    bus: 'transit', subway: 'transit', transit: 'transit' };
  if (Object.hasOwn(mode, stop.mode)) params.set('travelmode', mode[stop.mode]);
  return 'https://www.google.com/maps/dir/?' + params;
}
