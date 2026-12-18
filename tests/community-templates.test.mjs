import assert from 'node:assert/strict';
import test from 'node:test';
import { addExpense, addVisit, createTrip, toBackup } from '../src/domain/trips.mjs';
import { mergeData } from '../src/domain/route-data.mjs';
import * as templates from '../src/domain/copy-template.mjs';
import { validateTemplate } from '../src/domain/template.mjs';
import { readTemplate } from '../src/integrations/templates.mjs';
import { sample } from './client-fixture.mjs';

const credit = 'Walking group';
const community = {
  schemaVersion: 3, kind: 'itinerary-template', title: 'Coast walks', attribution: credit,
  days: [
    { offset: 0, stops: [{ kind: 'meal', name: 'Café', city: 'Port' }] },
    { offset: 1, stops: [{ kind: 'visit', name: 'West hill', city: '' }] },
  ],
};
const file = input => new Blob([typeof input === 'string' ? input : JSON.stringify(input)]);
const read = input => readTemplate(file(input));
const startDate = '2032-02-28';

test('version 3 imports only scheduled public fields and starts fresh on every copy', async () => {
  const source = await read(community);
  assert.deepEqual(validateTemplate(source), community);
  const a = templates.copyTemplate(source, { startDate, participants: ['One'], destination: 'Village' });
  const b = templates.copyTemplate(source, { startDate });
  const ids = trip => [trip.tripId, trip.currentVersionId, ...trip.participants.map(person => person.id),
    ...trip.days.flatMap(day => [day.dayId, ...day.visits.flatMap(visit => [visit.visitId, visit.placeId])])];
  const both = [...ids(a), ...ids(b)];
  assert.equal(new Set(both).size, both.length);
  assert.deepEqual(a.days.map(day => day.date), [startDate, '2032-02-29']);
  assert.deepEqual(a.days.flatMap(day => day.visits.map(stop => [stop.name, stop.city, stop.location, stop.note, stop.estimateMinor])),
    [['Café', 'Port', '', '', null], ['West hill', 'Village', '', '', null]]);
  assert.equal(a.title, community.title);
  assert.deepEqual(a.expenses, []);
  assert.deepEqual(a.participants.map(item => item.name), ['One']);
  assert.equal(a.routeData.stops[0].meal, true);
  assert.ok(!JSON.stringify(toBackup(a)).includes(credit));
  assert.deepEqual(source, community);
  for (const bad of ['', '2031-02-29', '2032-04-31', '2032-10-4', '9999-12-31']) {
    assert.throws(() => templates.copyTemplate(source, { startDate: bad }));
  }
});

test('unknown versions, private fields, hidden records and duplicate identities never reach preview', async () => {
  for (const edit of [
    value => { value.schemaVersion = 4; }, value => { delete value.attribution; }, value => { value.attribution = ''; },
    value => { value.attribution = 'x'.repeat(101); }, value => { value.title = 'x'.repeat(151); },
    value => { value.days[0].stops[0].city = 'x'.repeat(151); },
    value => { value.days[0].stops[0].name = 'x'.repeat(201); },
    value => { value.days[0].stops[0].kind = 'booking'; },
    value => { value.days[1].offset = 0; }, value => { value.days = []; },
    value => { for (const day of value.days) day.stops = []; },
    value => { for (const day of value.days) day.stops[0].visitId = 'reused'; },
    value => { for (const day of value.days) day.dayId = 'reused'; },
    value => { value.days[0].date = '2033-02-29'; },
    value => { value.days[0].stops[0].estimateMinor = 2; },
  ]) {
    const bad = structuredClone(community);
    edit(bad);
    await assert.rejects(read(bad), TypeError);
  }
  for (const key of ['id', 'tripId', 'grants', 'access', 'travelers', 'reservations', 'notes', 'actuals', 'permissions', 'payments', 'private']) {
    for (const target of [input => input, input => input.days[0], input => input.days[0].stops[0]]) {
      const bad = structuredClone(community);
      target(bad)[key] = 'Hidden';
      await assert.rejects(read(bad), TypeError);
    }
  }
  const duplicate = JSON.stringify(sample).replace('"title":', '"ti\\u0074le":"Hidden","title":');
  await assert.rejects(read(duplicate), TypeError);
  await assert.rejects(read(' '.repeat(1024 * 1024 + 1)), RangeError);
});

