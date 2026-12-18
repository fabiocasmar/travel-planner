import test from 'node:test';
import { exportHeader, newYorkZone } from './import-calendar-fixture.mjs';
import assert from 'node:assert/strict';
import { addExpense, addVisit, createTrip } from '../src/domain/trips.mjs';
import { configureRoute } from '../src/domain/routes.mjs';
import { readBookingFile, reviewBookings } from '../src/domain/import-reservations.mjs';

const startDate = '2030-03-09';
let trip = createTrip({ title: 'Weekend', startDate, endDate: '2030-03-10', currency: 'EUR', participants: ['Alex'] });
for (const [i, name] of ['Garden', 'Lunch'].entries()) trip = addVisit(trip, trip.days[i].dayId, {
  name, time: '11:00', timeZone: 'America/New_York',
});
const first = trip.days[0].visits[0].visitId;
const second = trip.days[1].visits[0].visitId;
const text = ['Activity: Garden', 'Date: 2030-03-09', 'Time: 11:00', 'Time zone: America/New_York',
  'Currency: EUR', 'Total: 32.10', 'Deposit: 10', 'Potential penalty: 5',
  'Cancel by: 2030-03-08 19:00', 'Guests: Alex', 'Internal message: Sample only'].join('\n');
const other = text.replace('Garden', 'Lunch').replace('03-09', '03-10');
const event = ['BEGIN:VEVENT', 'UID:synthetic-1', 'SUMMARY:Gar', ' den',
  'DTSTART;TZID=America/New_York:20300309T110000', 'STATUS:CONFIRMED',
  'DESCRIPTION:Total: EUR 32.10\\nDeposit: 10 EUR\\nPenalty: EUR 5\\nCancel by: 2030-03-08 19:00\\nGuests: Alex',
  'END:VEVENT'].join('\r\n');
const calendar = (...events) => ['BEGIN:VCALENDAR', 'VERSION:2.0', ...events, 'END:VCALENDAR'].join('\r\n');
const read = (value, source = trip, name = 'sample.txt') => readBookingFile(source, name, new TextEncoder().encode(value));
const ics = data => read(data, trip, 'sample.ICS');
const select = (index, visitId) => ({ index, visitId, attendeeIds: [trip.participants[0].id],
  total: '32.10', deposit: '10', penalty: '5', paymentIds: [] });

test('both formats yield the same proposed fields with no original document or calendar identifiers', () => {
  const fromText = read(text);
  assert.deepEqual(ics(calendar(event)), fromText);
  assert.equal(fromText[0].visitId, first);
  assert.equal(fromText[0].deadline, '2030-03-08T19:00');
  assert.equal(fromText[0].total, '32.10');
  assert.doesNotMatch(JSON.stringify(fromText), /Sample only|Internal message|synthetic-1|DESCRIPTION/);
  const zulu = ics(calendar(event.replace('DTSTART;TZID=America/New_York:20300309T110000', 'DTSTART:20300309T110000Z')));
  assert.equal(zulu[0].timeZone, 'America/New_York');
  assert.equal(zulu[0].time, '06:00');
  assert.equal(zulu[0].deadline, '2030-03-08T14:00');
});

test('explicit subset approval creates a stable reservation once and detects a reimport across formats', () => {
  const rows = read(text + '\n---\n' + other);
  assert.equal(rows.length, 2);
  assert.throws(() => reviewBookings(trip, rows, []));
  assert.throws(() => reviewBookings(trip, rows, [select(1, first)]));
  assert.throws(() => reviewBookings(trip, rows, [select(0, first), select(0, first)]));
  const reviewed = reviewBookings(trip, rows, [select(0, first)]);
  assert.throws(() => reviewed.approve(false));
  const saved = reviewed.approve(true);
  assert.deepEqual(reviewed.approve(true), saved);
  assert.equal(saved.reservations.length, 1);
  assert.equal(saved.reservations[0].visitId, first);
  assert.equal(saved.reservations[0].amountMinor, 3210);
  assert.equal(saved.reservations[0].providerReference, '');
  assert.deepEqual(saved.expenses, []);
  assert.doesNotMatch(JSON.stringify(saved), /Internal message|Sample only/);
  const retry = read(calendar(event), saved, 'retry.ics');
  assert.ok(retry[0].duplicate);
  assert.throws(() => reviewBookings(saved, retry, [select(0, first)]));
  const both = reviewBookings(trip, rows, [select(0, first), select(1, second)]).approve(true);
  assert.equal(both.reservations.length, 2);
  assert.equal(trip.reservations?.length ?? 0, 0);
});

