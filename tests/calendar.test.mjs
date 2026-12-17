import assert from 'node:assert/strict';
import test from 'node:test';
import ICAL from 'ical.js';
import { calendarChoices, exportCalendar } from '../src/domain/calendar.mjs';
import { configureRoute } from '../src/domain/routes.mjs';
import { saveReservation } from '../src/domain/reservations.mjs';
import { addExpense, addVisit, createTrip, fromBackup, toBackup } from '../src/domain/trips.mjs';
import { confirmVisit, editVisit, moveVisit, postponeVisit } from '../src/domain/visits.mjs';

function plan(date, ...visits) {
  let trip = createTrip({ title: 'Private trip', startDate: date, endDate: date, currency: 'EUR' });
  for (const visit of visits) trip = addVisit(trip, trip.days[0].dayId, { name: 'Stop', ...visit });
  return trip;
}

const ids = trip => trip.days.flatMap(day => day.visits.map(visit => visit.visitId));
function parse(text) {
  const calendar = new ICAL.Component(ICAL.parse(text));
  assert.equal(calendar.name, 'vcalendar');
  assert.equal(calendar.getFirstPropertyValue('version'), '2.0');
  assert.ok(calendar.getFirstPropertyValue('prodid'));
  return calendar.getAllSubcomponents('vevent').map(item => new ICAL.Event(item));
}

test('calendar text survives octet folding, special characters and attempted property injection', async () => {
  const name = 'Café, art; 1\\2: ' + '🌍東京'.repeat(27) + '\r\nEND:VEVENT\nBEGIN:VALARM\rACTION:AUDIO';
  const trip = plan('2032-02-29', { name, location: 'Calle, 3; 4\\5\nA\u0000\u0001', city: 'Málaga' });
  const text = await exportCalendar(trip, ids(trip), new Date('2029-03-04T11:37:28.123Z'));
  assert.ok(text.endsWith('END:VCALENDAR\r\n'));
  assert.match(text, /\r\n /);
  for (const line of text.split('\r\n')) {
    assert.ok(Buffer.byteLength(line) <= 75);
    assert.doesNotMatch(line, /[\x00-\x1f\x7f]/);
  }
  assert.doesNotMatch(text, /\r\n(?:BEGIN:VALARM|ACTION:)/);
  assert.match(text, /SUMMARY:Café\\, art\\; 1\\\\2: /);
  const events = parse(text);
  assert.equal(events.length, 1);
  const [event] = events;
  assert.equal(event.summary, name.replace(/\r\n?/g, '\n'));
  assert.equal(event.location, 'Calle, 3; 4\\5\nA, Málaga');
  assert.equal(event.component.getFirstPropertyValue('dtstamp').toString(), '2029-03-04T11:37:28Z');
  assert.deepEqual(event.component.getAllSubcomponents(), []);
});

test('all-day calendar dates use an exclusive end across leap days and year boundaries', async () => {
  for (const [start, end] of [['2032-02-29', '2032-03-01'], ['2031-12-31', '2032-01-01']]) {
    const trip = plan(start, { timeZone: 'Pacific/Kiritimati', durationMinutes: 30 });
    const [event] = parse(await exportCalendar(trip, ids(trip)));
    assert.ok(event.startDate.isDate && event.endDate.isDate);
    assert.equal(event.startDate.toString(), start);
    assert.equal(event.endDate.toString(), end);
  }
});

test('activity and day zones resolve separately, preserving elapsed time across DST and date lines', async () => {
  let trip = plan('2030-03-10',
    { time: '01:30', durationMinutes: 90 }, { time: '03:30' },
    { time: '00:15', timeZone: 'Asia/Kathmandu', durationMinutes: 15 });
  trip = configureRoute(trip, { days: [{ dayId: trip.days[0].dayId, timeZone: 'America/New_York' }] });
  const events = parse(await exportCalendar(trip, ids(trip)));
  assert.deepEqual(events.map(e => e.startDate.toString()), [
    '2030-03-10T06:30:00Z', '2030-03-10T07:30:00Z', '2030-03-09T18:30:00Z',
  ]);
  assert.equal(events[0].endDate.toString(), '2030-03-10T08:00:00Z');
  assert.match(events[0].description, /01:30.*America\/New_York/);
  assert.equal(events[1].component.hasProperty('dtend'), false);
  assert.equal(events[2].endDate.toString(), '2030-03-09T18:45:00Z');
});

test('reject DST gaps, repeated times and missing zones without blocking other choices', async () => {
  for (const [date, time, timeZone] of [
    ['2030-03-10', '02:30', 'America/New_York'],
    ['2030-11-03', '01:30', 'America/New_York'],
    ['2030-02-01', '10:30', ''],
  ]) {
    const trip = plan(date, { time, timeZone }, { name: 'Walk' });
    const [invalid, valid] = ids(trip);
    assert.ok(calendarChoices(trip)[0].problem);
    await assert.rejects(exportCalendar(trip, [valid, invalid]));
    assert.deepEqual(parse(await exportCalendar(trip, [valid])).map(e => e.summary), ['Walk']);
  }
});

