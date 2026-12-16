import test from 'node:test';
import assert from 'node:assert/strict';
import { createTrip, addVisit, addExpense, updateTrip } from '../../src/domain/trips.mjs';
import { confirmVisit } from '../../src/domain/visits.mjs';
import { splitTrip, joinTrip, sharedCopy } from '../records.mjs';

test('a thirty-day migration keeps day identities and split payments separate from its header', () => {
  let trip = createTrip({ title: 'Trail', currency: 'JPY', startDate: '2034-11-01', endDate: '2034-11-30' });
  const { dayId } = trip.days[0];
  trip = addVisit(trip, dayId, { name: 'Hall', note: 'Personal reminder' });
  trip = addExpense(trip, dayId, { description: 'Entry', amountMinor: 1250 });
  trip = confirmVisit(trip, trip.days[0].visits[0].visitId, { actualDate: trip.startDate, note: 'Personal fact' });
  trip = updateTrip(trip, { planning: { stage: 'Traveling', archived: false, timeWindow: '', notes: 'Personal note' } });
  trip.forecastSettings = { currency: 'JPY', cutoffDate: '2034-10-01', bufferMinor: 0,
    cashAvailableMinor: 50000, closedDayIds: [], items: [] };
  const safe = sharedCopy(trip);
  assert.equal(safe.forecastSettings.cashAvailableMinor, null);
  assert.equal(safe.forecastSettings.cutoffDate, '');
  assert.equal(trip.forecastSettings.cashAvailableMinor, 50000);
  const parts = splitTrip(safe);
  assert.equal([...parts].filter(([id]) => id.startsWith('day-')).length, 30);
  assert.doesNotMatch(JSON.stringify([...parts]), /Personal/);
  assert.doesNotMatch(JSON.stringify(parts.get('core')), /Hall|Entry|1250/);
  assert.deepEqual(joinTrip(new Map([...parts].reverse())), safe);
  assert.equal(safe.tripId, trip.tripId);
  assert.equal(safe.expenses[0].expenseId, trip.expenses[0].expenseId);
  assert.equal(trip.days[0].visits[0].note, 'Personal reminder');
  const bad = structuredClone(parts);
  bad.get('day-' + dayId).value.visits[0].visitId = dayId;
  assert.throws(() => joinTrip(bad));
  parts.delete('day-' + dayId);
  assert.throws(() => joinTrip(parts));
});

test('migration retains posted base amounts but strips private exchange data and pending holds', async () => {
  const { previewCharge, approveCharge } = await import('../../src/domain/reconciliation.mjs');
  let local = createTrip({ title: 'Meal', currency: 'USD', startDate: '2031-03-10', endDate: '2031-03-10' });
  const payerId = local.participants[0].id;
  for (const [id, kind] of [['one', 'authorization'], ['two', 'final']]) {
    const review = previewCharge(local, {
      expenseId: id, payment: { dayId: local.days[0].dayId, description: kind, payerId, budgetOwnerId: payerId },
      entry: { entryId: 'item-' + id, kind, currency: 'EUR', subtotalMinor: 100, tipMinor: 0, rate: '1.25',
        rateDate: '2031-03-09', date: local.startDate },
    });
    local = approveCharge(local, review, { confirmed: true });
  }
  const shared = joinTrip(splitTrip(sharedCopy(local)));
  assert.equal(local.reconciliation.length, 2);
  assert.equal(shared.expenses.length, 1);
  assert.equal(shared.expenses[0].amountMinor, 125);
  assert.doesNotMatch(JSON.stringify(shared), /reconciliation|EUR|authorization|rateDate|tipMinor/);
});