test('file caps, ambiguous local times, invalid prices and active content reject the entire input', () => {
  for (const bad of ['', 'not a booking', text.repeat(400), text + '\nTime: 12:30', text + '\n<script>bad()</script>',
    text + '\nLink: javascript:alert(1)', text.replace('2030-03-09', '03/09/30'),
    text.replace('2030-03-09', '2030-02-30'), text.replace('EUR', 'GBP'), text.replace('32.10', '3,210'),
    other.replace('11:00', '02:30'), text + '\n---\nInvalid', text + '\nStatus: Cancelled',
    text.replace('03-09', '11-03').replace('11:00', '01:30'), text + '\n\u0000']) assert.throws(() => read(bad));
  for (const bad of [calendar(), calendar(event).replace('END:VEVENT', ''), calendar(event).replace('CONFIRMED', 'CANCELLED'),
    calendar(event).replace(';TZID=America/New_York', ''), calendar(event).replace('110000', '110042'),
    calendar(event).replace('END:VEVENT', 'ATTACH:remote\r\nEND:VEVENT'),
    calendar(event).replace('END:VEVENT', 'RRULE:FREQ=DAILY\r\nEND:VEVENT'),
    calendar(event).replace('END:VEVENT', 'BEGIN:VALARM\r\nEND:VALARM\r\nEND:VEVENT'),
    calendar(event).replace('VERSION:2.0','METHOD:CANCEL\r\nVERSION:2.0')]) assert.throws(() => ics(bad));
  assert.throws(() => read(text, trip, 'sample.html'));
  assert.throws(() => readBookingFile(trip, 'bad.txt', new Uint8Array([0xff, 0xfe])));
});

test('duplicates, linked overpayments and conflicting payment choices fail atomically', () => {
  const rows = read(text + '\n---\n' + text);
  assert.ok(rows[1].duplicate);
  assert.throws(() => reviewBookings(trip, rows, [select(1, first)]));
  const paid = addExpense(trip, trip.days[0].dayId, { description: 'Paid', plannedItemId: first, amountMinor: 5000 });
  assert.throws(() => reviewBookings(paid, read(text, paid), [select(0, first)]));
  const expense = addExpense(trip, trip.days[0].dayId, { description: 'Partial', amountMinor: 500 });
  const same = expense.expenses[0].expenseId;
  assert.throws(() => reviewBookings(expense, read(text + '\n---\n' + other, expense),
    [{ ...select(0, first), paymentIds: [same] }, { ...select(1, second), paymentIds: [same] }]));
  assert.equal(expense.reservations?.length ?? 0, 0);
});

test('calendar end times must be unambiguous and strictly after the zoned start', () => {
  const timed = line => calendar(event.replace('END:VEVENT', line + '\r\nEND:VEVENT'));
  for (const end of ['DTEND:invalid', 'DTEND:20300309T150000Z', 'DTEND:20300309T160000Z',
    'DTEND:20300309T170000', 'DTEND;TZID=America/New_York:20300310T023000',
    'DTEND;TZID=America/New_York:20300309T279900', 'DTEND:20300230T170000Z']) {
    assert.throws(() => ics(timed(end)), undefined, end);
  }
  assert.deepEqual(ics(timed('DTEND:20300309T170000Z')), read(text));
  assert.deepEqual(ics(timed('DTEND;TZID=America/New_York:20300309T120000')), read(text));
});

test('metadata stays private and folded active content is rejected after unfolding', () => {
  assert.deepEqual(read(text + '\nMetadata: Synthetic'), read(text));
  assert.throws(() => ics(calendar(event.replace('SUMMARY:Gar', 'SUMMARY:java\r\n script:Gar'))));
});

test('independent visits sharing a start time stay eligible while a repeated visit remains blocked', () => {
  const sameDay = addVisit(trip, trip.days[0].dayId, { name: 'Market', time: '11:00', timeZone: 'America/New_York' });
  const secondVisit = sameDay.days[0].visits[1].visitId;
  const saved = reviewBookings(sameDay, read(text, sameDay), [select(0, first)]).approve(true);
  const rows = read(text.replace('Garden', 'Market'), saved);
  assert.equal(rows[0].duplicate, false);
  const both = reviewBookings(saved, rows, [select(0, secondVisit)]).approve(true);
  assert.equal(both.reservations.length, 2);
  assert.equal(read(text, both)[0].duplicate, true);
  assert.equal(read(text.replace('Garden', 'Unmatched'), saved)[0].duplicate, true);
});

test('repeated or ambiguous labelled fields and unsupported calendar controls fail closed', () => {
  for (const malformed of ['Time: 10:00', 'Total: EUR 2', 'Cancel by: ', 'Time zone: UTC', 'Date: 2030-03-09',
    'Currency: EUR', 'Status: pending', 'Activity: Garden', 'Title: Garden']) assert.throws(() => read(text + '\n' + malformed));
  for (const content of ['UID:', 'UID:again', 'URL:https://example.invalid/', 'SEQUENCE:abc', 'DTSTAMP:bad',
    'DESCRIPTION:again', 'DTSTART:20300201T120000Z', 'LOCATION:javascript:alert(1)']) {
    assert.throws(() => ics(calendar(event.replace('END:VEVENT', content + '\r\nEND:VEVENT'))), undefined, content);
  }
});

function scheduled(visits, startDate = '2031-04-18', endDate = '2031-04-19') {
  let plan = createTrip({ title: 'Spring', startDate, endDate, currency: 'EUR', participants: ['Alex'] });
  for (const [index, name, time, timeZone] of visits) plan = addVisit(plan, plan.days[index].dayId, { name, time, timeZone });
  return plan;
}

