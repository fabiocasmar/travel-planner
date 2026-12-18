import assert from 'node:assert/strict';
import test from 'node:test';
import { buildAlternative, comparePlans, planChoices } from '../src/domain/alternatives.mjs';
import { alternativesFixture, estimate } from './alternatives-fixture.mjs';
import { domainTranslator, domain } from '../src/i18n/domain.mjs';
import { archiveScenario, categoryLabels, upsertScenario } from '../src/domain/scenarios.mjs';
import { addVisit, createTrip } from '../src/domain/trips.mjs';
import { forecast, setForecastSettings } from '../src/domain/forecast.mjs';

test('compare whole itineraries with scenarios without treating absent prices, rates or days as zero', () => {
  const { first, second, list } = alternativesFixture();
  const [trip, scenario] = planChoices(first, list, { pace: 'Relaxed', accessibility: 'Private preference' });
  const [outline] = planChoices(second);
  const report = comparePlans([trip, outline, scenario]);
  assert.equal(report.currency, 'EUR');
  assert.equal(report.differentParties, true);
  assert.equal(report.missingRates, true);
  assert.deepEqual(report.rows.map(row => row.totalMinor), [2101, null, 24000]);
  assert.deepEqual(report.rows.map(row => row.averageMinor), [1051, null, 8000]);
  assert.deepEqual(report.rows.map(row => row.comparableMinor), [1051, null, null]);
  assert.deepEqual(report.rows.map(row => row.days), [2, 5, 3]);
  assert.deepEqual(report.rows.map(row => row.people), [2, 1, 3]);
  assert.deepEqual(report.rows.map(row => row.stops), [1, 0, 1]);
  assert.equal(report.rows[2].endDate, '2032-05-11');
  assert.equal(report.rows[2].pace, 'Easy');
  assert.ok(report.rows[1].empty);
  assert.equal(report.rows[0].empty, false);
  assert.ok(report.rows.every(row => !row.lowCost));
  assert.doesNotMatch(JSON.stringify(report), /Private/);
  assert.equal(planChoices(first, archiveScenario(list, list.scenarios[0].scenarioId, true)).length, 1);
});

test('saved-trip price gaps identify the stop and transport fare without copying private notes', () => {
  const { first, second } = alternativesFixture();
  const trip = addVisit(first, first.days[0].dayId, { name: 'Museum', note: 'Private note' });
  const [column] = planChoices(trip);
  assert.equal(column.missing, 2);
  assert.deepEqual(column.missingItems, ['Museum', { key: 'Transport fare' }]);
  assert.doesNotMatch(JSON.stringify(column), /Private/);
  assert.deepEqual(planChoices(second)[0].missingItems, [{ key: 'Itinerary' }]);
});

test('date-stamped conversions and incomplete prices remain distinct, including true zero', () => {
  const { first, second, list } = alternativesFixture();
  const rate = { currency: 'EUR', rate: '3.10', date: '2020-03-20' };
  const converted = upsertScenario(list, { ...estimate, conversion: rate }, list.scenarios[0].scenarioId);
  const report = comparePlans(planChoices(first, converted));
  assert.deepEqual(report.rows.map(row => row.comparableMinor), [1051, 2480]);
  assert.ok(report.rows[0].lowCost);
  assert.equal(report.rows[1].rate.date, rate.date);
  const partial = upsertScenario(list, { ...estimate, packageMinor: null }, list.scenarios[0].scenarioId);
  const [, choice] = planChoices(first, partial);
  assert.equal(choice.totalMinor, null);
  assert.equal(choice.knownMinor, 500);
  assert.equal(choice.missing, 5);
  assert.deepEqual(choice.missingCategories, ['flights', 'accommodation', 'meals', 'localTransport', 'activities']);
  const free = addVisit(second, second.days[0].dayId, { name: 'Hike', estimateMinor: 0 });
  assert.equal(planChoices(free)[0].averageMinor, 0);
});