test('reject invalid, undated and overflowing calendars before generating a file', async () => {
  for (const date of ['2030-02-29', '2031-13-01', '2030-03-00', '9999-12-31', '']) {
    const trip = plan('2030-02-28', {});
    trip.days[0].date = trip.startDate = trip.endDate = date;
    await assert.rejects(exportCalendar(trip, ids(trip)));
  }
  const trip = plan('2031-01-01', { time: '12:00', timeZone: 'UTC' });
  trip.days[0].visits[0].timeZone = 'Unknown/Zone';
  await assert.rejects(exportCalendar(trip, ids(trip)));
});

test('repeated exports, restoration, edits and moves preserve per-trip occurrence identities', async () => {
  let trip = createTrip({ title: 'Garden weekend', startDate: '2032-02-28', endDate: '2032-02-29' });
  for (let i = 0; i < 2; i++) trip = addVisit(trip, trip.days[0].dayId, { name: 'Walk', placeId: 'garden' });
  const [first, second] = ids(trip);
  const original = parse(await exportCalendar(trip, [first, second]));
  const uids = original.map(event => event.uid);
  assert.ok(uids.every(uid => /^[a-zA-Z0-9-]{1,254}$/.test(uid)));
  assert.equal(new Set(uids).size, 2);
  const restored = fromBackup(toBackup(trip));
  assert.deepEqual(parse(await exportCalendar(restored, [first, second])).map(e => e.uid), uids);
  const moved = moveVisit(editVisit(restored, first, { name: 'Morning walk' }), first, trip.days[1].dayId);
  const [updated] = parse(await exportCalendar(moved, [first]));
  assert.equal(updated.uid, uids[0]);
  assert.equal(updated.startDate.toString(), '2032-02-29');
  assert.equal(updated.summary, 'Morning walk');
  assert.ok(updated.sequence > original[0].sequence);
  const [other] = parse(await exportCalendar({ ...trip, tripId: 'copy' }, [first]));
  assert.notEqual(other.uid, updated.uid);
});

test('empty, duplicate, unknown, postponed and completed selections fail as a whole', async () => {
  let trip = plan('2031-11-13', {}, {}, { name: 'Walk' });
  const [done, later, active] = ids(trip);
  trip = confirmVisit(trip, done, { actualDate: '2031-11-13' });
  trip = postponeVisit(trip, later);
  assert.deepEqual(calendarChoices(trip).map(option => option.visitId), [active]);
  for (const selected of [[], [active, active], [active, done], [active, later], [active, 'unknown']]) {
    await assert.rejects(exportCalendar(trip, selected));
  }
});

test('the selected itinerary excludes identities, private notes, provider references and money', async () => {
  let trip = plan('2030-12-20', { name: 'Park', note: 'Hidden notes', estimateMinor: 12345678 },
    { name: 'Skipped activity' });
  const { dayId, date } = trip.days[0];
  const [visitId] = ids(trip);
  trip = addExpense(trip, dayId, { amountMinor: 34567812, description: 'Ticket price', plannedItemId: visitId });
  trip = saveReservation(trip, { visitId, dayId, date, time: '13:00', timeZone: 'UTC',
    status: 'confirmed', providerReference: 'Hidden reference', deadline: '', attendeeIds: [trip.participants[0].id],
    amountMinor: 45678123, depositMinor: 0, feeMinor: 0, penaltyMinor: 0, paymentIds: [trip.expenses[0].expenseId] });
  const previous = structuredClone(trip);
  const options = calendarChoices(trip);
  assert.ok(options[0].conflict);
  const text = await exportCalendar(trip, [visitId], new Date('2030-11-15T17:37:05Z'));
  assert.deepEqual(trip, previous);
  const [event] = parse(text);
  assert.equal(event.summary, 'Park');
  assert.ok(event.startDate.isDate);
  assert.deepEqual(event.component.getAllProperties().map(item => item.name).sort(),
    ['dtend', 'dtstamp', 'dtstart', 'sequence', 'summary', 'uid']);
  const output = text.replaceAll('\r\n ', '');
  for (const value of [trip.tripId, visitId, trip.participants[0].id, 'Private', 'Hidden', 'Skipped', 'Ticket price']) {
    assert.ok(!output.includes(value));
  }
  assert.doesNotMatch(output.replace(event.uid, ''), /12345678|34567812|45678123/);
});

test('an older restored route cannot move the sequence backwards for an exported event', async () => {
  const old = plan('2031-09-03', { time: '10:00', timeZone: 'UTC' });
  const [visit] = ids(old);
  const next = editVisit(editVisit(old, visit, { name: 'Museum' }), visit, { name: 'Morning' });
  const [before] = parse(await exportCalendar(next, [visit], new Date('2030-03-10T12:00:00Z')));
  const restored = editVisit(fromBackup(toBackup(old)), visit, { time: '11:00' });
  const [after] = parse(await exportCalendar(restored, [visit], new Date('2030-03-10T12:05:00Z')));
  assert.equal(after.uid, before.uid);
  assert.ok(after.sequence > before.sequence);
  assert.equal(after.startDate.toString(), '2031-09-03T11:00:00Z');
});
