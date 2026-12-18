import { planner } from '../src/i18n/planner.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  archiveScenario, categoryLabels, compareScenarios, duplicateScenario, emptyScenarios, scenarioTrip, upsertScenario, validateScenarios,
} from '../src/domain/scenarios.mjs';
import { forecast } from '../src/domain/forecast.mjs';
import { tripLegs } from '../src/domain/routes.mjs';
import { datedCopy } from '../src/domain/ideas.mjs';
import { createTrip, fromBackup, toBackup } from '../src/domain/trips.mjs';

const idea = createTrip({ title: 'Flexible', currency: 'USD', budgetMinor: 100000 });
const costs = { flights: 30000, accommodation: 35000, meals: 10000, localTransport: 5000, activities: 5000 };
const input = {
  name: 'Seaside', destination: 'Harbor', window: 'Spring', startDate: '', days: 2, people: 2, pace: 'Easy',
  travelMinutes: 120, currency: 'USD', budgetMinor: 100000, costs, bufferMinor: 0, packageMinor: null, conversion: null,
  stops: [{ day: 1, name: 'Pier', mode: '' }, { day: 1, name: 'Gallery', mode: 'walking' }],
};
const start = () => upsertScenario(emptyScenarios(idea.tripId), input);
const pair = patch => upsertScenario(start(), { ...input, name: 'Hill', ...patch });

test('scenarios compare whole-party estimates exactly, display differences and preserve unknowns', () => {
  const list = pair({ costs: { ...costs, flights: 37000 }, pace: 'Fast' });
  const result = compareScenarios(list, 'USD');
  assert.deepEqual(result.rows.map(row => row.remainingMinor), [15000, 8000]);
  assert.deepEqual(result.rows.map(row => row.rank), [1, 2]);
  assert.ok(result.differences.includes('flights'));
  assert.ok(result.differences.includes('pace'));
  assert.ok(!result.differences.includes('people'));
  const partial = compareScenarios(pair({ costs: { ...costs, activities: null } }));
  assert.equal(partial.rows[1].knownMinor, 80000);
  assert.equal(partial.rows[1].remainingMinor, null);
  assert.deepEqual(partial.rows[1].missing, ['activities']);
  assert.ok(partial.rows.every(row => row.rank === null));
  assert.ok(compareScenarios(pair({ people: 1 })).rows.every(row => row.rank === null));
  assert.deepEqual(idea.expenses, []);
});

test('dated exchange quotes use major units and round only the final converted total', () => {
  const foreign = { currency: 'JPY', budgetMinor: 130000 };
  assert.ok(compareScenarios(pair(foreign), 'USD').rows.every(row => row.rank === null));
  const conversion = { currency: 'USD', rate: '0.0065', date: '2022-03-01' };
  const report = compareScenarios(pair({ ...foreign, conversion }), 'USD');
  assert.equal(report.rows[1].convertedMinor, 55250);
  assert.equal(report.rows[1].rank, 1);
  assert.equal(report.rows[0].rank, 2);
  for (const patch of [{ rate: '0' }, { rate: '-2' }, { date: '' }, { date: '2021-02-29' }, { currency: 'JPY' }]) {
    assert.throws(() => pair({ ...foreign, conversion: { ...conversion, ...patch } }));
  }
});

test('editing a duplicate creates a fresh revision, preserving the original route and dates', () => {
  const original = start();
  const first = original.scenarios[0];
  const copies = duplicateScenario(original, first.scenarioId);
  const second = copies.scenarios[1];
  assert.notEqual(second.scenarioId, first.scenarioId);
  assert.notEqual(second.revisionId, first.revisionId);
  assert.notEqual(second.stops, first.stops);
  const changed = upsertScenario(copies, { ...input, name: 'Later', startDate: '2031-04-01',
    stops: [{ day: 2, name: 'Park', mode: '' }] }, second.scenarioId);
  assert.deepEqual(changed.scenarios[0], first);
  assert.notEqual(changed.scenarios[1].revisionId, second.revisionId);
  const comparison = compareScenarios(changed);
  assert.ok(comparison.differences.includes('startDate'));
  assert.ok(comparison.differences.includes('stops'));
  const archived = archiveScenario(changed, first.scenarioId, true);
  assert.equal(compareScenarios(archived).rows.length, 1);
  assert.throws(() => scenarioTrip(archived.scenarios[0]));
  assert.deepEqual(archiveScenario(archived, first.scenarioId, false), changed);
});

