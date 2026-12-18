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

const unsupported = 'Use single timed events. Remove recurring events, alarms, links, attachments and unsupported calendar properties or parameters.';
const zoneError = 'Check the calendar time zone definition. Use a recognized zone such as Europe/Madrid or UTC.';
const durationError = 'Use either an end time or a positive duration for each event.';

function namedZone(raw) {
  const timeZone = /^UTC$/i.test(raw) ? 'UTC' : raw;
  check(timeZone === 'UTC' || (timeZone.length <= 100 && /^[\w+.-]+(?:\/[\w+.-]+)+$/.test(timeZone)), zoneError);
  try { new Intl.DateTimeFormat('en', { timeZone }); }
  catch { throw new TypeError(zoneError); }
  return timeZone;
}

// Validate the written date without interpreting an observance's local
// transition hour, which may itself fall inside a daylight saving gap.
function timestamp(raw, message) {
  const match = /^(\d{4})(\d\d)(\d\d)T([01]\d|2[0-3])([0-5]\d)([0-5]\d)(Z?)$/i.exec(raw);
  check(match, message);
  const [, year, month, day, hour, minute, seconds, utc] = match;
  const date = year + '-' + month + '-' + day;
  const midnight = Date.parse(date + 'T00:00:00Z');
  check(Number.isFinite(midnight) && new Date(midnight).toISOString().slice(0, 10) === date, message);
  return { date, midnight, time: hour + ':' + minute, seconds, utc: Boolean(utc) };
}

