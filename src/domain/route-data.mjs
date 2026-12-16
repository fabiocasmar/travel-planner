import { modes } from './transport.mjs';
import { requireFields } from './validation.mjs';

export const dayDefaults = {
  startTime: '', returnBy: '', timeZone: null, origin: '', returnTo: '', returnMode: '',
  walkingLimit: null, pacePercent: 100, accessible: false,
};
export const stopDefaults = {
  opens: '', closes: '', alwaysOpen: false, bufferMinutes: 0, breakMinutes: 0,
  accessible: null, meal: false, latitude: null, longitude: null,
};
export const legDefaults = { minutes: null, walkingMinutes: null, estimateMinor: null, accessible: null };
export const knownMode = mode => modes.some(item => item.id === mode);
export const legKey = ({ dayId, fromId, toId, mode }) =>
  [dayId, fromId, toId, knownMode(mode) ? mode : 'unknown'].join(':');

function check(ok) {
  if (!ok) throw new TypeError('Check the route times, stops, modes and travel estimates.');
}

function rows(values, fields, key, defaults, optional = []) {
  check(Array.isArray(values));
  const ids = new Set();
  for (const row of values) {
    requireFields(row, [...fields, ...Object.keys(defaults), ...optional.filter(name => Object.hasOwn(row, name))]);
    check(!ids.has(key(row)));
    ids.add(key(row));
  }
}

const clock = value => typeof value === 'string' && (!value || /^([01]\d|2[0-3]):[0-5]\d$/.test(value));
const duration = value => Number.isInteger(value) && value >= 0 && value <= 1440;
const access = value => value === null || typeof value === 'boolean';

export function validateRouteData({ routeData, currency }, dayIds, visits) {
  requireFields(routeData, ['days', 'stops', 'legs']);
  const { days, stops, legs } = routeData;
  rows(days, ['dayId'], item => item.dayId, dayDefaults);
  rows(stops, ['visitId'], item => item.visitId, stopDefaults, ['minimumMinutes']);
  rows(legs, ['dayId', 'fromId', 'toId', 'mode'], legKey, legDefaults);
  for (const day of days) {
    check(dayIds.has(day.dayId) && clock(day.startTime) && clock(day.returnBy));
    check([day.origin, day.returnTo, day.timeZone ?? ''].every(v => typeof v === 'string' && v.length <= 300));
    if (day.timeZone) check(!day.timeZone.startsWith('+') && !day.timeZone.startsWith('-'));
    if (day.timeZone) new Intl.DateTimeFormat('en', { timeZone: day.timeZone });
    check(day.returnMode === '' || knownMode(day.returnMode));
    check(day.walkingLimit === null || duration(day.walkingLimit));
    check(Number.isInteger(day.pacePercent) && day.pacePercent >= 1 && day.pacePercent <= 1000);
    check(typeof day.accessible === 'boolean');
  }
  for (const stop of stops) {
    check(visits.has(stop.visitId) && clock(stop.opens) && clock(stop.closes));
    check(!stop.opens || !stop.closes || stop.opens < stop.closes);
    check(typeof stop.meal === 'boolean' && typeof stop.alwaysOpen === 'boolean' && access(stop.accessible));
    check(duration(stop.bufferMinutes) && duration(stop.breakMinutes));
    if (stop.minimumMinutes != null) check(duration(stop.minimumMinutes) && stop.minimumMinutes > 0);
    check((stop.latitude === null && stop.longitude === null) ||
      (Number.isFinite(stop.latitude) && Math.abs(stop.latitude) <= 90 &&
       Number.isFinite(stop.longitude) && Math.abs(stop.longitude) <= 180));
  }
  for (const leg of legs) {
    check(dayIds.has(leg.dayId) && leg.fromId !== leg.toId && knownMode(leg.mode));
    check([leg.fromId, leg.toId].every(id => id === null || visits.has(id)));
    check(access(leg.accessible) && (leg.minutes === null || duration(leg.minutes)));
    check(leg.walkingMinutes === null || (duration(leg.walkingMinutes) && leg.walkingMinutes <= leg.minutes));
    check(leg.estimateMinor === null || (currency && Number.isSafeInteger(leg.estimateMinor) && leg.estimateMinor >= 0));
  }
}

export function mergeData(data = { days: [], stops: [], legs: [] }, patch) {
  if (Object.keys(patch).some(key => !['days', 'stops', 'legs'].includes(key))) throw new TypeError('Unknown route field.');
  function merge(name, defaults, key) {
    const rows = new Map(data[name].map(row => [key(row), row]));
    for (const update of patch[name] ?? []) {
      const item = { ...defaults, ...rows.get(key(update)), ...update };
      rows.set(key(item), item);
    }
    return [...rows.values()];
  }
  const changed = new Map();
  for (const update of patch.days ?? []) {
    const old = data.days.find(d => d.dayId === update.dayId);
    if (old) changed.set(update.dayId, {
      start: 'origin' in update && update.origin !== old.origin,
      end: 'returnTo' in update && update.returnTo !== old.returnTo,
    });
  }
  const legs = merge('legs', legDefaults, legKey).filter(leg => {
    const endpoints = changed.get(leg.dayId);
    if ((endpoints?.start && !leg.fromId) || (endpoints?.end && !leg.toId)) {
      return patch.legs?.some(item => legKey(item) === legKey(leg));
    }
    return true;
  });
  return {
    days: merge('days', dayDefaults, item => item.dayId),
    stops: merge('stops', stopDefaults, item => item.visitId),
    legs,
  };
}

// A venue change invalidates saved estimates to and from that location.
// Merely reordering the route must preserve the directed time matrix.
export function invalidateVenue(trip, previous, next) {
  const data = trip.routeData;
  if (!data || (previous.location === next.location && previous.city === next.city &&
      (previous.location || previous.name === next.name))) return;
  const { visitId } = previous;
  data.legs = data.legs.filter(leg => leg.fromId !== visitId && leg.toId !== visitId);
  data.stops = data.stops.map(stop => stop.visitId !== visitId ? stop : {
    ...stopDefaults, visitId, meal: stop.meal, breakMinutes: stop.breakMinutes, bufferMinutes: stop.bufferMinutes,
  });
}
