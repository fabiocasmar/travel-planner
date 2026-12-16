import test from 'node:test';
import assert from 'node:assert/strict';
import { createTrip, fromBackup, toBackup, updateTrip } from '../src/domain/trips.mjs';
import { createMemoryTripStorage } from '../src/storage/trips.mjs';

test('independent drafts survive rename, delete and restore without leaking mutable references', async () => {
  const storage = createMemoryTripStorage();
  const draft = await storage.saveTrip(createTrip({ title: 'Autumn' }));
  const trip = await storage.saveTrip(createTrip({ title: 'Long weekend', currency: 'JPY' }));
  const list = await storage.listTrips();
  assert.equal(list.length, 2);
  list[0].title = list[1].title = 'Edited';
  assert.deepEqual(await storage.loadTrip(draft.tripId), draft);
  const updated = await storage.saveTrip(updateTrip(trip, { title: 'Short weekend' }), trip.revision);
  const backup = toBackup(updated);
  await assert.rejects(storage.saveTrip(fromBackup(backup)));
  await storage.deleteTrip(updated.tripId, updated.revision);
  assert.deepEqual(await storage.listTrips(), [draft]);
  const restored = await storage.saveTrip(fromBackup(backup));
  assert.equal(restored.title, 'Short weekend');
  assert.equal(restored.tripId, updated.tripId);
  assert.deepEqual(await storage.loadTrip(draft.tripId), draft);
});

test('a stale writer or malformed import cannot overwrite a more recent save', async () => {
  const storage = createMemoryTripStorage();
  const base = await storage.saveTrip(createTrip({ title: 'Autumn' }));
  const saved = await storage.saveTrip(updateTrip(base, { title: 'Winter' }), base.revision);
  assert.ok(saved.revision > base.revision);
  await assert.rejects(storage.saveTrip(base, base.revision));
  await assert.rejects(storage.deleteTrip(base.tripId, base.revision));
  await assert.rejects(storage.saveTrip({ ...saved, days: [{}] }, saved.revision));
  assert.deepEqual(await storage.listTrips(), [saved]);
});

test('a tab opened before deletion cannot overwrite a restored copy', async () => {
  const storage = createMemoryTripStorage();
  const old = await storage.saveTrip(createTrip({ title: 'Harbor' }));
  const backup = toBackup(old);
  await storage.deleteTrip(old.tripId, old.revision);
  const restored = await storage.saveTrip(fromBackup(backup));
  await assert.rejects(storage.saveTrip(updateTrip(old, { title: 'Stale' }), old.revision));
  assert.deepEqual(await storage.listTrips(), [restored]);
});

test('an overflow across valid amounts rejects the entire import before committing', async () => {
  const { addVisit } = await import('../src/domain/trips.mjs');
  const storage = createMemoryTripStorage();
  const existing = await storage.saveTrip(createTrip({ title: 'Saved draft' }));
  let trip = createTrip({ title: 'Import', startDate: '2031-03-15', endDate: '2031-03-15', currency: 'EUR' });
  for (const estimateMinor of [Number.MAX_SAFE_INTEGER, 1]) {
    trip = addVisit(trip, trip.days[0].dayId, { name: 'Stop', estimateMinor });
  }
  await assert.rejects(storage.saveTrip(fromBackup(toBackup(trip))), /total is too large/);
  assert.deepEqual(await storage.listTrips(), [existing]);
});