function calendarTime(raw, zone) {
  const { date, time, midnight, seconds, utc } = timestamp(raw, checkDate);
  check(seconds === '00' && Boolean(zone) !== utc, checkDate);
  const timeZone = zone ? namedZone(zone) : 'UTC';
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

const textual = ['SUMMARY', 'DESCRIPTION', 'LOCATION', 'TZNAME', 'COMMENT', 'X-WR-CALNAME'];
const timestamps = ['DTSTART', 'DTEND', 'DTSTAMP', 'CREATED', 'LAST-MODIFIED', 'RDATE'];

// The accepted parameter values never contain separators. A quoted URI,
// attachment, encoding or unrecognized parameter fails closed.
function property(line) {
  const colon = line.indexOf(':');
  check(colon > 0);
  const [name, ...parameters] = line.slice(0, colon).split(';');
  check(/^[A-Z0-9-]+$/i.test(name), unsupported);
  const key = name.toUpperCase(), seen = new Set();
  const raw = line.slice(colon + 1);
  if (['X-WR-CALNAME', 'X-WR-TIMEZONE', 'X-LIC-LOCATION', 'TZNAME', 'COMMENT'].includes(key)) {
    check(raw.trim() && !/\b(?:https?|ftp|mailto|file|webcal|cid):/i.test(raw), unsupported);
  }
  let zone;
  for (const parameter of parameters) {
    const match = /^([A-Z-]+)=(?:"([\w+./-]+)"|([\w+./-]+))$/i.exec(parameter);
    check(match, unsupported);
    const field = match[1].toUpperCase(), value = match[2] ?? match[3];
    check(!seen.has(field), unsupported);
    seen.add(field);
    if (field === 'TZID' && ['DTSTART', 'DTEND'].includes(key)) zone = value;
    else if (field === 'VALUE') {
      const type = timestamps.includes(key) ? 'DATE-TIME' : textual.includes(key) ? 'TEXT' : key === 'DURATION' ? 'DURATION' : null;
      check(value.toUpperCase() === type, unsupported);
    } else if (field === 'LANGUAGE' && textual.includes(key)) {
      check(value.length <= 63 && /^[a-z]{1,8}(?:-[a-z0-9]{1,8})*$/i.test(value), unsupported);
    } else check(false, unsupported);
  }
  return { key, raw, zone };
}

// Check fields in an observance rule without expanding dates, applying
// offsets or accepting recurrence rules on the reservation itself.
function observanceRule(raw) {
  const limits = new Map([['BYSECOND', 60], ['BYMINUTE', 59], ['BYHOUR', 23], ['BYMONTH', 12],
    ['BYMONTHDAY', 31], ['BYYEARDAY', 366], ['BYWEEKNO', 53], ['BYSETPOS', 366]]);
  const seen = new Set();
  for (const piece of raw.toUpperCase().split(';')) {
    const rule = /^([A-Z]+)=([A-Z0-9+,-]+)$/.exec(piece);
    check(rule && !seen.has(rule[1]), zoneError);
    const [, field, value] = rule;
    seen.add(field);
    if (field === 'FREQ') check(/^(SECONDLY|MINUTELY|HOURLY|DAILY|WEEKLY|MONTHLY|YEARLY)$/.test(value), zoneError);
    else if (field === 'UNTIL') check(timestamp(value, zoneError).utc, zoneError);
    else if (field === 'COUNT' || field === 'INTERVAL') check(/^\d{1,10}$/.test(value) && Number(value) > 0, zoneError);
    else if (field === 'WKST') check(/^(MO|TU|WE|TH|FR|SA|SU)$/.test(value), zoneError);
    else for (const item of value.split(',')) {
      if (field === 'BYDAY') {
        const day = /^([+-]?\d{1,2})?(MO|TU|WE|TH|FR|SA|SU)$/.exec(item);
        check(day && (!day[1] || (Number(day[1]) !== 0 && Math.abs(Number(day[1])) <= 53)), zoneError);
      } else {
        check(limits.has(field), zoneError);
        const signed = ['BYMONTHDAY', 'BYYEARDAY', 'BYWEEKNO', 'BYSETPOS'].includes(field);
        const minimum = signed || field === 'BYMONTH' ? 1 : 0;
        const magnitude = Math.abs(Number(item));
        check((signed ? /^[+-]?\d{1,3}$/ : /^\d{1,2}$/).test(item)
          && magnitude >= minimum && magnitude <= limits.get(field), zoneError);
      }
    }
  }
  check(seen.has('FREQ') && !(seen.has('UNTIL') && seen.has('COUNT')), zoneError);
}

// Check the structure of a VTIMEZONE without installing calendar rules
// or fetching a definition. Only the device's time zone database is used.
function zoneDefinition(lines) {
  let id, component, modified = false, count = 0;
  const seen = new Set();
  for (const line of lines) {
    const { key, raw, zone } = property(line);
    const name = raw.toUpperCase();
    check(!zone, zoneError);
    if (key === 'BEGIN') {
      check(['STANDARD', 'DAYLIGHT'].includes(name), unsupported);
      check(!component, zoneError);
      component = name;
      seen.clear();
    } else if (key === 'END') {
      if (name === 'VTIMEZONE') {
        check(id && count && !component, zoneError);
        return id;
      }
      check(component === name && ['DTSTART', 'TZOFFSETFROM', 'TZOFFSETTO'].every(field => seen.has(field)), zoneError);
      count++;
      component = undefined;
    } else if (!component) {
      if (key === 'TZID') {
        check(!id, zoneError);
        id = namedZone(raw);
      } else if (key === 'LAST-MODIFIED') {
        check(!modified && timestamp(raw, zoneError).utc, zoneError);
        modified = true;
      } else check(key === 'X-LIC-LOCATION', unsupported);
    } else {
      check(!seen.has(key) || ['RDATE', 'TZNAME', 'COMMENT'].includes(key), zoneError);
      seen.add(key);
      if (key === 'DTSTART' || key === 'RDATE') {
        const dates = key === 'RDATE' ? raw.split(',') : [raw];
        for (const value of dates) check(!timestamp(value, zoneError).utc, zoneError);
      } else if (key === 'TZOFFSETFROM' || key === 'TZOFFSETTO') {
        check(/^[+-](?:[01]\d|2[0-3])[0-5]\d(?:[0-5]\d)?$/.test(raw) && !/^-0+$/.test(raw), zoneError);
      } else if (key === 'RRULE') {
        observanceRule(raw);
      } else check(['TZNAME', 'COMMENT'].includes(key), unsupported);
    }
  }
  check(false, zoneError);
}

// A reservation stores the start only. Validate the event duration without
// converting nominal days or weeks into a guessed number of elapsed hours.
function duration(raw) {
  const match = /^\+?P(?:(\d{1,10})W|(?:(\d{1,10})D)?(?:T(?:(\d{1,10})H)?(?:(\d{1,10})M)?(?:(\d{1,10})S)?)?)$/i.exec(raw);
  check(match && !/T$/i.test(raw) && match.slice(1).some(n => Number(n) > 0), durationError);
  check(!/H\d+S$/i.test(raw), durationError);
}

function eventText(entry) {
  const label = calendarText(entry.get('SUMMARY') ?? '');
  check(!/[\r\n]/.test(label));
  let body = calendarText(entry.get('DESCRIPTION') ?? '');
  const { date, time, timeZone, instant } = calendarTime(entry.get('DTSTART'), entry.get('DTSTART_ZONE'));
  if (entry.has('DTEND')) {
    check(!entry.has('DURATION'), durationError);
    const end = calendarTime(entry.get('DTEND'), entry.get('DTEND_ZONE'));
    check(end.instant > instant, checkDate);
  }
  if (timeZone === 'UTC') {
    body = body.replace(/^([ \t]*(?:cancel by|cancellation deadline)[ \t]*:[ \t]*\d{4}-\d\d-\d\d[T ]\d\d:\d\d)Z[ \t]*$/gim, '$1');
  }
  return ['Activity: ' + label, 'Date: ' + date, 'Time: ' + time, 'Time zone: ' + timeZone, body].join('\n');
}

function events(text) {
  const lines = text.trim().split('\n');
  check(lines.shift().toUpperCase() === 'BEGIN:VCALENDAR' && lines.pop()?.toUpperCase() === 'END:VCALENDAR');
  const rows = [], header = new Set(), ids = new Set(), zones = new Set();
  const source = lines.values();
  let entry;
  for (const line of source) {
    const { key, raw, zone } = property(line);
    if (key === 'BEGIN' && raw.toUpperCase() === 'VTIMEZONE') {
      check(!entry, unsupported);
      const id = zoneDefinition(source).toLowerCase();
      check(!zones.has(id), zoneError);
      zones.add(id);
    } else if (key === 'BEGIN') {
      check(raw.toUpperCase() === 'VEVENT' && !entry, unsupported);
      check(rows.length < 20);
      entry = new Map();
    } else if (key === 'END') {
      check(raw.toUpperCase() === 'VEVENT' && entry?.has('DTSTART'));
      const id = entry.get('UID');
      if (id) {
        check(!ids.has(id));
        ids.add(id);
      }
      rows.push(eventText(entry));
      entry = undefined;
    } else if (entry) {
      check(['DTSTART', 'DTEND', 'DURATION', 'UID', 'SUMMARY', 'DESCRIPTION', 'STATUS', 'LOCATION', 'DTSTAMP',
        'SEQUENCE', 'CREATED', 'LAST-MODIFIED', 'TRANSP', 'CLASS'].includes(key), unsupported);
      check(!entry.has(key));
      if (key === 'STATUS') check(raw.toUpperCase() === 'CONFIRMED',
        'Import confirmed visits only. Verify any cancellation with the provider separately.');
      if (key === 'UID') check(raw.trim());
      if (key === 'DURATION') duration(raw);
      if (key === 'SEQUENCE') check(/^\d{1,10}$/.test(raw) && Number(raw) <= 2147483647);
      if (key === 'TRANSP') check(['OPAQUE', 'TRANSPARENT'].includes(raw.toUpperCase()));
      if (key === 'CLASS') check(['PUBLIC', 'PRIVATE', 'CONFIDENTIAL'].includes(raw.toUpperCase()));
      if (['DTSTAMP', 'CREATED', 'LAST-MODIFIED'].includes(key)) check(timestamp(raw, invalid).utc);
      if (zone) entry.set(key + '_ZONE', zone);
      entry.set(key, raw);
    } else {
      check(!rows.length && !zones.size && !header.has(key));
      check(['VERSION', 'PRODID', 'CALSCALE', 'METHOD', 'X-WR-CALNAME', 'X-WR-TIMEZONE'].includes(key), unsupported);
      if (key === 'VERSION') check(raw === '2.0');
      if (key === 'METHOD') check(['PUBLISH', 'REQUEST'].includes(raw.toUpperCase()), unsupported);
      if (key === 'CALSCALE') check(raw.toUpperCase() === 'GREGORIAN');
      header.add(key);
    }
  }
  check(!entry && rows.length && header.has('VERSION'));
  return rows;
}

function instantOf({ date, time, timeZone }) {
  const minutes = calendarClock(date, timeZone).at(time);
  return minutes === null ? null : Date.parse(date + 'T00:00:00Z') + minutes * 60000;
}

function deadlineInstant({ deadline, timeZone }) {
  return instantOf({ date: deadline.slice(0, 10), time: deadline.slice(11), timeZone });
}

// A repeated wall clock cannot be stored losslessly as date + time.
function preservesInstants(point, instant, cancel) {
  if (instant === null || instantOf(point) !== instant) return false;
  if (!point.deadline) return cancel === null;
  return cancel !== null && cancel <= instant && deadlineInstant(point) === cancel;
}

// An itinerary can cross time zones and even the date line. Resolve the
// event against each visit's own local date before considering its name.
function zonedProposal(trip, values, label, instant, deadline) {
  const byZone = new Map();
  const candidates = [], matches = [];
  const key = normalized(label);
  for (const day of trip.days) {
    if (!day.date || !day.visits.length) continue;
    const fallback = dayRules(trip, day).timeZone || day.visits[0].timeZone || 'UTC';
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
  // Resolve names first. An unsafe match must never redirect a booking
  // to an unrelated activity or make a namesake the automatic choice.
  const pool = matches.length ? matches : candidates;
  const zones = new Set(pool.map(choice => choice.timeZone));
  for (const timeZone of zones) {
    if (!preservesInstants(byZone.get(timeZone), instant, deadline)) zones.delete(timeZone);
  }
  const choices = pool.filter(choice => zones.has(choice.timeZone));
  check(!pool.length || choices.length, checkDate);
  // With several possible zones, keep the source clock on screen
  // until the traveler chooses which dated activity to review.
  const timing = zones.size === 1 ? choices[0] : { dayId: '' };
  return { ...values, ...timing, label, choices, visitId: matches.length === 1 ? matches[0].visitId : '' };
}

function proposed(trip, block) {
  check(block.trim(), 'Remove empty entries and place --- only between reservations.');
  check(block.length <= 16384, 'Keep each reservation in the file to 16,384 characters or fewer.');
  const values = readConfirmation(trip, block);
  const { date, time, timeZone, deadline } = values;
  check(date && time && timeZone, checkDate);
  const instant = instantOf(values);
  check(instant !== null, checkDate);
  // Both clocks belong to the file's zone. The offset on the cancellation
  // date can differ from the offset at the start of the activity.
  let cancel = null;
  if (/^\s*(?:cancel by|cancellation deadline)\s*:/im.test(block)) {
    check(deadline && deadline <= date + 'T' + time, checkDate);
    cancel = deadlineInstant(values);
    check(cancel !== null && cancel <= instant, checkDate);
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
  return { row: zonedProposal(trip, values, label, instant, cancel), instant };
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
  return text.split(/^[ \t]*---[ \t]*$/m).map((block, i, parts) =>
    block.slice(i ? 1 : 0, i === parts.length - 1 ? undefined : -1));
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
  return blocks.map(block => {
    const { row, instant } = proposed(trip, block);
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
    const instant = instantOf(row);
    check(!reserved.has(visitId, instant, row.label), duplicate);
    const chosenTime = row.choices.find(c => c.visitId === visitId);
    check(chosenTime, 'Choose the matching dated activity before saving this confirmation.');
    const cancel = row.deadline ? deadlineInstant(row) : null;
    check(!row.deadline || cancel !== null, checkDate);
    check(preservesInstants(chosenTime, instant, cancel), checkDate);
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
