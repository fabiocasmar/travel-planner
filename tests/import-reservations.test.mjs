import test from 'node:test';
import assert from 'node:assert/strict';
import { addExpense, addVisit, createTrip } from '../src/domain/trips.mjs';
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
  assert.equal(zulu[0].timeZone, 'UTC');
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
