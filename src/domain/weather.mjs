import { calendarClock } from './routes.mjs';
import { requireFields } from './validation.mjs';
import { upcomingVisits } from './visits.mjs';

export const periods = ['overnight', 'morning', 'afternoon', 'evening'];
export const garments = ['Light top', 'Warm layer', 'Warm coat', 'Windbreaker', 'Rain shell', 'Sun hat'];
export const freshnessHours = 6;
const periodAt = time => periods[Math.floor(Number(time.slice(0, 2)) / 6)];

export function localClock(time, timeZone) {
  const format = new Intl.DateTimeFormat('en', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  const parts = Object.fromEntries(format.formatToParts(time).map(part => [part.type, part.value]));
  return [parts.year.padStart(4, '0'), parts.month, parts.day].join('-') + ' ' + parts.hour + ':' + parts.minute;
}

export function weatherStops(trip, day) {
  return weatherAvailability(trip, day).stops;
}

export function weatherAvailability(trip, day) {
  const active = day?.dayId && Array.isArray(trip?.days) && trip.days.find(item => item.dayId === day.dayId);
  if (!active?.visits?.length) return { stops: [], issues: [] };
  const visits = upcomingVisits(trip, active);
  if (!visits.length) return { stops: [], issues: ['completed'] };
  const coords = new Map((trip.routeData?.stops ?? []).map(stop => [stop.visitId, stop]));
  const stops = [], issues = new Set(), zones = new Map();
  if (!active.date) issues.add('date');
  for (const visit of visits) {
    const point = coords.get(visit.visitId);
    const located = Number.isFinite(point?.latitude) && Number.isFinite(point?.longitude);
    if (!located) issues.add('coordinates');
    if (!visit.timeZone) {
      issues.add('zone');
      continue;
    }
    // Imported trips can use a newer IANA zone than this browser knows.
    if (!zones.has(visit.timeZone)) {
      try { new Intl.DateTimeFormat('en', { timeZone: visit.timeZone }); zones.set(visit.timeZone, true); }
      catch { zones.set(visit.timeZone, false); }
    }
    if (!zones.get(visit.timeZone)) {
      issues.add('unsupportedZone');
      continue;
    }
    if (!active.date || !located) continue;
    stops.push({
      tripId: trip.tripId, dayId: active.dayId, date: active.date, visitId: visit.visitId,
      name: visit.name, city: visit.city, timeZone: visit.timeZone, latitude: point.latitude, longitude: point.longitude,
      time: visit.time || '', period: visit.time ? periodAt(visit.time) : '',
    });
  }
  return { stops, issues: [...issues] };
}

export function validateWeather(entry) {
  requireFields(entry, [
    'checkedAt', 'period', 'feelsLike', 'wind', 'rain', 'packed', 'breaks', 'accessible', 'usePreferences', 'children',
  ]);
  if (!periods.includes(entry.period) || !Number.isSafeInteger(entry.checkedAt) || entry.checkedAt < 0
      || !Number.isFinite(new Date(entry.checkedAt).getTime())
      || !Number.isFinite(entry.feelsLike) || !Number.isFinite(entry.wind) || entry.wind < 0
      || !Number.isFinite(entry.rain) || entry.rain < 0 || entry.rain > 100
      || !Array.isArray(entry.packed) || !entry.packed.every(item => garments.includes(item))
      || ![entry.breaks, entry.accessible, entry.usePreferences, entry.children].every(v => typeof v === 'boolean')) {
    throw new TypeError('Check the weather, period and clothing choices.');
  }
  return entry;
}

export function familyEnabled(preferences) {
  return preferences?.familySuggestions === true && !/^adults?( only)?$/i.test(preferences.ageRanges);
}

// Freshness, local period and measurements belong to the current reading.
// A forecast may reuse only the owner's choices saved for this stop.
export function weatherReport(stop, entry, preferences, now, saved) {
  validateWeather(entry);
  const checkedLocal = localClock(entry.checkedAt, stop.timeZone);
  const local = localClock(now, stop.timeZone);
  const age = now - entry.checkedAt;
  const periodPassed = local.slice(0, 10) === stop.date &&
    periods.indexOf(periodAt(local.slice(-5))) > periods.indexOf(entry.period);
  if (age < 0 || age >= freshnessHours * 3600000 || stop.date < local.slice(0, 10)
      || periodPassed || (stop.period && stop.period !== entry.period)) {
    return { checkedLocal, fresh: false };
  }

  const { feelsLike, wind, rain, period } = entry;
  const { packed, breaks, accessible, children, usePreferences } = saved ? validateWeather(saved) : entry;
  const daytime = period === 'morning' || period === 'afternoon';
  const outfit = [feelsLike < 18 || (!daytime && feelsLike < 22) ? 'Warm layer' : 'Light top'];
  if (feelsLike < 10) outfit.push('Warm coat');
  if (rain >= 40) outfit.push('Rain shell');
  else if (wind >= 20) outfit.push('Windbreaker');
  else if (daytime && feelsLike >= 24) outfit.push('Sun hat');

  const prefs = usePreferences ? preferences : {};
  const reminders = [];
  if (accessible || prefs.accessibility) reminders.push('Check step-free access and seating at each break.');
  if (children && familyEnabled(prefs)) reminders.push('Bring a spare layer for children.');
  for (const [key, label] of [
    ['pace', 'Pace'], ['accessibility', 'Access'], ['restWindows', 'Rest'], ['packing', 'Packing'],
    ['weatherComfort', 'Weather comfort'],
  ]) {
    if (prefs[key]) reminders.push(label + ' · ' + prefs[key]);
  }
  const slow = breaks || prefs.restWindows || wind >= 30 || rain >= 60 || feelsLike < 5 || feelsLike >= 30;
  return {
    fresh: true, checkedLocal, wear: outfit.filter(item => packed.includes(item)),
    consider: outfit.filter(item => !packed.includes(item)), reminders,
    pace: slow ? 'Plan a slower pace with covered breaks.' : 'Keep your preferred pace.',
  };
}

// Ask for exactly one UTC forecast hour. Resolve the stop's local clock
// independently of the device and of the provider's fixed UTC offset.
const hour = 3600000;
export function forecastTarget(stop, now) {
  const { latitude, longitude, date, timeZone } = stop;
  if (!Number.isFinite(latitude) || Math.abs(latitude) > 90 || !Number.isFinite(longitude)
      || Math.abs(longitude) > 180 || !timeZone || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const midnight = Date.parse(date + 'T00:00:00Z');
  const time = stop.time || '12:00';
  if (!Number.isFinite(midnight) || new Date(midnight).toISOString().slice(0, 10) !== date
      || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return null;
  try {
    const clock = calendarClock(date, timeZone);
    const minute = clock.at(time);
    if (minute == null) return null;
    const instant = midnight + minute * 60000;
    const start = Math.floor(instant / hour) * hour;
    // Fractional UTC offsets can put a rounded sample on the wrong date
    // or in the previous period. Only a matching local hour is usable.
    const end = Math.floor(now / (24 * hour)) * 24 * hour + 7 * 24 * hour;
    if (start + hour <= now || instant >= end) return null;
    for (const slot of [start, start + hour].sort((a, b) => Math.abs(a - instant) - Math.abs(b - instant))) {
      if (slot >= end) continue;
      const local = localClock(slot, timeZone);
      if (local.slice(0, 10) !== date || periodAt(local.slice(-5)) !== periodAt(time)
          || clock.at(local.slice(-5)) === null) continue;
      return Object.freeze({
        latitude: latitude.toFixed(2), longitude: longitude.toFixed(2), epoch: slot / 1000,
        utc: new Date(slot).toISOString().slice(0, 16), local,
      });
    }
  } catch { /* The device may not know the stop's IANA zone. */ }
  return null;
}

// Only these validated numeric values reach the local clothing rules.
// No suggestions, labels or other text from a response enter the page.
export function forecastEntry(body, target, checkedAt) {
  const one = (key, unit) => {
    const values = body?.hourly?.[key];
    if (body?.hourly_units?.[key] !== unit || !Array.isArray(values) || values.length !== 1
        || !Number.isFinite(values[0])) throw new TypeError('Invalid weather response.');
    return values[0];
  };
  if (body?.utc_offset_seconds !== 0 || one('time', 'unixtime') !== target.epoch) {
    throw new TypeError('Unexpected forecast hour.');
  }
  return validateWeather({
    period: periodAt(target.local.slice(-5)), checkedAt,
    feelsLike: one('apparent_temperature', '°C'), wind: one('wind_speed_10m', 'km/h'),
    rain: one('precipitation_probability', '%'),
    packed: [], breaks: false, accessible: false, usePreferences: false, children: false,
  });
}
