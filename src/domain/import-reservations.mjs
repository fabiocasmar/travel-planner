import { readConfirmation, reviewConfirmation } from './provider-review.mjs';
import { calendarClock, dayRules } from './routes.mjs';
import { localClock } from './weather.mjs';

export const bookingFileLimit = 65536;
const invalid = 'Use a plain UTF-8 text or iCalendar file with up to 20 confirmed visits and no active content.';
const checkDate = 'Check the date, local time, time zone and cancellation deadline. Ambiguous times cannot be imported.';
const checkPrice = 'Check the charges and currency in this file.';
const duplicate = 'This visit already has a reservation or appears twice.';
const check = (valid, message = invalid) => { if (!valid) throw new TypeError(message); };
const normalized = value => value.normalize('NFKC').trim().toLowerCase();

function calendarTime(raw, zone) {
  const match = /^(\d{4})(\d\d)(\d\d)T([01]\d|2[0-3])([0-5]\d)00(Z?)$/.exec(raw);
  check(match && Boolean(zone) !== Boolean(match[6]), checkDate);
  const [, year, month, day, hour, minute] = match;
  const date = year + '-' + month + '-' + day;
  const midnight = Date.parse(date + 'T00:00:00Z');
  check(Number.isFinite(midnight) && new Date(midnight).toISOString().slice(0, 10) === date, checkDate);
  const time = hour + ':' + minute;
  const timeZone = zone ?? 'UTC';
  check(timeZone.length <= 100 && (timeZone === 'UTC' || timeZone.includes('/')), checkDate);
  let offset;
  try { offset = calendarClock(date, timeZone).at(time); }
  catch { throw new TypeError(checkDate); }
  check(offset !== null, checkDate);
  return { date, time, timeZone, instant: midnight + offset * 60000 };
}

// Calendar folds may split a UTF-8 sequence. Remove only the line break
// and its first continuation byte, leaving the caller's buffer untouched.
function unfold(bytes) {
  const result = new Uint8Array(bytes.length);
  let length = 0;
  for (let i = 0; i < bytes.length; i++) {
    const lf = bytes[i] === 13 ? i + 1 : i;
    if (bytes[lf] === 10 && (bytes[lf + 1] === 32 || bytes[lf + 1] === 9)) {
      i = lf + 1;
    } else result[length++] = bytes[i];
  }
  return result.subarray(0, length);
}

const calendarText = value => value.replace(/\\([nN,;\\])/g, (_, c) => /[nN]/.test(c) ? '\n' : c);

// A deliberately small iCalendar subset. Never resolve URLs or nested
// components, run alarms, follow attachments or evaluate recurrence rules.
function events(text) {
  const lines = text.trim().split('\n');
  check(lines.shift() === 'BEGIN:VCALENDAR' && lines.pop() === 'END:VCALENDAR');
  const rows = [], header = new Map(), ids = new Set();
  let entry;
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') {
      check(!entry && rows.length < 20);
      entry = new Map();
    } else if (line === 'END:VEVENT') {
      check(entry && entry.has('DTSTART'));
      const id = entry.get('UID');
      if (id) {
        check(!ids.has(id));
        ids.add(id);
      }
      const label = calendarText(entry.get('SUMMARY') ?? '');
      check(!/[\r\n]/.test(label));
      let body = calendarText(entry.get('DESCRIPTION') ?? '');
      const { date, time, timeZone, instant } = calendarTime(entry.get('DTSTART'), entry.get('DTSTART_ZONE'));
      if (entry.has('DTEND')) {
        const end = calendarTime(entry.get('DTEND'), entry.get('DTEND_ZONE'));
        check(end.instant > instant, checkDate);
      }
      if (timeZone === 'UTC') {
        body = body.replace(/^([ \t]*(?:cancel by|cancellation deadline)[ \t]*:[ \t]*\d{4}-\d\d-\d\d[T ]\d\d:\d\d)Z[ \t]*$/gim, '$1');
      }
      const block = ['Activity: ' + label, 'Date: ' + date, 'Time: ' + time, 'Time zone: ' + timeZone, body].join('\n');
      rows.push({ block, utc: timeZone === 'UTC' ? instant : undefined });
      entry = undefined;
    } else {
      const parts = /^([A-Z-]+)(?:;TZID=([A-Za-z0-9_+/-]+))?:(.*)$/i.exec(line);
      check(parts);
      const [, property, zone, raw] = parts;
      const key = property.toUpperCase();
      const target = entry ?? header;
      check(!target.has(key) && (!zone || key === 'DTSTART' || key === 'DTEND'));
      if (entry) {
        check(['DTSTART', 'DTEND', 'UID', 'SUMMARY', 'DESCRIPTION', 'STATUS', 'LOCATION', 'DTSTAMP',
          'SEQUENCE', 'CREATED', 'LAST-MODIFIED', 'TRANSP', 'CLASS'].includes(key));
        if (key === 'STATUS') check(raw.toUpperCase() === 'CONFIRMED');
        if (key === 'UID') check(raw.trim());
        if (key === 'SEQUENCE') check(/^\d{1,10}$/.test(raw) && Number(raw) <= 2147483647);
        if (key === 'TRANSP') check(['OPAQUE', 'TRANSPARENT'].includes(raw.toUpperCase()));
        if (key === 'CLASS') check(['PUBLIC', 'PRIVATE', 'CONFIDENTIAL'].includes(raw.toUpperCase()));
        if (['DTSTAMP', 'CREATED', 'LAST-MODIFIED'].includes(key)) {
          check(/^\d{8}T\d{4}[0-5]\dZ$/.test(raw));
          calendarTime(raw.slice(0, -3) + '00Z');
        }
        if (zone) target.set(key + '_ZONE', zone);
      } else {
        check(!rows.length && ['VERSION', 'PRODID', 'CALSCALE', 'METHOD'].includes(key));
        if (key === 'METHOD') check(['PUBLISH', 'REQUEST'].includes(raw.toUpperCase()));
        if (key === 'CALSCALE') check(raw.toUpperCase() === 'GREGORIAN');
      }
      target.set(key, raw);
    }
  }
  check(!entry && rows.length && header.get('VERSION') === '2.0');
  return rows;
}