const timedEvent = (summary, start = ':20310418T223000Z', cancel = '2031-04-17 22:15') => [
  'BEGIN:VEVENT', 'SUMMARY:' + summary, 'DTSTART' + start,
  'DESCRIPTION:Guests: Alex\\nTotal: EUR 32.10\\nDeposit: EUR 10\\nPenalty: EUR 5' + (cancel ? '\\nCancel by: ' + cancel : ''),
  'END:VEVENT',
].join('\r\n');
const imported = (plan, ...events) => read(calendar(...events), plan, 'local.ics');
const pick = (source, visitId) => ({ ...select(0, visitId), attendeeIds: [source.participants[0].id] });

test('UTC start and cancellation resolve across midnight before matching and deduplication', () => {
  const plan = scheduled([[0, 'Other', '22:30', 'UTC'], [1, 'Late show', '00:30', 'Europe/Madrid']]);
  const target = plan.days[1].visits[0];
  const utc = timedEvent('Late show');
  const local = timedEvent('Late show', ';TZID=Europe/Madrid:20310419T003000', '2031-04-18 00:15');
  const rows = imported(plan, utc, local);
  const { date, time, timeZone, deadline, visitId, dayId } = rows[0];
  assert.deepEqual([date, time, timeZone, deadline], ['2031-04-19', '00:30', 'Europe/Madrid', '2031-04-18T00:15']);
  assert.equal(dayId, plan.days[1].dayId);
  assert.equal(visitId, target.visitId);
  assert.equal(rows[1].duplicate, true);
  assert.throws(() => reviewBookings(plan, rows, [pick(plan, plan.days[0].visits[0].visitId)]));
  const reviewed = reviewBookings(plan, rows, [pick(plan, visitId)]);
  assert.equal(reviewed.summaries[0].warning, '');
  const saved = reviewed.approve(true);
  assert.equal(saved.reservations[0].deadline, deadline);
  assert.equal(imported(saved, utc)[0].duplicate, true);
  assert.equal(imported(saved, local)[0].duplicate, true);
  assert.equal(imported(saved, timedEvent('Unknown'))[0].duplicate, true);
});

test('matching visits on different local days require an explicit choice with the selected deadline', () => {
  const plan = scheduled([[0, 'Show', '18:30', 'America/New_York'], [1, 'Show', '00:30', 'Europe/Madrid']]);
  const rows = imported(plan, timedEvent('Show'));
  assert.equal(rows[0].visitId, '');
  assert.throws(() => reviewBookings(plan, rows, [pick(plan, '')]));
  for (const [day, time, deadline] of [[0, '18:30', '2031-04-17T18:15'], [1, '00:30', '2031-04-18T00:15']]) {
    const visit = plan.days[day].visits[0];
    const reviewed = reviewBookings(plan, rows, [pick(plan, visit.visitId)]);
    assert.throws(() => reviewed.approve(false));
    const record = reviewed.approve(true).reservations[0];
    assert.deepEqual([record.dayId, record.date, record.time, record.timeZone, record.deadline],
      [plan.days[day].dayId, plan.days[day].date, time, visit.timeZone, deadline]);
  }
  assert.equal(plan.reservations, undefined);
});

test('a visit or day zone can move a UTC start to yesterday, with UTC as the explicit fallback', () => {
  for (const fromDay of [false, true]) {
    let plan = scheduled([[0, 'Night', '19:45', fromDay ? '' : 'America/Los_Angeles']]);
    if (fromDay) plan = configureRoute(plan, { days: [{ dayId: plan.days[0].dayId, timeZone: 'America/Los_Angeles' }] });
    const [row] = imported(plan, timedEvent('Night', ':20310419T024500Z', '2031-04-19 01:45'));
    assert.equal(row.visitId, plan.days[0].visits[0].visitId);
    assert.deepEqual([row.date, row.time, row.timeZone, row.deadline],
      ['2031-04-18', '19:45', 'America/Los_Angeles', '2031-04-18T18:45']);
  }
  const plan = scheduled([[0, 'No zone', '22:30', '']]);
  const [row] = imported(plan, timedEvent('No zone'));
  assert.deepEqual([row.date, row.time, row.timeZone], ['2031-04-18', '22:30', 'UTC']);
});

test('cancellation and start use independent DST offsets and reject repeated local clocks', () => {
  const spring = scheduled([[0, 'Lunch', '13:00', 'America/New_York']], '2030-03-10', '2030-03-10');
  const [row] = imported(spring, timedEvent('Lunch', ':20300310T170000Z', '2030-03-09 17:00'));
  assert.equal(row.time, '13:00');
  assert.equal(row.deadline, '2030-03-09T12:00');
  const fall = scheduled([[0, 'Lunch', '13:00', 'America/New_York']], '2030-11-03', '2030-11-03');
  for (const start of [':20301103T053000Z', ':20301103T063000Z']) {
    assert.throws(() => imported(fall, timedEvent('Lunch', start, '')), /Ambiguous/);
  }
  assert.throws(() => imported(fall, timedEvent('Lunch', ':20301103T180000Z', '2030-11-03 05:30')), /Ambiguous/);
});