test('all versions screen public labels before display, including credit, topic, area, city and meal names', async () => {
  const legacy = { schemaVersion: 2, kind: community.kind, title: 'Saved itinerary', days: community.days };
  const cases = [
    [sample, v => v], [sample, v => v.days[0], 'area'], [sample, v => v.days[0].stops[0], 'name'],
    [legacy, v => v.days[0].stops[0], 'city'], [community, v => v, 'attribution'],
    [community, v => v], [community, v => v.days[0].stops[0], 'name'], [community, v => v.days[0].stops[0], 'city'],
  ];
  for (const text of [
    ['owner', 'example.invalid'].join('@'), 'person＠example.invalid', 'Name\u202eHidden', 'Name\u200bHidden',
    'https://example.invalid', 'mailto:visitor', 'Tel: 555 0101', '123 456 7890', '２０３５-０２-２８',
    ['Booking code', 'TEST999'].join(': '), ['Reservation ref', 'TEST1234'].join(' '), 'Line\nTwo',
    'javascript:alert(1)', 'example.invalid/path',
  ]) {
    for (const [fixture, target, field = 'title'] of cases) {
      const bad = structuredClone(fixture);
      target(bad)[field] = text;
      await assert.rejects(read(bad), TypeError);
    }
  }
  const literal = '<i>Community stop</i>';
  assert.equal((await read({ ...sample, title: literal })).title, literal);
});

test('export omits identity, prices, dates, precise places and private fields, and flags unsafe labels for review', () => {
  let trip = createTrip({ title: 'Private title', participants: ['Traveler One'], currency: 'EUR',
    startDate, endDate: '2032-02-29', destinations: ['Private address'] });
  const { dayId } = trip.days[0];
  trip = addVisit(trip, dayId, { name: 'Café', location: 'Private location', city: 'Port', note: 'Private note',
    estimateMinor: 9198, time: '12:30', timeZone: 'UTC' });
  trip = addVisit(trip, dayId, { name: 'Meet Traveler One', city: 'Public town' });
  trip = addVisit(trip, dayId, { name: 'Walk', city: ['owner', 'example.invalid'].join('@') });
  trip = addExpense(trip, dayId, { description: 'Private charge', amountMinor: 1808 });
  trip.routeData = mergeData(undefined, { stops: [{ visitId: trip.days[0].visits[0].visitId, meal: true }] });
  const original = structuredClone(trip);
  const draft = templates.templateDraft(trip);
  assert.equal(draft.days[0].stops[1].name, '');
  assert.equal(draft.days[0].stops[2].city, '');
  assert.doesNotMatch(JSON.stringify(draft), /Private|Traveler One|@|9198|1808|2032-|UTC|12:30|visitId|tripId/);
  const rows = draft.days[0].stops;
  const input = { title: 'Walks', attribution: credit, days: [[rows[0], null, { ...rows[2], name: 'Dunes' }], []] };
  const exported = templates.communityTemplate(trip, input);
  assert.deepEqual(exported, { schemaVersion: 3, kind: community.kind, title: 'Walks', attribution: credit,
    days: [{ offset: 0, stops: [{ kind: 'meal', name: 'Café', city: 'Port' }, { kind: 'visit', name: 'Dunes', city: '' }] },
      { offset: 1, stops: [] }] });
  assert.throws(() => templates.communityTemplate(trip, { ...input, attribution: 'Traveler One' }), TypeError);
  assert.throws(() => templates.communityTemplate(trip, { ...input, title: 'Private title' }), TypeError);
  assert.throws(() => templates.communityTemplate(trip, { ...input, days: [[null, null, null], []] }), TypeError);
  assert.deepEqual(trip, original);
});

test('known booking and note text are cleared even inside a label, while a short traveler name cannot hide an unrelated word', () => {
  let trip = createTrip({ title: 'Group', participants: ['Al'], relativeDays: 1 });
  const day = trip.days[0].dayId;
  trip = addVisit(trip, day, { name: 'Palace', note: 'Secret meeting' });
  trip = addVisit(trip, day, { name: 'Hotel entry ABCDEF' });
  trip = addVisit(trip, day, { name: 'Private walk · Secret meeting' });
  trip = addVisit(trip, day, { name: 'Meet Al' });
  const data = templates.templateDraft({ ...trip, reservations: [{ providerReference: 'ABCDEF' }] });
  assert.deepEqual(data.days[0].stops.map(row => row.name), ['Palace', '', '', '']);
  assert.ok(data.redacted);
});