function instantOf({ date, time, timeZone }) {
  const minutes = calendarClock(date, timeZone).at(time);
  return minutes === null ? null : Date.parse(date + 'T00:00:00Z') + minutes * 60000;
}

// An itinerary can cross time zones and even the date line. Resolve the
// event against each visit's own local date before considering its name.
function utcProposal(trip, values, label, instant) {
  const byZone = new Map();
  const candidates = [], matches = [];
  const deadline = values.deadline ? Date.parse(values.deadline + 'Z') : null;
  const key = normalized(label);
  for (const day of trip.days) {
    if (!day.date || !day.visits.length) continue;
    const fallback = dayRules(trip, day).timeZone || 'UTC';
    for (const visit of day.visits) {
      const timeZone = visit.timeZone || fallback;
      if (!byZone.has(timeZone)) {
        const [date, time] = localClock(instant, timeZone).split(' ');
        byZone.set(timeZone, { date, time, timeZone,
          deadline: deadline === null ? '' : localClock(deadline, timeZone).replace(' ', 'T') });
      }
      const point = byZone.get(timeZone);
      if (point.date !== day.date) continue;
      const candidate = { ...point, dayId: day.dayId, visitId: visit.visitId };
      candidates.push(candidate);
      if (normalized(visit.name) === key) matches.push(candidate);
    }
  }
  const choices = matches.length ? matches : candidates;
  const zones = new Set(choices.map(choice => choice.timeZone));
  for (const timeZone of zones) {
    // A repeated wall clock cannot be stored losslessly as date + time.
    const point = byZone.get(timeZone);
    check(instantOf(point) === instant, checkDate);
    if (point.deadline) {
      const [date, time] = point.deadline.split('T');
      check(instantOf({ date, time, timeZone }) === deadline, checkDate);
    }
  }
  // With several possible zones, keep the source UTC clock on screen
  // until the traveler chooses which dated activity to review.
  const timing = zones.size === 1 ? choices[0] : { dayId: '' };
  return { ...values, ...timing, label, choices, visitId: matches.length === 1 ? matches[0].visitId : '' };
}

function proposed(trip, block, utc) {
  check(block.trim(), 'Remove empty entries and place --- only between reservations.');
  check(block.length <= 16384, 'Keep each reservation in the file to 16,384 characters or fewer.');
  const values = readConfirmation(trip, block);
  const { date, time, timeZone, deadline } = values;
  check(date && time && timeZone && calendarClock(date, timeZone).at(time) !== null, checkDate);
  if (/^\s*(?:cancel by|cancellation deadline)\s*:/im.test(block)) {
    check(deadline && deadline <= date + 'T' + time
      && calendarClock(deadline.slice(0, 10), timeZone).at(deadline.slice(11)) !== null, checkDate);
  }
  // Missing prices must be entered explicitly in review. Never silently
  // substitute a default for malformed, repeated or foreign-currency prices.
  const currencies = [...block.matchAll(/^[ \t]*currency\s*:[ \t]*(.*)$/gim)];
  check(currencies.length <= 1 && currencies.every(m => m[1].trim().toUpperCase() === trip.currency), checkPrice);
  if (/^\s*total(?: cost)?\s*:/im.test(block)) check(values.total, checkPrice);
  if (/^\s*deposit\s*:/im.test(block)) check(values.deposit, checkPrice);
  if (/^\s*(?:(?:potential|cancellation) )?penalty\s*:/im.test(block)) check(values.penalty, checkPrice);
  const titles = [...block.matchAll(/^[ \t]*(?:activity|title)\s*:[ \t]*(.*)$/gim)];
  check(titles.length <= 1);
  const label = titles[0]?.[1].trim() ?? '';
  check(label.length <= 200);
  if (utc !== undefined) return utcProposal(trip, values, label, utc);
  const day = trip.days.find(d => d.date === date);
  const matches = day?.visits.filter(v => normalized(v.name) === normalized(label)) ?? [];
  const visitId = matches.length === 1 ? matches[0].visitId : '';
  return { ...values, visitId, label, dayId: day?.dayId ?? '' };
}