test('calendar TEXT escapes match the literal title and cannot inject extra confirmation fields', () => {
  const title = String.raw`Ridge, North; Café \ Bay`;
  const escaped = String.raw`Ridge\, North\; Café \\ Bay`;
  const plan = scheduled([[0, title, '22:30', 'UTC']]);
  const rows = imported(plan, timedEvent(escaped), timedEvent(escaped));
  assert.equal(rows[0].label, title);
  assert.equal(rows[0].visitId, plan.days[0].visits[0].visitId);
  assert.ok(rows[1].duplicate);
  for (const label of ['Ridge\\nTotal: EUR 1', 'Ridge\\NGuests: Alex', 'Ridge\r\nRaw newline']) {
    assert.throws(() => imported(plan, timedEvent(label)), /plain UTF-8/);
  }
});

test('calendar unfolding repairs split UTF-8 sequences before strict decoding and never repairs text files', () => {
  const title = 'Café 橋 🌊';
  const plan = scheduled([[0, title, '22:30', 'UTC']]);
  const bytes = Buffer.from(calendar(timedEvent(title)));
  const before = Buffer.from(bytes);
  for (const symbol of ['é', '橋', '🌊']) {
    for (let i = 1; i < Buffer.byteLength(symbol); i++) {
      const cut = bytes.indexOf(symbol) + i;
      for (const fold of ['\r\n ', '\n\t']) {
        const raw = Buffer.concat([bytes.subarray(0, cut), Buffer.from(fold), bytes.subarray(cut)]);
        const original = Buffer.from(raw);
        const [row] = readBookingFile(plan, 'event.ics', raw);
        assert.equal(row.label, title);
        assert.equal(row.visitId, plan.days[0].visits[0].visitId);
        assert.deepEqual(raw, original);
        assert.throws(() => readBookingFile(plan, 'event.txt', raw), /plain UTF-8/);
        raw[cut + fold.length] = 0xff;
        assert.throws(() => readBookingFile(plan, 'event.ics', raw), /plain UTF-8/);
      }
    }
  }
  assert.deepEqual(bytes, before);
});

test('UTC cancellation suffixes stay bound to the event and unrelated zones cannot invalidate a match', () => {
  const plan = scheduled([[0, 'Unrelated', '01:30', 'America/New_York'], [0, 'Tower', '06:30', 'Europe/Madrid']],
    '2030-11-03', '2030-11-03');
  const start = ':20301103T053000Z';
  const [row] = imported(plan, timedEvent('Tower', start, '2030-11-02T21:00Z'));
  assert.equal(row.visitId, plan.days[0].visits[1].visitId);
  assert.equal(row.deadline, '2030-11-02T22:00');
  assert.equal(row.time, '06:30');
  for (const invalid of ['2030-11-03 05:31Z', '2030-02-29T12:00Z', '2030-11-02 09:00ZZ']) {
    assert.throws(() => imported(plan, timedEvent('Tower', start, invalid)), /Ambiguous/);
  }
  assert.throws(() => imported(plan, timedEvent('Tower', ';TZID=Europe/Madrid:20301103T063000', '2030-11-02T21:00Z')), /Ambiguous/);
});

test('a saved UTC booking blocks another named zone and text entry at the same instant and name', () => {
  const plan = scheduled([[0, 'Café, North', '18:30', 'America/New_York'],
    [1, 'CAFÉ, NORTH', '00:30', 'Europe/Madrid'], [1, 'Concert', '00:30', 'Europe/Madrid']]);
  const utc = timedEvent('Café\\, North');
  const madrid = timedEvent('Cafe\u0301\\, North', ';TZID=Europe/Madrid:20310419T003000', '');
  const local = ['Activity: Café, North', 'Date: 2031-04-19', 'Time: 00:30', 'Time zone: Europe/Madrid'].join('\n');
  const [newYork] = plan.days[0].visits;
  const [other, concert] = plan.days[1].visits;
  const saved = reviewBookings(plan, imported(plan, utc), [pick(plan, newYork.visitId)]).approve(true);
  for (const [current, stale] of [[imported(saved, madrid), imported(plan, madrid)], [read(local, saved), read(local, plan)]]) {
    assert.equal(current[0].visitId, '');
    assert.deepEqual(current[0].choices.map(v => v.visitId), [newYork.visitId, other.visitId]);
    assert.equal(current[0].duplicate, true);
    assert.throws(() => reviewBookings(saved, stale, [pick(saved, other.visitId)]), /already has a reservation/);
    assert.throws(() => reviewBookings(saved, stale, [pick(saved, concert.visitId)]), /already has a reservation/);
  }
  const distinct = read(local.replace('Café, North', 'Concert'), saved);
  assert.equal(distinct[0].duplicate, false);
  assert.throws(() => reviewBookings(saved, distinct, [pick(saved, other.visitId)]), /already has a reservation/);
  assert.equal(reviewBookings(saved, distinct, [pick(saved, concert.visitId)]).approve(true).reservations.length, 2);
  assert.equal(read(local.replace('00:30', '01:30'), saved)[0].duplicate, false);
  assert.equal(saved.reservations.length, 1);
});

