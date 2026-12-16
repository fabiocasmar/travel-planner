import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, readFileSync } from 'node:fs';
import { sample } from './client-fixture.mjs';
import { copyTemplate } from '../src/domain/copy-template.mjs';
import { stopRules } from '../src/domain/routes.mjs';
import { fromBackup, toBackup } from '../src/domain/trips.mjs';
import { editVisit, upcomingVisits } from '../src/domain/visits.mjs';
import { createMemoryTripStorage } from '../src/storage/trips.mjs';

const choices = { startDate: '2032-02-28', destination: 'Bay', participants: ['A', 'B'] };

test('a copy assigns local calendar days, preserves meal flags and keeps fictional prices out of actuals', () => {
  const template = structuredClone(sample);
  template.days.push({ offset: 1, area: 'Gardens', stops: [] });
  const trip = copyTemplate(template, { ...choices, title: 'Weekend' });
  assert.equal(trip.title, 'Weekend');
  assert.equal(trip.currency, 'JPY');
  assert.equal(trip.budgetMinor, null);
  assert.deepEqual(trip.destinations, ['Bay']);
  assert.deepEqual(trip.participants.map(person => person.name), ['A', 'B']);
  assert.deepEqual(trip.days.map(day => day.date), ['2032-02-28', '2032-02-29']);
  assert.deepEqual(trip.days[1].visits, []);
  assert.deepEqual(trip.days[0].visits.map(v => [v.name, v.estimateMinor, stopRules(trip, v.visitId).meal]),
    [['Harbor', 50, false], ['Snack', 0, true]]);
  assert.equal(trip.days[0].visits[0].city, 'Bay');
  assert.ok(trip.days[0].visits.every(v => !v.note && !v.fixed && !v.time));
  assert.deepEqual(trip.expenses, []);
  assert.equal(trip.visitFacts, undefined);
  assert.equal(trip.routeUndo, undefined);
  assert.deepEqual(fromBackup(toBackup(trip)), trip);
});

test('repeated copies always get fresh IDs and edits and deletion leave all other data alone', async () => {
  const storage = createMemoryTripStorage();
  const original = structuredClone(sample);
  const a = await storage.saveTrip(copyTemplate(sample, choices));
  const b = await storage.saveTrip(copyTemplate(sample, { startDate: '2033-04-01' }));
  const ids = trip => [
    trip.tripId, trip.currentVersionId, ...trip.participants.map(person => person.id),
    ...trip.days.flatMap(day => [day.dayId, ...day.visits.flatMap(visit => [visit.visitId, visit.placeId])]),
  ];
  const all = [...ids(a), ...ids(b)];
  assert.equal(new Set(all).size, all.length);
  assert.equal(b.participants.length, 1);
  assert.equal(b.participants[0].name, '');
  assert.deepEqual(b.destinations, []);
  const updated = editVisit(a, a.days[0].visits[0].visitId, { name: 'Another stop' });
  const edited = await storage.saveTrip(updated, a.revision);
  await storage.deleteTrip(edited.tripId, edited.revision);
  assert.deepEqual(await storage.listTrips(), [b]);
  assert.deepEqual(sample, original);
});

test('a template cannot supply travelers, actuals, contact details, documents or completion status', () => {
  for (const key of ['participants', 'expenses', 'payments', 'note', 'confirmation', 'documents', 'email', 'visitFacts']) {
    for (const target of [input => input, input => input.days[0], input => input.days[0].stops[0]]) {
      const input = structuredClone(sample);
      target(input)[key] = 'ignored';
      assert.throws(() => copyTemplate(input, choices), TypeError);
    }
  }
  for (const name of [
    ['tester', 'example.invalid'].join('@'), ['Confirmation', 'TEST777'].join(': '), ['PNR', 'TEST777'].join(' '), '+1 (555) 010-1000',
  ]) {
    const input = structuredClone(sample);
    input.days[0].stops[0].name = name;
    assert.throws(() => copyTemplate(input, choices), TypeError);
    assert.throws(() => copyTemplate({ ...sample, title: name }, { ...choices, title: name }), TypeError);
  }
  assert.throws(() => copyTemplate(sample, { startDate: '2031-02-29' }));
  const copy = copyTemplate(sample, { ...choices, expenses: [{}], notes: 'Hidden' });
  assert.deepEqual(copy.expenses, []);
  assert.doesNotMatch(JSON.stringify(copy), /Hidden/);
});

const example = new URL('../examples/new-york/template.json', import.meta.url);
test('the optional example creates three ordered days with a meal each and zero payments', {
  skip: !existsSync(example),
}, () => {
  const template = JSON.parse(readFileSync(example, 'utf8'));
  const trip = copyTemplate(template, { startDate: '2030-12-31' });
  assert.equal(trip.currency, 'USD');
  assert.equal(trip.endDate, '2031-01-02');
  assert.deepEqual(trip.expenses, []);
  assert.deepEqual(trip.days.map(day => day.visits.reduce((sum, visit) => sum + visit.estimateMinor, 0)),
    [9200, 3800, 5200]);
  for (const day of trip.days) {
    const upcoming = upcomingVisits(trip, day);
    assert.deepEqual(upcoming.map(v => v.name), template.days[day.offset].stops.map(s => s.name));
    assert.equal(upcoming.filter(visit => stopRules(trip, visit.visitId).meal).length, 1);
  }
});