test('a template cannot conceal dates, street addresses, private paths or contact fragments as public text', async () => {
  for (const text of ['42 Example Street', '200 East Gate Rd', 'Calle Mayor 8', '01/02/34',
    ['user', 'laptop'].join('@'), ['file', ':///notes'].join(''), 'Room #431', 'PNR ABCDEF', 'Address: hidden']) {
    await assert.rejects(read({ ...community, title: text }), TypeError);
  }
  const malformed = Buffer.from(JSON.stringify(community));
  malformed[malformed.indexOf('Coast walks')] = 0xff;
  await assert.rejects(readTemplate(new Blob([malformed])), TypeError);
});

test('an ordinary trip title and short note never permanently block a reviewed public city or stop', async () => {
  const { placeTemplate } = await import('../src/domain/wrap-up.mjs');
  let trip = createTrip({ destinations: ['East Bay'], relativeDays: 1 });
  trip = addVisit(trip, trip.days[0].dayId, { name: 'Market lunch', city: 'East Bay', note: 'lunch' });
  assert.equal(trip.title, 'East Bay');
  const expected = [{ name: 'Market lunch', city: 'East Bay', kind: 'visit' }];
  assert.deepEqual(templates.templateDraft(trip).days[0].stops, expected);
  assert.deepEqual(placeTemplate(trip).days[0].stops, expected);
  const reviewed = templates.communityTemplate(trip,
    { title: 'East Bay', attribution: 'Walking club', days: [expected] }, { reviewed: true });
  assert.deepEqual(reviewed.days[0].stops, expected);
});

test('draft hints can be re-entered after review while known people and booking references remain blocked', async () => {
  const { placeTemplate } = await import('../src/domain/wrap-up.mjs');
  let trip = createTrip({ title: 'Morning walks', participants: ['Traveler One'], relativeDays: 1 });
  trip = addVisit(trip, trip.days[0].dayId, { name: 'Picnic at the gardens', city: 'Port', note: 'The gardens' });
  assert.equal(templates.templateDraft(trip).days[0].stops[0].name, '');
  assert.equal(placeTemplate(trip).days[0].stops[0].name, 'Picnic at the gardens');
  const input = { title: 'Morning walks', attribution: 'Walking club', days: [[{ name: 'Picnic at the gardens', city: 'Port' }]] };
  assert.equal(templates.communityTemplate(trip, input, { reviewed: true }).days[0].stops[0].name, 'Picnic at the gardens');
  const guarded = { ...trip, reservations: [{ providerReference: 'ABCDEF' }] };
  for (const value of ['Traveler One', 'Guest ABCDEF', ['guest', 'example.invalid'].join('@')]) {
    const unsafe = { ...input, days: [[{ name: value, city: 'Port' }]] };
    assert.throws(() => templates.communityTemplate(guarded, unsafe, { reviewed: true }));
    const privateLabels = structuredClone(guarded);
    privateLabels.days[0].visits[0].name = value;
    assert.throws(() => placeTemplate(privateLabels));
  }
});

test('a blank or padded city imports consistently with its preview and destination across both place formats', async () => {
  for (const version of [2, 3]) {
    const raw = structuredClone(community);
    if (version === 2) {
      raw.schemaVersion = 2;
      raw.title = 'Saved itinerary';
      delete raw.attribution;
    }
    raw.days[0].stops[0].city = '  Port  ';
    raw.days[1].stops[0].city = '  \u00a0 ';
    const parsed = await read(raw);
    for (const input of [raw, parsed]) {
      const trip = templates.copyTemplate(input, { destination: '  Island  ', startDate });
      assert.deepEqual(trip.days.map(day => day.visits[0].city), ['Port', 'Island']);
      assert.equal(templates.copyTemplate(input, { startDate }).days[1].visits[0].city, '');
    }
    assert.deepEqual(parsed.days.map(day => day.stops[0].city), ['Port', '']);
    assert.equal(raw.days[0].stops[0].city, '  Port  ');
  }
});