const bookingKey = (instant, name) => JSON.stringify([instant, normalized(name)]);

// A retry can describe the same instant on a different calendar day.
// Check both the supplied label and the activity the traveler selects.
function reservationIndex(trip) {
  const visits = trip.days.flatMap(day => day.visits).concat(trip.pendingVisits ?? []);
  const names = new Map(visits.map(visit => [visit.visitId, visit.name]));
  const reserved = new Set(), instants = new Set(), bookings = new Set();
  function add(visitId, instant) {
    reserved.add(visitId);
    instants.add(instant);
    bookings.add(bookingKey(instant, names.get(visitId)));
  }
  for (const record of trip.reservations ?? []) add(record.visitId, instantOf(record));
  function has(visitId, instant, label) {
    if (!visitId) return instants.has(instant);
    return reserved.has(visitId) || bookings.has(bookingKey(instant, label))
      || (names.has(visitId) && bookings.has(bookingKey(instant, names.get(visitId))));
  }
  return { add, has };
}

function textEntries(text) {
  // Exclude the separators' line breaks from each entry's size limit.
  return text.split(/^[ \t]*---[ \t]*$/m).map((block, i, parts) => ({
    block: block.slice(i ? 1 : 0, i === parts.length - 1 ? undefined : -1),
  }));
}

export function readBookingFile(trip, name, bytes) {
  check(typeof name === 'string' && /\.(?:txt|ics)$/i.test(name) && bytes instanceof Uint8Array);
  check(bytes.length && bytes.length <= bookingFileLimit, 'Choose a nonempty file of up to 64 KiB.');
  const calendar = /\.ics$/i.test(name);
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(calendar ? unfold(bytes) : bytes).replace(/\r\n?/g, '\n'); }
  catch { throw new TypeError(invalid); }
  check(!/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]|[<>]|\b(?:javascript|vbscript|data)\s*:/i.test(text));
  const blocks = calendar ? events(text) : textEntries(text);
  check(blocks.length <= 20);
  const seen = new Set(), reserved = reservationIndex(trip);
  return blocks.map(({ block, utc }) => {
    const row = proposed(trip, block, utc);
    const instant = utc ?? instantOf(row);
    const key = bookingKey(instant, row.label);
    const duplicate = seen.has(key) || reserved.has(row.visitId, instant, row.label);
    seen.add(key);
    return { ...row, duplicate };
  });
}

// Build the whole batch before the first write. Only the normalized fields
// consumed by the existing reservation flow enter the new trip snapshot.
export function reviewBookings(trip, rows, selections) {
  check(Array.isArray(selections) && selections.length, 'Select at least one reservation to review.');
  let next = trip;
  const reserved = reservationIndex(trip);
  const chosen = new Set(), payments = new Set(), summaries = [];
  for (const selection of selections) {
    const { index, visitId, attendeeIds, paymentIds, total, deposit, penalty } = selection;
    const row = rows[index];
    check(Number.isInteger(index) && row && !row.duplicate && !chosen.has(index), duplicate);
    chosen.add(index);
    for (const id of paymentIds) {
      check(!payments.has(id), 'Choose payments for one reservation only.');
      payments.add(id);
    }
    const chosenTime = row.choices ? row.choices.find(c => c.visitId === visitId) : row;
    check(chosenTime, 'Choose the matching dated activity before saving this confirmation.');
    const instant = instantOf(chosenTime);
    check(!reserved.has(visitId, instant, row.label), duplicate);
    const { dayId, date, time, timeZone, deadline } = chosenTime;
    const reviewed = reviewConfirmation(next, dayId, {
      visitId, date, time, timeZone, deadline, attendeeIds, paymentIds, total, deposit, penalty,
    });
    check(reviewed.paidMinor <= reviewed.amountMinor, 'Linked payments exceed the reservation total.');
    next = reviewed.approve(true);
    reserved.add(visitId, instant);
    summaries.push(reviewed);
  }
  return {
    summaries,
    approve(verified) {
      check(verified === true, 'Verify the reservation and possible charges with the provider.');
      return structuredClone(next);
    },
  };
}