test('different file labels cannot bypass the duplicate check when choosing two same-name visits', () => {
  const plan = scheduled([[0, 'Show', '18:30', 'America/New_York'], [1, 'Show', '00:30', 'Europe/Madrid']]);
  const [a, b] = plan.days.map(day => day.visits[0].visitId);
  const rows = imported(plan, timedEvent('First'), timedEvent('Second'));
  assert.ok(rows.every(row => !row.duplicate));
  assert.throws(() => reviewBookings(plan, rows, [pick(plan, a), { ...pick(plan, b), index: 1 }]),
    /already has a reservation/);
  assert.equal(plan.reservations, undefined);
});

test('hidden line separators and control characters cannot hide a cancellation or shorten a title', () => {
  for (const separator of ['\u2028', '\u2029', '\u0085', '\u0080', '\u009f']) {
    assert.throws(() => read(text.replace('Guests: Alex', 'Guests: Alex' + separator + 'Status: Cancelled')), /plain UTF-8/);
    assert.throws(() => ics(calendar(event.replace('Gar\r\n den', 'Garden' + separator + 'Closed'))), /plain UTF-8/);
  }
});

test('empty and oversized entries use file instructions and reject the entire batch', () => {
  for (const empty of ['   ', text + '\n---\n', '---\n' + text, text + '\n---\n  \n---\n' + other]) {
    assert.throws(() => read(empty), /Remove empty entries/);
  }
  const limit = (text + '\nDetails: ').padEnd(16384, 'x');
  assert.equal(read(limit + '\n---\n' + other).length, 2);
  assert.equal(read(other + '\n---\n' + limit).length, 2);
  assert.throws(() => read(limit + 'x'), /each reservation in the file/);
  assert.throws(() => ics(calendar(event.replace('Guests: Alex', 'Details: ' + 'x'.repeat(16384)))), /each reservation in the file/);
});

const localEntry = (label, stamp, zone, cancel = '') => {
  const [date, time] = stamp.split(' ');
  const fields = ['Activity: ' + label, 'Date: ' + date, 'Time: ' + time, 'Time zone: ' + zone,
    'Guests: Alex', 'Total: EUR 32.10', 'Deposit: EUR 10', 'Penalty: EUR 5'];
  if (cancel) fields.push('Cancel by: ' + cancel);
  return fields.join('\n');
};

test('an unmatched title keeps a safe local choice when another zone repeats the start', () => {
  const visits = [[0, 'Brunch', '11:00', 'America/New_York'], [0, 'Tower', '06:30', 'Europe/Madrid']];
  for (const order of [visits, [...visits].reverse()]) {
    const plan = scheduled(order, '2030-11-03', '2030-11-03');
    const id = name => plan.days[0].visits.find(visit => visit.name === name).visitId;
    const rows = imported(plan, timedEvent('Tower tickets', ':20301103T053000Z', ''),
      timedEvent('Brunch', ':20301103T160000Z', ''));
    assert.deepEqual(rows.map(row => row.visitId), ['', id('Brunch')]);
    assert.deepEqual(rows[0].choices.map(c => c.visitId), [id('Tower')]);
    for (const invalid of ['', id('Brunch')]) {
      assert.throws(() => reviewBookings(plan, rows, [pick(plan, invalid)]), /matching dated activity/);
    }
    const review = reviewBookings(plan, rows, [pick(plan, id('Tower')), { ...pick(plan, id('Brunch')), index: 1 }]);
    assert.throws(() => review.approve(false));
    assert.deepEqual(review.approve(true).reservations.map(r => [r.visitId, r.time, r.timeZone]),
      [[id('Tower'), '06:30', 'Europe/Madrid'], [id('Brunch'), '11:00', 'America/New_York']]);
    assert.equal(plan.reservations, undefined);
    assert.throws(() => imported(plan, timedEvent('Brunch', ':20301103T053000Z', '')), /Ambiguous/);
  }
});

test('a repeated cancellation removes that zone without preselecting a surviving namesake', () => {
  const plan = scheduled([[0, 'Show', '03:30', 'America/New_York'], [0, 'Show', '09:30', 'Europe/Madrid']],
    '2030-11-03', '2030-11-03');
  const [unsafe, safe] = plan.days[0].visits;
  for (const title of ['Show', 'Ticket']) {
    const rows = read(localEntry(title, '2030-11-03 08:30', 'UTC', '2030-11-03 06:30'), plan);
    assert.equal(rows[0].visitId, '');
    assert.deepEqual(rows[0].choices.map(c => c.visitId), [safe.visitId]);
    assert.throws(() => reviewBookings(plan, rows, [pick(plan, unsafe.visitId)]), /matching dated activity/);
    const [saved] = reviewBookings(plan, rows, [pick(plan, safe.visitId)]).approve(true).reservations;
    assert.deepEqual([saved.time, saved.deadline, saved.timeZone], ['09:30', '2030-11-03T07:30', 'Europe/Madrid']);
  }
  const onlyUnsafe = scheduled([[0, 'Show', '03:30', 'America/New_York']], '2030-11-03', '2030-11-03');
  assert.throws(() => read(localEntry('Ticket', '2030-11-03 08:30', 'UTC', '2030-11-03 06:30'), onlyUnsafe), /Ambiguous/);
});

