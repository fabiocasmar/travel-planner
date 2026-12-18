import { activeReservation, reservationConflict } from './reserved-stops.mjs';
import { dayRules, routeClock } from './routes.mjs';
import { validateTrip } from './trips.mjs';
import { upcomingVisits } from './visits.mjs';

const encoder = new TextEncoder();
const minuteMs = 60000;
let lastSequence = 0;

function exportSequence(now) {
  // Restoring a backup can lower the route revision without changing any
  // event UIDs. Order exports by time and break ties within this page.
  const seconds = Math.floor((now.getTime() - Date.UTC(2020, 0, 1)) / 1000);
  lastSequence = Math.min(2147483647, Math.max(lastSequence + 1, seconds));
  return lastSequence;
}

function utc(ms) {
  const date = new Date(ms);
  if (date.getUTCFullYear() < 1 || date.getUTCFullYear() > 9999) return null;
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

// Resolve local clocks in the same zone database as route validation. UTC
// instants keep a timed stop fixed when viewed from another time zone.
function schedule(trip, day, visit, clocks) {
  const midnight = Date.parse(day.date + 'T00:00:00Z');
  if (!visit.time) {
    const tomorrow = utc(midnight + 1440 * minuteMs);
    if (!tomorrow) return { problem: 'range' };
    return { start: day.date.replaceAll('-', ''), end: tomorrow.slice(0, 8) };
  }
  const zone = visit.timeZone || dayRules(trip, day).timeZone;
  if (!zone) return { problem: 'zone' };
  if (!clocks.has(zone)) clocks.set(zone, routeClock(trip, day, zone));
  const offset = clocks.get(zone).at(visit.time);
  if (offset === null) return { zone, problem: 'clock' };
  const instant = midnight + offset * minuteMs;
  const start = utc(instant);
  const end = visit.durationMinutes ? utc(instant + visit.durationMinutes * minuteMs) : null;
  if (!start || (visit.durationMinutes && !end)) return { zone, problem: 'range' };
  return { zone, start, end };
}

// Only the itinerary supplies event content. Expose a conflict warning
// without copying provider data into the selection or calendar.
export function calendarChoices(trip) {
  validateTrip(trip);
  if (!trip.startDate) return [];
  const choices = [];
  for (const day of trip.days) {
    if (!day.visits.length) continue;
    const clocks = new Map();
    for (const visit of upcomingVisits(trip, day)) {
      const record = activeReservation(trip, visit.visitId);
      choices.push({
        visitId: visit.visitId, name: visit.name, location: [visit.location, visit.city].filter(Boolean).join(', '),
        date: day.date, time: visit.time, durationMinutes: visit.durationMinutes,
        conflict: Boolean(record && reservationConflict(trip, record)),
        ...schedule(trip, day, visit, clocks),
      });
    }
  }
  return choices;
}

function escapeText(value) {
  return value.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, '')
    .replace(/[\\;,]/g, '\\$&').replace(/\r\n|[\r\n\u2028\u2029]/g, '\\n');
}

// Fold on Unicode code point boundaries. The continuation space counts
// toward the 75 UTF-8 octets allowed per physical line.
function fold(line) {
  if (encoder.encode(line).length <= 75) return line;
  let result = '', size = 0;
  for (const character of line) {
    const bytes = encoder.encode(character).length;
    if (size + bytes > 75) {
      result += '\r\n ';
      size = 1;
    }
    result += character;
    size += bytes;
  }
  return result;
}

async function uid(tripId, visitId) {
  const key = encoder.encode(JSON.stringify(['travel-planner', tripId, visitId]));
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', key));
  return Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function exportCalendar(trip, selected, now = new Date()) {
  if (!Array.isArray(selected) || !selected.length) throw new TypeError('Choose at least one activity.');
  const ids = new Set(selected);
  const events = calendarChoices(trip).filter(event => ids.has(event.visitId));
  if (events.length !== selected.length || events.some(event => event.problem)) {
    throw new TypeError('Check the selected activities and their local times.');
  }
  const stamp = utc(now);
  if (!stamp) throw new TypeError('Check your device date.');
  const sequence = exportSequence(now);
  const uids = await Promise.all(events.map(event => uid(trip.tripId, event.visitId)));
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Travel Planner//Itinerary//EN'];
  for (const [i, event] of events.entries()) {
    lines.push('BEGIN:VEVENT', 'UID:' + uids[i], 'DTSTAMP:' + stamp, 'SEQUENCE:' + sequence,
      'SUMMARY:' + escapeText(event.name));
    if (event.location) lines.push('LOCATION:' + escapeText(event.location));
    if (event.time) {
      lines.push('DTSTART:' + event.start, 'DESCRIPTION:' + escapeText([event.date, event.time, event.zone].join(' ')));
      if (event.end) lines.push('DTEND:' + event.end);
    } else {
      lines.push('DTSTART;VALUE=DATE:' + event.start, 'DTEND;VALUE=DATE:' + event.end);
    }
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR', '');
  return lines.map(fold).join('\r\n');
}
