import test from 'node:test';
import assert from 'node:assert/strict';
import {
  approveEstimate, emptyScenarios, scenarioTrip, upsertScenario, validateScenarios,
} from '../src/domain/scenarios.mjs';
import {
  deleteMonitor, pauseMonitor, quoteReview, recordFailure, recordQuote, startMonitor,
} from '../src/domain/quotes.mjs';

const now = Date.parse('2030-03-01T12:00:00.000Z');
const input = {
  name: 'Break', destination: 'Hill', window: '', startDate: '2030-05-01', days: 3, people: 2, pace: '',
  travelMinutes: null, currency: 'USD', budgetMinor: 100000, stops: [], packageMinor: null, bufferMinor: 0, conversion: null,
  costs: { flights: 35000, accommodation: 50000, localTransport: 0, activities: 0, meals: 0 },
};
const quote = {
  offer: 'Nonstop morning service', source: 'Carrier fare sheet', currency: 'USD', totalMinor: 33000,
  startDate: '2030-05-01', endDate: '2030-05-03', people: 2, baggage: 'Cabin bag', roomType: '',
  taxes: 'included', cancellation: 'Nonrefundable', conditions: 'Economy',
  checkedAt: '2030-03-01T09:00:00.000Z', expiresAt: '2030-03-02T09:00:00.000Z',
};
const reduced = { ...quote, totalMinor: 30000, checkedAt: '2030-03-01T11:00:00.000Z' };
function setup(category = 'flights', changes = {}) {
  const original = upsertScenario(emptyScenarios('idea'), { ...input, ...changes });
  const list = startMonitor(original, original.scenarios[0].scenarioId, { category, label: 'Best offer', thresholdMinor: 31000 });
  return { list, id: list.monitors[0].monitorId };
}

test('a repeated comparable quote fires one threshold alert and cannot change estimates without approval', () => {
  const { list, id } = setup();
  const first = recordQuote(list, id, quote, now);
  const second = recordQuote(first, id, reduced, now);
  assert.deepEqual(recordQuote(second, id, reduced, now), second);
  const latest = recordQuote(second, id, { ...reduced, checkedAt: '2030-03-01T11:15:00.000Z' }, now);
  assert.equal(latest.monitors[0].alerts.length, 1);
  assert.equal(latest.monitors[0].quotes.length, 3);
  assert.equal(latest.scenarios[0].costs.flights, 35000);
  const review = quoteReview(latest, id, now);
  assert.equal(review.savingsMinor, 3000);
  assert.throws(() => approveEstimate(latest, review.approval, Date.parse(reduced.expiresAt)), /expired/i);
  assert.throws(() => approveEstimate(latest, quoteReview(second, id, now).approval, now));
  const approved = approveEstimate(latest, review.approval, now);
  assert.notEqual(approved.scenarios[0].revisionId, latest.scenarios[0].revisionId);
  assert.equal(approved.scenarios[0].costs.flights, 30000);
  assert.equal(approved.scenarios[0].costs.accommodation, 50000);
  assert.throws(() => approveEstimate(approved, review.approval, now));
  const promoted = scenarioTrip(approved.scenarios[0]);
  assert.deepEqual(promoted.expenses, []);
  assert.equal(promoted.reservations, undefined);
  assert.doesNotMatch(JSON.stringify(promoted), /Carrier fare sheet|Nonrefundable|monitors/);
});

test('mismatched, missing and expired terms block savings, alerts and estimate changes', () => {
  const { list, id } = setup();
  const first = recordQuote(list, id, quote, now);
  for (const changes of [
    { baggage: 'Checked bag' }, { offer: 'Different flight' }, { currency: 'EUR' }, { people: 1 },
    { taxes: 'excluded' }, { taxes: 'unknown' }, { cancellation: 'Full refund' }, { conditions: 'Premium' },
    { startDate: '2030-05-02' }, { totalMinor: null }, { source: '' }, { expiresAt: '' }, { cancellation: '' },
    { expiresAt: '2030-03-01T11:59:00.000Z' },
  ]) {
    const next = recordQuote(first, id, { ...reduced, ...changes }, now);
    const review = quoteReview(next, id, now);
    assert.ok(review.issues.length);
    assert.equal(review.savingsMinor, null);
    assert.equal(review.approval, null);
    assert.equal(next.monitors[0].alerts.length, 0);
  }
  const free = recordQuote(first, id, { ...reduced, totalMinor: 0 }, now);
  assert.equal(quoteReview(free, id, now).savingsMinor, quote.totalMinor);
});

test('failed checks preserve checked time, monitoring pauses and deletion removes local history', () => {
  const { list, id } = setup();
  const current = recordQuote(list, id, reduced, now);
  const failed = recordFailure(current, id, now);
  const report = quoteReview(failed, id, now);
  assert.equal(report.latest.checkedAt, reduced.checkedAt);
  assert.equal(report.approval, null);
  assert.deepEqual(recordQuote(failed, id, reduced, now), failed);
  const paused = pauseMonitor(failed, id, true);
  assert.throws(() => recordQuote(paused, id, quote, now));
  assert.throws(() => recordFailure(paused, id, now));
  const active = pauseMonitor(paused, id, false);
  const checkedAt = '2030-03-01T12:01:00.000Z';
  const refreshed = recordQuote(active, id, { ...reduced, checkedAt }, now + 60000);
  assert.equal(refreshed.monitors[0].failedAt, '');
  assert.equal(refreshed.monitors[0].alerts.length, 1);
  const removed = deleteMonitor(refreshed, id);
  assert.doesNotMatch(JSON.stringify(removed), /Carrier fare sheet|Best offer/);
  assert.deepEqual(removed.scenarios, list.scenarios);
});

test('stay comparisons require room terms, validate storage and cannot overwrite a package or changed dates', () => {
  const { list, id } = setup('accommodation');
  const stay = { ...quote, roomType: 'Double', baggage: '', offer: 'Harbor Inn' };
  const first = recordQuote(list, id, stay, now);
  const different = recordQuote(first, id, { ...stay, roomType: 'Suite', checkedAt: reduced.checkedAt }, now);
  assert.match(quoteReview(different, id, now).issues.join(' '), /room/i);
  const approval = quoteReview(first, id, now).approval;
  assert.equal(approveEstimate(first, approval, now).scenarios[0].costs.accommodation, stay.totalMinor);
  const changed = upsertScenario(first, { ...input, startDate: '2030-05-02' }, first.scenarios[0].scenarioId);
  assert.throws(() => approveEstimate(changed, approval, now));
  assert.equal(quoteReview(changed, id, now).approval, null);
  const blank = Object.fromEntries(Object.keys(input.costs).map(key => [key, null]));
  const packaged = upsertScenario(first, { ...input, packageMinor: 90000, costs: blank }, first.scenarios[0].scenarioId);
  assert.equal(quoteReview(packaged, id, now).approval, null);
  assert.deepEqual(validateScenarios(structuredClone(first)), first);
  for (const patch of [
    { totalMinor: -1 }, { totalMinor: 1.2 }, { payment: 'unsafe' }, { endDate: '2030-02-29' },
    { checkedAt: 'invalid' }, { checkedAt: '2030-03-01T17:00:00.000Z' }, { source: 'https://source.example.invalid/?personal=data' },
  ]) assert.throws(() => recordQuote(list, id, { ...stay, ...patch }, now));
  const invalid = structuredClone(first);
  invalid.monitors[0].scenarioId = 'missing';
  assert.throws(() => validateScenarios(invalid));
});