test('two remaining local dates keep the source clock until an activity is chosen', () => {
  const plan = scheduled([[0, 'Luau', '19:30', 'Pacific/Honolulu'], [1, 'Brunch', '11:00', 'America/New_York'],
    [1, 'Tower', '06:30', 'Europe/Madrid']], '2030-11-02', '2030-11-03');
  const rows = imported(plan, timedEvent('Ticket', ':20301103T053000Z', ''));
  const [row] = rows;
  assert.deepEqual([row.visitId, row.dayId, row.time, row.timeZone], ['', '', '05:30', 'UTC']);
  assert.deepEqual(row.choices.map(c => c.date), ['2030-11-02', '2030-11-03']);
  for (const choice of row.choices) {
    const [saved] = reviewBookings(plan, rows, [pick(plan, choice.visitId)]).approve(true).reservations;
    assert.deepEqual([saved.date, saved.timeZone], [choice.date, choice.timeZone]);
  }
});

test('review rechecks the chosen start and deadline against both original instants', () => {
  const plan = scheduled([[0, 'Breakfast', '03:30', 'America/New_York']], '2030-11-03', '2030-11-03');
  const rows = imported(plan, timedEvent('Breakfast', ':20301103T083000Z', '2030-11-03 04:30Z'));
  const selected = pick(plan, rows[0].visitId);
  for (const override of [{ time: '01:30' }, { time: '03:35' }, { deadline: '2030-11-03T01:30' },
    { deadline: '2030-11-03T00:35' }, { deadline: '' }]) {
    const changed = structuredClone(rows);
    Object.assign(changed[0].choices[0], override);
    assert.throws(() => reviewBookings(plan, changed, [selected]), /Ambiguous/);
  }
  assert.equal(plan.reservations, undefined);
});

const showSources = plan => [
  read(localEntry('Show', '2031-04-18 22:30', 'UTC', '2031-04-17 22:15'), plan),
  read(localEntry('Show', '2031-04-18 18:30', 'America/New_York', '2031-04-17 18:15'), plan),
  imported(plan, timedEvent('Show', ';TZID=America/New_York:20310418T183000', '2031-04-17 18:15')),
  imported(plan, timedEvent('Show')),
];

test('text in UTC or a named zone and TZID events match the same local activity across midnight', () => {
  const plan = scheduled([[0, 'Dinner', '22:30', 'UTC'], [1, 'Show', '00:30', 'Europe/Madrid']]);
  const [dinner, show] = plan.days.map(day => day.visits[0].visitId);
  const expected = imported(plan, timedEvent('Show'));
  for (const rows of showSources(plan)) {
    assert.equal(rows[0].visitId, show);
    assert.deepEqual(rows, expected);
    assert.throws(() => reviewBookings(plan, rows, [pick(plan, dinner)]), /matching dated activity/);
    const reviewed = reviewBookings(plan, rows, [pick(plan, show)]);
    assert.equal(reviewed.summaries[0].warning, '');
    const saved = reviewed.approve(true);
    const record = saved.reservations[0];
    assert.deepEqual([record.visitId, record.date, record.time, record.timeZone, record.deadline, record.amountMinor],
      [show, '2031-04-19', '00:30', 'Europe/Madrid', '2031-04-18T00:15', 3210]);
    assert.ok(showSources(saved).every(([row]) => row.duplicate));
  }
});

test('even a source zone that matches one of two same-name visits requires an explicit choice', () => {
  const plan = scheduled([[0, 'Show', '18:30', 'America/New_York'], [1, 'Show', '00:30', 'Europe/Madrid']]);
  for (const rows of showSources(plan)) {
    const [row] = rows;
    assert.equal(row.visitId, '');
    assert.equal(row.dayId, '');
    assert.equal(row.choices.length, 2);
    assert.throws(() => reviewBookings(plan, rows, [pick(plan, '')]));
    for (const day of plan.days) {
      const [visit] = day.visits;
      const [record] = reviewBookings(plan, rows, [pick(plan, visit.visitId)]).approve(true).reservations;
      const deadline = day.offset ? '2031-04-18T00:15' : '2031-04-17T18:15';
      assert.deepEqual([record.dayId, record.date, record.time, record.timeZone, record.deadline],
        [day.dayId, day.date, visit.time, visit.timeZone, deadline]);
    }
  }
});

test('named-zone starts and deadlines use independent source offsets, rejecting ambiguous source or target times', () => {
  const plan = scheduled([[0, 'Lunch', '18:00', 'Europe/Madrid']], '2030-03-10', '2030-03-10');
  const source = localEntry('Lunch', '2030-03-10 13:00', 'America/New_York', '2030-03-09 17:00');
  const rows = read(source, plan);
  assert.deepEqual([rows[0].time, rows[0].deadline], ['18:00', '2030-03-09T23:00']);
  assert.deepEqual(rows, imported(plan, timedEvent('Lunch', ';TZID=America/New_York:20300310T130000', '2030-03-09 17:00')));
  assert.throws(() => read(source.replace('2030-03-09 17:00', '2030-03-10 02:00'), plan), /Ambiguous/);
  const fall = scheduled([[0, 'Lunch', '14:00', 'America/New_York']], '2030-11-03', '2030-11-03');
  for (const source of [localEntry('Lunch', '2030-11-03 05:30', 'UTC'),
    localEntry('Lunch', '2030-11-03 19:00', 'UTC', '2030-11-03 06:30')]) {
    assert.throws(() => read(source, fall), /Ambiguous/);
  }
  assert.throws(() => imported(fall,
    timedEvent('Lunch', ';TZID=Europe/Madrid:20301103T200000', '2030-11-03 06:30')), /Ambiguous/);
});

