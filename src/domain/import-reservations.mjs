import { readConfirmation, reviewConfirmation } from './provider-review.mjs';
import { calendarClock } from './routes.mjs';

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
      const body = entry.get('DESCRIPTION') ?? '';
      const { date, time, timeZone, instant } = calendarTime(entry.get('DTSTART'), entry.get('DTSTART_ZONE'));
      if (entry.has('DTEND')) {
        const end = calendarTime(entry.get('DTEND'), entry.get('DTEND_ZONE'));
        check(end.instant > instant, checkDate);
      }
      rows.push(['Activity: ' + (entry.get('SUMMARY') ?? ''),
        'Date: ' + date, 'Time: ' + time,
        'Time zone: ' + timeZone, body.replace(/\\([nN,;\\])/g, (_, c) => /[nN]/.test(c) ? '\n' : c)].join('\n'));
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

function proposed(trip, block) {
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
  const day = trip.days.find(d => d.date === date);
  const matches = day?.visits.filter(v => normalized(v.name) === normalized(label)) ?? [];
  const visitId = matches.length === 1 ? matches[0].visitId : '';
  return { ...values, visitId, label, dayId: day?.dayId ?? '' };
}

export function readBookingFile(trip, name, bytes) {
  check(typeof name === 'string' && /\.(?:txt|ics)$/i.test(name) && bytes instanceof Uint8Array);
  check(bytes.length && bytes.length <= bookingFileLimit, 'Choose a nonempty file of up to 64 KiB.');
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/\r\n?/g, '\n'); }
  catch { throw new TypeError(invalid); }
  if (/\.ics$/i.test(name)) text = text.replace(/\n[ \t]/g, '');
  check(!/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]|[<>]|\b(?:javascript|vbscript|data)\s*:/i.test(text));
  const blocks = /\.ics$/i.test(name) ? events(text) : text.split(/^[ \t]*---[ \t]*$/m);
  check(blocks.length <= 20);
  const seen = new Set();
  return blocks.map(block => {
    const row = proposed(trip, block);
    const key = JSON.stringify([row.date, row.time, row.timeZone, normalized(row.label)]);
    const duplicate = seen.has(key) || (trip.reservations ?? []).some(r => r.visitId === row.visitId ||
      (!row.visitId && r.date === row.date && r.time === row.time && r.timeZone === row.timeZone));
    seen.add(key);
    return { ...row, duplicate };
  });
}

// Build the whole batch before the first write. Only the normalized fields
// consumed by the existing reservation flow enter the new trip snapshot.
export function reviewBookings(trip, rows, selections) {
  check(Array.isArray(selections) && selections.length, 'Select at least one reservation to review.');
  let next = trip;
  const chosen = new Set(), payments = new Set(), summaries = [];
  for (const selection of selections) {
    const { index, visitId, attendeeIds, paymentIds, total, deposit, penalty } = selection;
    const row = rows[index];
    check(Number.isInteger(index) && row && !row.duplicate && !chosen.has(index), duplicate);
    check(!(next.reservations ?? []).some(r => r.visitId === visitId), duplicate);
    chosen.add(index);
    for (const id of paymentIds) {
      check(!payments.has(id), 'Choose payments for one reservation only.');
      payments.add(id);
    }
    const { date, time, timeZone, deadline } = row;
    const reviewed = reviewConfirmation(next, row.dayId, {
      visitId, date, time, timeZone, deadline, attendeeIds, paymentIds, total, deposit, penalty,
    });
    check(reviewed.paidMinor <= reviewed.amountMinor, 'Linked payments exceed the reservation total.');
    next = reviewed.approve(true);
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
