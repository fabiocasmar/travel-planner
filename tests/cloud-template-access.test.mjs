import assert from 'node:assert/strict';
import test from 'node:test';
import { clearCollections } from '../src/storage/cloud-cache.mjs';
import { createTripStorage } from '../src/storage/cloud.mjs';

const trip = { tripId: 'sample', revision: 4 };

test('template access belongs to a specific owner snapshot and never follows a copy or another trip', async t => {
  const storage = createTripStorage();
  let result = { role: 'owner', trip };
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(result));
  const current = await storage.loadTrip(trip.tripId);
  assert.equal(storage.templateAccess({ ...current }), undefined);
  const verify = storage.templateAccess(current);
  assert.equal(typeof verify, 'function');
  Object.defineProperty(globalThis, 'location', { configurable: true, value: { hash: '#trip=other' } });
  t.after(() => { delete globalThis.location; });
  assert.equal(await verify(), false);
  assert.equal(fetch.mock.callCount(), 1);
  location.hash = '#trip=sample';
  result = { ...trip, allowed: true };
  assert.equal(await verify(), true);
  result = { ...result, tripId: 'other' };
  assert.equal(await verify(), false);
  result = { ...trip, allowed: true, revision: 5 };
  assert.equal(await verify(), false);
  current.revision++;
  assert.equal(storage.templateAccess(current), undefined);
  assert.equal(await verify(), false);
});

test('a delayed owner reply cannot restore template access after the page session ends', async t => {
  const storage = createTripStorage();
  const held = Promise.withResolvers();
  t.mock.method(globalThis, 'fetch', async (url, { body }) =>
    JSON.parse(body).action === 'load' ? Response.json({ role: 'owner', trip }) : held.promise);
  Object.defineProperty(globalThis, 'location', { configurable: true, value: { hash: '#trip=sample' } });
  t.after(() => { delete globalThis.location; });
  const current = await storage.loadTrip(trip.tripId);
  const pending = storage.templateAccess(current)();
  clearCollections();
  held.resolve(Response.json({ ...trip, allowed: true }));
  assert.equal(await pending, false);
  assert.equal(storage.templateAccess(current), undefined);
});

test('missing or guest roles cannot grant a template review, even with an owner label inside the trip', async t => {
  const storage = createTripStorage();
  let role;
  t.mock.method(globalThis, 'fetch', async () => Response.json({ role, trip: { ...trip, role: 'owner' } }));
  for (role of [undefined, 'viewer', 'editor']) {
    const loaded = await storage.loadTrip(trip.tripId);
    assert.equal(storage.templateAccess(loaded), undefined);
  }
});
