import assert from 'node:assert/strict';
import test from 'node:test';
import { forecast, setCommitment } from '../src/domain/forecast.mjs';
import { createMemoryTripStorage } from '../src/storage/trips.mjs';
import { addExpense, addVisit, createTrip, fromBackup, toBackup, updateTrip } from '../src/domain/trips.mjs';
import { approveProposal, makeProposal, previewProposal } from '../src/domain/proposals.mjs';
import { confirmVisit, pendingVisits } from '../src/domain/visits.mjs';
import { searchRecovery } from '../src/domain/recovery.mjs';
import { bookshop, now } from './recovery-fixture.mjs';

test('adding relative days to an empty idea does not turn an unknown forecast into zero', () => {
  const idea = createTrip({ title: 'Maybe later' });
  assert.equal(forecast(idea).forecastMinor, null);
  const draft = updateTrip(idea, { relativeDays: 3, currency: 'EUR', budgetMinor: 10000 });
  const reloaded = fromBackup(toBackup(draft));
  assert.deepEqual(reloaded.days.map(day => day.date), ['', '', '']);
  assert.equal(forecast(reloaded).forecastMinor, null);
  assert.equal(forecast(reloaded).remainingMinor, 10000);
  assert.equal(forecast(reloaded).dueMinor, null);
  assert.equal(forecast(reloaded).cashNeededMinor, null);
  assert.deepEqual(forecast(reloaded).days.map(row => row.forecastMinor), [null, null, null]);
  const unpriced = addVisit(draft, draft.days[0].dayId, { name: 'Garden' });
  assert.equal(forecast(unpriced).forecastMinor, null);
  const free = addVisit(draft, draft.days[0].dayId, { name: 'Public garden', estimateMinor: 0 });
  assert.equal(forecast(free).forecastMinor, 0);
});

test('the itinerary can grow while duplicate occurrence IDs and unreconciled shares fail before save', async () => {
  const store = createMemoryTripStorage();
  let trip = createTrip({ title: 'Field notes', startDate: '2035-02-01', endDate: '2035-02-01', currency: 'JPY' });
  const dayId = trip.days[0].dayId;
  for (let i = 0; i < 8; i++) {
    trip = addVisit(trip, dayId, { name: 'Return visit', placeId: 'same-place', estimateMinor: 100 });
    trip = await store.saveTrip(trip, trip.revision || null);
    assert.equal(forecast(trip).knownMinor, (i + 1) * 100);
  }
  const itemId = trip.days[0].visits[0].visitId;
  const deposit = addExpense(trip, dayId, {
    description: 'Advance', amountMinor: 40, isDeposit: true, plannedItemId: itemId,
    allocations: [{ budgetOwnerId: trip.participants[0].id, amountMinor: 40 }],
  });
  const reserved = setCommitment(deposit, {
    kind: 'visit', itemId, dayId, label: 'Entry', remainingMinor: 60, released: false,
  });
  const saved = await store.saveTrip(reserved, trip.revision);
  assert.equal(forecast(saved).forecastMinor, 800);
  for (const corrupt of [
    t => { t.days[0].visits[1].visitId = itemId; },
    t => { t.expenses[0].allocations[0].amountMinor = 41; },
  ]) {
    const backup = toBackup(saved);
    corrupt(backup.trip);
    assert.throws(() => fromBackup(backup));
    await assert.rejects(store.saveTrip(backup.trip, saved.revision));
    assert.deepEqual(await store.loadTrip(saved.tripId), saved);
  }
});

test('a new completion after recovery preview invalidates approval, even without a route edit', async () => {
  const { trip, book, hall, second } = bookshop();
  const access = { now, canEdit: true };
  const [candidate] = searchRecovery(trip, book, access).verified;
  const proposal = makeProposal(trip, [{ type: 'recoverVisit', candidate }], 'recover-after-visit');
  const review = await previewProposal(trip, proposal, access);
  const done = confirmVisit(trip, hall, { actualDate: second.date, note: 'Finished early' });
  assert.equal(done.routeRevision, trip.routeRevision);
  assert.equal(done.factsRevision, trip.factsRevision + 1);
  await assert.rejects(approveProposal(done, review, access), /changed/i);
  assert.deepEqual(pendingVisits(done).map(v => v.visitId), [book]);
  assert.equal(done.days[1].visits.length, 1);
  assert.deepEqual(done.expenses, []);
});