test('branch only after checking every saved alternative, with new identities and no inherited costs or access', () => {
  const { first, second, list } = alternativesFixture();
  const before = JSON.stringify([first, second, list]);
  const plans = [...planChoices(first, list), ...planChoices(second)];
  const selection = { choices: plans.map(plan => plan.ref), winner: 0, title: 'New plan', copyId: crypto.randomUUID() };
  const sources = new Map([[first.tripId, { trip: first, list }], [second.tripId, { trip: second }]]);
  const copy = buildAlternative(selection, sources);
  assert.deepEqual(copy.expenses, []);
  assert.equal(copy.days[0].visits[0].name, 'Gallery');
  assert.notEqual(copy.days[0].visits[0].visitId, first.days[0].visits[0].visitId);
  assert.equal(copy.participants.length, 2);
  assert.equal(copy.tripId, selection.copyId);
  assert.equal(copy.title, 'New plan');
  assert.doesNotMatch(JSON.stringify(copy), /Private/);
  const chosen = buildAlternative({ ...selection, winner: 1 }, sources);
  assert.equal(chosen.days[0].visits[0].name, 'Seabirds');
  assert.equal(chosen.participants.length, 3);
  assert.equal(forecast(chosen).forecastMinor, 23500);
  assert.equal(chosen.selectedScenario, undefined);
  assert.deepEqual(chosen.expenses, []);
  assert.equal(JSON.stringify([first, second, list]), before);
  assert.throws(() => buildAlternative({ ...selection, winner: 3 }, sources));
  assert.throws(() => buildAlternative({ ...selection, choices: Array(5).fill(plans[0].ref) }, sources));
  assert.throws(() => buildAlternative({ ...selection, choices: [plans[0].ref, plans[0].ref] }, sources));
  assert.throws(() => buildAlternative({ ...selection, title: 'https://example.invalid/' }, sources));
  assert.throws(() => buildAlternative({ ...selection, copyId: first.tripId }, sources));
  sources.delete(second.tripId);
  assert.throws(() => buildAlternative(selection, sources), /changed/);
  sources.set(second.tripId, { trip: second });
  sources.get(first.tripId).list = { ...list, revision: crypto.randomUUID() };
  assert.throws(() => buildAlternative(selection, sources), /changed/);
});

test('a flexible winner keeps the chosen window without inheriting private itinerary notes', () => {
  const { first, second, list } = alternativesFixture();
  second.planning = { stage: 'Planning', archived: false, notes: 'Private itinerary notes', timeWindow: 'Autumn' };
  const flexible = upsertScenario(list, { ...estimate, startDate: '' }, list.scenarios[0].scenarioId);
  const choices = [...planChoices(first, flexible), ...planChoices(second)].map(item => item.ref);
  const sources = new Map([[first.tripId, { trip: first, list: flexible }], [second.tripId, { trip: second }]]);
  const make = winner => buildAlternative({ choices, winner, title: 'Flexible', copyId: crypto.randomUUID() }, sources);
  assert.equal(make(1).planning.timeWindow, 'Spring');
  assert.equal(make(1).days.length, 3);
  assert.equal(make(2).planning.timeWindow, 'Autumn');
  assert.doesNotMatch(JSON.stringify(make(2)), /Private/);
  second.planning.timeWindow = 'https://example.invalid/';
  assert.equal(make(2).planning.timeWindow, '');
});

test('an alternative translates only generated scenario labels and keeps literal stop names and amounts', () => {
  const { first, list } = alternativesFixture();
  const costs = { flights: 405, accommodation: 200, meals: 100, localTransport: 0, activities: 52 };
  const saved = upsertScenario(list, { ...estimate, name: 'Meals', destination: 'Flights',
    stops: [{ day: 1, name: 'Complete package', mode: '' }], packageMinor: null, costs }, list.scenarios[0].scenarioId);
  const before = structuredClone([first, saved]);
  const sources = new Map([[first.tripId, { trip: first, list: saved }]]);
  const choices = planChoices(first, saved).map(row => row.ref);
  const selection = { choices, winner: 1, title: 'Accommodation', copyId: crypto.randomUUID() };
  const copy = buildAlternative(selection, sources, domainTranslator('es'));
  assert.equal(copy.title, 'Accommodation');
  assert.deepEqual(copy.destinations, ['Flights']);
  assert.equal(copy.days[0].visits[0].name, 'Complete package');
  assert.deepEqual(copy.forecastSettings.items.map(item => item.label),
    Object.values(categoryLabels).map(label => domain[label]));
  assert.deepEqual(copy.forecastSettings.items.map(item => item.estimateMinor), Object.values(costs));
  assert.deepEqual(buildAlternative(selection, sources).forecastSettings.items.map(item => item.label),
    Object.values(categoryLabels));
  assert.deepEqual([first, saved], before);
});

test('a buffer on an empty dated plan still needs an itinerary and cannot win on price', () => {
  const base = createTrip({ title: 'Blank', startDate: '2037-10-02', endDate: '2037-10-03', currency: 'EUR' });
  const buffered = setForecastSettings(base, { bufferMinor: 1299 });
  const free = addVisit(base, base.days[0].dayId, { name: 'Walk', estimateMinor: 0 });
  const report = comparePlans([planChoices(buffered)[0], planChoices(free)[0]]);
  const [row, zero] = report.rows;
  assert.equal(row.empty, true);
  assert.equal(row.missing, 1);
  assert.deepEqual(row.missingItems, [{ key: 'Itinerary' }]);
  assert.equal(row.knownMinor, 1299);
  assert.equal(row.totalMinor, null);
  assert.equal(row.averageMinor, null);
  assert.equal(zero.totalMinor, 0);
  assert.deepEqual(zero.missingItems, []);
  assert.ok(report.rows.every(plan => !plan.lowCost));
});