test('promotion carries the selected route, party and group forecast only once, even after assigning dates', async () => {
  const scenario = start().scenarios[0];
  const trip = scenarioTrip(scenario);
  const { scenarioId, revisionId } = scenario;
  assert.deepEqual(trip.selectedScenario, { scenarioId, revisionId });
  assert.deepEqual(trip.participants.map(person => person.name), ['Traveler 1', 'Traveler 2']);
  assert.deepEqual(trip.days[0].visits.map(visit => visit.name), ['Pier', 'Gallery']);
  assert.equal(trip.days.length, 2);
  const dated = await datedCopy(trip, { startDate: '2032-02-28' });
  assert.equal(dated.days[1].date, '2032-02-29');
  for (const copy of [trip, dated, fromBackup(toBackup(trip))]) {
    assert.deepEqual(copy.selectedScenario, { scenarioId, revisionId });
    assert.deepEqual(copy.expenses, []);
    assert.equal(copy.reservations, undefined);
    const report = forecast(copy, { legs: tripLegs(copy) });
    assert.equal(report.paidMinor, 0);
    assert.equal(report.committedMinor, 0);
    assert.equal(report.projectedRemainingMinor, 15000);
  }
  assert.notEqual(scenarioTrip(scenario).tripId, trip.tripId);
  assert.notEqual(scenarioTrip(scenario).days[0].visits[0].visitId, trip.days[0].visits[0].visitId);
  assert.throws(() => scenarioTrip({ ...scenario, permissions: [] }));
  const invalid = structuredClone(trip);
  invalid.selectedScenario.unexpected = true;
  assert.throws(() => toBackup(invalid));
});

test('a standalone total keeps a missing breakdown visible and cannot be charged twice', () => {
  const blank = Object.fromEntries(Object.keys(costs).map(key => [key, null]));
  const list = pair({ packageMinor: 90000, costs: blank, bufferMinor: 2000 });
  const row = compareScenarios(list).rows[1];
  assert.equal(row.remainingMinor, 8000);
  assert.equal(row.missing.length, 5);
  const trip = scenarioTrip(list.scenarios[1]);
  assert.equal(forecast(trip, { legs: tripLegs(trip) }).projectedRemainingMinor, 8000);
  for (const patch of [
    { packageMinor: 10 }, { days: 0 }, { people: -1 }, { people: 1.2 }, { startDate: 'invalid' },
    { costs: { ...costs, flights: Number.MAX_SAFE_INTEGER } }, { costs: { ...costs, accommodation: -1 } },
    { stops: [{ day: 3, mode: '', name: 'Elsewhere' }] }, { expenses: [] },
  ]) assert.throws(() => pair(patch));
  const corrupted = structuredClone(list);
  corrupted.scenarios[0].stops[0].providerReference = 'private';
  assert.throws(() => validateScenarios(corrupted));
});

test('promotion retains pace and travel time without inventing missing costs', () => {
  const partial = pair({ costs: { ...costs, activities: null, localTransport: null } });
  const trip = scenarioTrip(partial.scenarios[1]);
  assert.match(trip.planning.notes, /Easy/);
  assert.match(trip.planning.notes, /120 min/);
  assert.equal(trip.days[0].visits[0].estimateMinor, null);
  assert.equal(tripLegs(trip)[0].estimateMinor, null);
  assert.equal(forecast(trip, { legs: tripLegs(trip) }).projectedRemainingMinor, null);
});

test('scenario promotion and duplication only translate generated names, never the source data', () => {
  const list = upsertScenario(emptyScenarios(idea.tripId), { ...input,
    name: 'Meals', destination: 'Flights', pace: 'Accommodation', window: 'Activities', travelMinutes: 0,
    stops: [{ day: 1, name: 'Complete package', mode: '' }],
  });
  const before = structuredClone(list);
  const source = list.scenarios[0];
  const translate = label => planner[label] ?? label;
  const trip = scenarioTrip(source, translate);
  assert.equal(trip.title, 'Meals');
  assert.deepEqual(trip.destinations, ['Flights']);
  assert.equal(trip.days[0].visits[0].name, 'Complete package');
  assert.equal(trip.planning.timeWindow, 'Activities');
  const guidance = 'Group estimates start on day one. Reduce the group estimate before pricing a covered stop or transfer separately.';
  assert.equal(trip.planning.notes, [
    planner['Planned pace · '] + 'Accommodation', planner['Estimated travel time · '] + '0 min', planner[guidance],
  ].join('\n'));
  assert.deepEqual(trip.forecastSettings.items.map(item => item.label),
    Object.values(categoryLabels).map(label => planner[label]));
  assert.deepEqual(trip.forecastSettings.items.map(item => item.estimateMinor), Object.values(costs));
  assert.deepEqual(trip.participants.map(person => person.name), [1, 2].map(n => planner['Traveler '] + n));
  assert.equal(duplicateScenario(list, source.scenarioId, translate).scenarios[1].name, 'Meals' + planner[' (copy)']);
  assert.deepEqual(list, before);
  const manual = structuredClone(trip);
  manual.forecastSettings.items[0].label = 'Flights';
  assert.deepEqual(fromBackup(toBackup(manual)), manual);
});