test('a zoneless activity follows the first stop unless the day or activity has an explicit zone', () => {
  const plan = scheduled([[0, 'Morning', '09:00', 'America/New_York'], [0, 'Night', '22:45', ''],
    [0, 'Walk', '19:45', 'America/Los_Angeles']]);
  const [morning, night, walk] = plan.days[0].visits;
  const configured = configureRoute(plan, { days: [{ dayId: plan.days[0].dayId, timeZone: 'America/Chicago' }] });
  for (const [source, visit, time, timeZone, cancel] of [
    [plan, night, '22:45', 'America/New_York', '21:45'],
    [configured, night, '21:45', 'America/Chicago', '20:45'],
    [configured, walk, '19:45', 'America/Los_Angeles', '18:45'],
  ]) {
    const calendar = imported(source, timedEvent(visit.name, ':20310419T024500Z', '2031-04-19 01:45'));
    const plain = read(localEntry(visit.name, '2031-04-19 04:45', 'Europe/Madrid', '2031-04-19 03:45'), source);
    assert.equal(calendar[0].visitId, visit.visitId);
    assert.deepEqual(plain, calendar);
    const [record] = reviewBookings(source, plain, [pick(source, visit.visitId)]).approve(true).reservations;
    assert.deepEqual([record.date, record.time, record.timeZone, record.deadline],
      ['2031-04-18', time, timeZone, '2031-04-18T' + cancel]);
    assert.equal(read(localEntry(morning.name, '2031-04-18 13:00', 'UTC'), source)[0].timeZone, morning.timeZone);
  }
});

test('named calendar exports with complete time zone components keep the correct local start and deadline', () => {
  const plan = scheduled([[1, 'Late show', '00:30', 'Europe/Madrid']]);
  const header = exportHeader.join('\r\n');
  const local = timedEvent('Late show', ';VALUE=DATE-TIME;TZID="America/New_York":20310418T183000', '2031-04-17 18:15')
    .replace('BEGIN:VEVENT', 'BEGIN:VEVENT\r\nUID:local-ticket\r\nDTSTAMP:20300101T010203Z')
    .replace('SUMMARY:', 'SUMMARY;LANGUAGE=es:')
    .replace('DESCRIPTION:', 'DESCRIPTION;LANGUAGE="en-US":')
    .replace('END:VEVENT', 'DURATION:PT1H30M\r\nEND:VEVENT');
  const expected = imported(plan, timedEvent('Late show'));
  const rows = imported(plan, header, local);
  assert.deepEqual(rows, expected);
  assert.deepEqual([rows[0].date, rows[0].time, rows[0].timeZone, rows[0].deadline],
    ['2031-04-19', '00:30', 'Europe/Madrid', '2031-04-18T00:15']);
  const lower = calendar(header, local).replace(/^[^:\r\n]+:/gm, key => key.toLowerCase())
    .replace(/^(begin|end):.*$/gm, value => value.toLowerCase());
  assert.deepEqual(read(lower, plan, 'test.ICS'), expected);
  const approved = reviewBookings(plan, rows, [pick(plan, rows[0].visitId)]).approve(true);
  assert.equal(imported(approved, header, local)[0].duplicate, true);
  assert.doesNotMatch(JSON.stringify([rows, approved]), /local-ticket|Private calendar label|VTIMEZONE|RRULE|TZOFFSET/);
});

test('embedded observance dates and offsets are inert and never determine a booking instant', () => {
  const zone = newYorkZone.join('\r\n')
    .replace('TZOFFSETTO:-0500', 'TZOFFSETTO:+1300')
    .replace('TZNAME:EST', 'TZNAME;LANGUAGE=en:EST\r\nRDATE:20201101T020000,20211107T020000');
  const input = event.replace('END:VEVENT', 'DTEND;TZID="America/New_York";VALUE=DATE-TIME:20300309T120000\r\nEND:VEVENT');
  const utc = event.replace('DTSTART;TZID=America/New_York:20300309T110000', 'DTSTART:20300309T160000Z')
    .replace('2030-03-08 19:00', '2030-03-09 00:00Z');
  assert.deepEqual(ics(calendar(zone, input)), ics(calendar(utc)));
  assert.deepEqual(ics(calendar(input, zone)), read(text));
  assert.throws(() => ics(calendar(zone, event.replace('20300309T110000', '20300310T023000'))), /Ambiguous/);
  assert.throws(() => ics(calendar(zone, event.replace('20300309T110000', '20301103T013000'))), /Ambiguous/);
});