test('joiners and discretionary hyphens survive both public place exports without hiding private details', async () => {
  const { placeTemplate } = await import('../src/domain/wrap-up.mjs');
  const expected = [
    { name: "Kids' café 👨‍👩‍👧", city: 'کتاب\u200cفروشی', kind: 'visit' },
    { name: 'کتاب\u200cفروشی مرکزی', city: 'North\u00adport', kind: 'visit' },
  ];
  let trip = createTrip({ title: 'Weekend', participants: ['Traveler One'], relativeDays: 1 });
  for (const { name, city } of expected) trip = addVisit(trip, trip.days[0].dayId, { name, city });
  assert.deepEqual(templates.templateDraft(trip).days[0].stops, expected);
  const reviewed = templates.communityTemplate(trip,
    { title: 'Family walks', attribution: 'Walking club', days: [expected] }, { reviewed: true });
  for (const source of [placeTemplate(trip), reviewed]) {
    const parsed = await read(source);
    assert.deepEqual(parsed.days[0].stops, expected);
    const copy = templates.copyTemplate(parsed, { startDate });
    assert.deepEqual(copy.days[0].visits.map(({ name, city }) => [name, city]), expected.map(s => [s.name, s.city]));
  }
  for (const title of ['\u200c', '\u200d', '\u00ad', 'Name\u202eHidden', 'Name\u200bHidden',
    'book\u200ding: ABC123', 'pass\u200cword=secret', 'h\u00adttps://example', 'examp\u200cle.invalid']) {
    await assert.rejects(read({ ...community, title }), TypeError);
  }
  for (const name of ['Trav\u200deler One', 'Trave\u00adler One', 'Travel\u200cer One']) {
    const changed = structuredClone(trip);
    changed.days[0].visits[0].name = name;
    assert.throws(() => placeTemplate(changed));
  }
});

test('export errors identify the exact rejected label without repeating its contents', () => {
  let trip = createTrip({ title: 'Private walk', participants: ['Traveler One'], relativeDays: 3 });
  for (const name of ['Lighthouse', 'Pier']) trip = addVisit(trip, trip.days[2].dayId, { name });
  const input = () => ({ title: ' Public walk ', attribution: ' Club ', days: [[], [], [
    { name: 'Pier', city: '' }, { name: ' Light ', city: '   ' },
  ]] });
  const publish = data => templates.communityTemplate(trip, data, { reviewed: true });
  const blank = 'Enter a public label with visible text.';
  const privacy = 'Remove contact, link or booking details before exporting.';
  const personal = 'Remove personal names or private text before exporting.';
  for (const [field, value, expected] of [
    ['title', '   ', blank], ['attribution', '\u00a0', blank], ['name', '\u200d', blank],
    ['city', 'Room #4', privacy], ['name', 'Room #4', privacy], ['attribution', 'example.invalid', privacy],
    ['title', 'Meet Traveler One', personal], ['city', 'Traveler One', personal], ['name', 'Traveler One', personal],
    ['title', 'x'.repeat(151), 'Shorten this public label before exporting.'],
  ]) {
    const data = input();
    const nested = field === 'city' || field === 'name';
    if (nested) data.days[2][0] = null;
    (nested ? data.days[2][1] : data)[field] = value;
    assert.throws(() => publish(data), error => {
      assert.ok(error instanceof TypeError);
      assert.equal(error.message, expected);
      assert.deepEqual(error.templateField, nested ? { field, offset: 2, index: 1 } : { field });
      assert.doesNotMatch(JSON.stringify(error), /Traveler One|Room|example[.]invalid|Private/);
      return true;
    });
  }
  const result = publish(input());
  assert.equal(result.title, 'Public walk');
  assert.equal(result.attribution, 'Club');
  assert.deepEqual(result.days[2].stops[1], { kind: 'visit', name: 'Light', city: '' });
  const excluded = input();
  excluded.days[2][1] = null;
  assert.equal(publish(excluded).days[2].stops.length, 1);
  assert.throws(() => validateTemplate({ ...community, title: 'Room #4' }), /before copying/);
});
