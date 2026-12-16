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
  const active = trip.days.find(item => item.dayId === day?.dayId);
  if (!active?.date || !trip.routeData) return [];
  const coords = new Map(trip.routeData.stops.map(stop => [stop.visitId, stop]));
  const stops = [];
  for (const visit of upcomingVisits(trip, active)) {
    const point = coords.get(visit.visitId);
    if (!visit.timeZone || !Number.isFinite(point?.latitude) || !Number.isFinite(point?.longitude)) continue;
    stops.push({
      tripId: trip.tripId, dayId: active.dayId, date: active.date, visitId: visit.visitId,
      name: visit.name, city: visit.city, timeZone: visit.timeZone, latitude: point.latitude, longitude: point.longitude,
      period: visit.time ? periodAt(visit.time) : '',
    });
  }
  return stops;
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

// Weather is manual. Never treat an old, future-dated or mismatched entry as current.
export function weatherReport(stop, entry, preferences, now) {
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

  const { feelsLike, wind, rain, packed, period } = entry;
  const daytime = period === 'morning' || period === 'afternoon';
  const outfit = [feelsLike < 18 || (!daytime && feelsLike < 22) ? 'Warm layer' : 'Light top'];
  if (feelsLike < 10) outfit.push('Warm coat');
  if (rain >= 40) outfit.push('Rain shell');
  else if (wind >= 20) outfit.push('Windbreaker');
  else if (daytime && feelsLike >= 24) outfit.push('Sun hat');

  const prefs = entry.usePreferences ? preferences : {};
  const reminders = [];
  if (entry.accessible || prefs.accessibility) reminders.push('Check step-free access and seating at each break.');
  if (entry.children && familyEnabled(prefs)) reminders.push('Bring a spare layer for children.');
  for (const [key, label] of [
    ['pace', 'Pace'], ['accessibility', 'Access'], ['restWindows', 'Rest'], ['packing', 'Packing'],
    ['weatherComfort', 'Weather comfort'],
  ]) {
    if (prefs[key]) reminders.push(label + ' · ' + prefs[key]);
  }
  const slow = entry.breaks || prefs.restWindows || wind >= 30 || rain >= 60 || feelsLike < 5 || feelsLike >= 30;
  return {
    fresh: true, checkedLocal, wear: outfit.filter(item => packed.includes(item)),
    consider: outfit.filter(item => !packed.includes(item)), reminders,
    pace: slow ? 'Plan a slower pace with covered breaks.' : 'Keep your preferred pace.',
  };
}