test('calendar durations are positive alternatives to end times and never change the start', () => {
  const timed = value => calendar(event.replace('END:VEVENT', 'DURATION:' + value + '\r\nEND:VEVENT'));
  for (const value of ['P1D', '+PT3H', 'PT15M', 'PT45S', 'P1DT1H2M3S', 'P1W']) assert.deepEqual(ics(timed(value)), read(text));
  for (const value of ['PT0M', '-PT1H', 'P', 'P1DT', 'P1Y', 'P1W1D', 'PT4H2S', 'PT99999999999999999M',
    'PT2H\r\nDTEND:20300309T190000Z']) assert.throws(() => ics(timed(value)), /positive duration/);
});

test('a malformed, unrecognized or ambiguous time zone block rejects the whole batch', () => {
  const zone = newYorkZone.join('\r\n');
  for (const malformed of [
    zone + '\r\n' + zone, zone.replace('TZID:America/New_York', 'TZID:Local/Unknown'),
    zone.replace('BEGIN:DAYLIGHT', 'BEGIN:STANDARD'), zone.replace('END:STANDARD', ''),
    zone.replace('TZOFFSETTO:-0500', 'TZOFFSETTO:+2500'), zone.replace('TZOFFSETFROM:-0400\r\n', ''),
    zone.replace('DTSTART:20070311', 'DTSTART:20070229'), zone.replace('FREQ=YEARLY', 'FREQ='),
    zone.replace('END:VTIMEZONE', ''), 'BEGIN:VTIMEZONE\r\nTZID:America/New_York\r\nEND:VTIMEZONE',
  ]) assert.throws(() => ics(calendar(malformed, event)));
  assert.throws(() => ics(calendar(zone, event.replace('America/New_York', 'Local/Unknown'))), /recognized zone/);
  assert.throws(() => ics(calendar(zone, event.replace(';TZID=America/New_York', ''))), /Ambiguous/);
});

test('unsupported calendar actions, references and ambiguous parameters stay blocked in every component', () => {
  const zone = newYorkZone.join('\r\n');
  for (const extra of ['TZURL:https://example.invalid/', 'ATTACH:https://example.invalid/',
    'BEGIN:VALARM\r\nACTION:DISPLAY\r\nEND:VALARM', 'BEGIN:VEVENT\r\nEND:VEVENT',
    'X-ALT-DESC:untrusted', 'X-EXECUTE:unsupported', 'URL:https://example.invalid/']) {
    for (const anchor of ['TZID:America/New_York', 'TZNAME:EST']) {
      assert.throws(() => ics(calendar(zone.replace(anchor, anchor + '\r\n' + extra), event)));
    }
  }
  for (const start of [';VALUE=DATE', ';TZID=UTC;TZID=Europe/Madrid', ';TZID="America/New_York', ';TZID=UTC;ENCODING=BASE64']) {
    assert.throws(() => ics(calendar(zone, event.replace(';TZID=America/New_York', start))));
  }
  for (const bad of ['ATTACH:remote', 'RRULE:FREQ=YEARLY', 'BEGIN:VALARM', 'X-ACTION:unknown',
    'COMMENT;ALTREP="https://example.invalid/":test']) {
    assert.throws(() => ics(calendar(zone, event.replace('END:VEVENT', bad + '\r\nEND:VEVENT'))), /single timed events/);
  }
  assert.throws(() => ics(calendar(zone, event.replace('SUMMARY:', 'SUMMARY;ALTREP="https://example.invalid/":'))));
  assert.throws(() => ics(calendar(zone, event.replace('CONFIRMED', 'CANCELLED'))), /confirmed visits only/);
  assert.throws(() => ics(calendar('METHOD:CANCEL', zone, event)), /single timed events/);
  assert.throws(() => ics(calendar(zone.replace('TZNAME:EDT', 'TZNAME:java\r\n script:action'), event)), /plain UTF-8/);
});

test('zone metadata cannot introduce links, actions or malformed observance rules', () => {
  const header = exportHeader.join('\r\n');
  for (const [original, changed] of [
    ['Private calendar label', 'https://example.invalid/calendar'],
    ['X-LIC-LOCATION:America/New_York', 'X-LIC-LOCATION:webcal://example.invalid/feed'],
    ['TZNAME:EDT', 'TZNAME:mailto:contact'],
    ['FREQ=YEARLY', 'FREQ=UNKNOWN'], ['FREQ=YEARLY', 'FREQ=YEARLY;ACTION=EMAIL'],
    ['FREQ=YEARLY', 'FREQ=YEARLY;UNTIL=20300401T000000Z;COUNT=3'],
    ['BYMONTH=11', 'BYMONTH=13'], ['BYDAY=2SU', 'BYDAY=2XX'],
  ]) assert.throws(() => ics(calendar(header.replace(original, changed), event)), undefined, changed);
  const safe = header.replace('FREQ=YEARLY', 'FREQ=YEARLY;UNTIL=20350301T120000Z')
    .replace('BYDAY=1SU', 'BYDAY=SU;BYMONTHDAY=1,2,3,4,5,6,7');
  assert.deepEqual(ics(calendar(safe, event)), read(text));
});
