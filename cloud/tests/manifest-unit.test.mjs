import assert from 'node:assert/strict';
import test from 'node:test';
import { collectionCache, library, preferences } from '../../src/storage/cloud-cache.mjs';

test('a changed row replaces the correct item, revocation never returns a cached fallback', async () => {
  const cache = collectionCache('list', 'trips');
  const first = await cache.read(async () => ({ trips: [{ tripId: 'one', revision: 1 }], stamp: 'a' }));
  first.trips[0].revision = 8;
  await assert.rejects(cache.read(async () => { throw new Error('revoked'); }), /revoked/);
  const result = await cache.read(async body => {
    assert.deepEqual(body.manifest.revisions, [['one', 1]]);
    return { replace: false, removed: ['one'], stamp: 'b', trips: [{ tripId: 'two', revision: 7 }] };
  });
  assert.deepEqual(result.trips, [{ tripId: 'two', revision: 7 }]);
});

test('reset rejects an in-flight stale response and the next request starts cold', async () => {
  const cache = collectionCache('private', 'entries');
  let release;
  const pending = cache.read(() => new Promise(resolve => { release = resolve; }));
  cache.reset();
  release({ entries: [{ key: 'profile', revision: 'old' }], stamp: 'old' });
  await assert.rejects(pending, /changed/);
  const entries = await cache.read(async body => {
    assert.deepEqual(body, { action: 'private' });
    return { entries: [] };
  });
  assert.deepEqual(entries.entries, []);
});

test('two concurrent opens share one refresh and an older server can return a full snapshot', async () => {
  const cache = collectionCache('list', 'trips');
  let calls = 0;
  const request = async body => {
    calls++;
    assert.deepEqual(body, { action: 'list' });
    return { trips: [{ tripId: 'x', revision: calls }] };
  };
  const [first, second] = await Promise.all([cache.read(request), cache.read(request)]);
  assert.deepEqual(first, second);
  assert.equal(calls, 1);
  assert.equal((await cache.read(request)).trips[0].revision, 2);
});

test('a private save during a refresh transparently retries once with the confirmed entry', async () => {
  const cache = collectionCache('private', 'entries');
  let resolve, calls = 0;
  const request = () => {
    calls++;
    if (calls === 1) return new Promise(done => { resolve = done; });
    return { entries: [{ key: 'profile', revision: 'saved' }] };
  };
  const pending = cache.read(request);
  cache.cancelRead();
  const second = cache.read(request);
  resolve({ entries: [{ key: 'profile', revision: 'stale' }] });
  const [a, b] = await Promise.all([pending, second]);
  assert.equal(calls, 2);
  assert.equal(a.entries[0].revision, 'saved');
  assert.deepEqual(a, b);
});

for (const action of ['save', 'duplicate', 'delete', 'promote', 'restoreTrash', 'restoreItinerary', 'applyPoll']) {
  test(action + ' invalidates an older in-flight library read', async t => {
    const { createTripStorage, request } = await import('../../src/storage/cloud.mjs');
    const store = createTripStorage();
    const first = { tripId: 'a', revision: 1 }, second = { tripId: 'a', revision: 2 };
    const fresh = action === 'delete' ? [] : [second];
    let release, reads = 0;
    t.mock.method(globalThis, 'fetch', async (_, { body }) => {
      const input = JSON.parse(body);
      if (input.action !== 'list') return Response.json({ trip: second });
      if (++reads === 1) return new Promise(resolve => { release = resolve; });
      return Response.json({ trips: fresh });
    });
    const old = store.listTrips();
    if (action === 'delete') await store.deleteTrip('a', 1);
    else if (action === 'duplicate') await store.duplicateTrip(first, {});
    else if (action === 'save') await store.saveTrip(first, 1);
    else if (action === 'restoreTrash') await request({ action, trashId: 'archived' });
    else if (action === 'applyPoll') await request({ action: 'poll', tripId: first.tripId, input: { op: 'apply' } });
    else if (action === 'restoreItinerary') await request({ action, tripId: first.tripId });
    else await request({ action: 'options', operation: 'promote' });
    const next = store.listTrips();
    release(Response.json({ trips: [first] }));
    assert.deepEqual(await next, fresh);
    assert.deepEqual(await old, fresh);
    assert.equal(reads, 2);
  });
}

for (const reason of ['logout', 'expired']) {
  test(reason + ' clears owner data before navigation and rejects late reads', async t => {
    const { createTripStorage, signOut, request } = await import('../../src/storage/cloud.mjs');
    const { loadPrivate, readPrivate } = await import('../../src/storage/cloud-private.mjs');
    const store = createTripStorage();
    library.reset();
    preferences.reset();
    const savedLocation = globalThis.location;
    const destinations = [];
    globalThis.location = { hash: '', replace: path => destinations.push(path) };
    t.after(() => {
      if (savedLocation) globalThis.location = savedLocation;
      else delete globalThis.location;
    });
    let release;
    const calls = [];
    t.mock.method(globalThis, 'fetch', async (path, options) => {
      if (path === '/logout') return new Response(null, { status: 204 });
      const input = JSON.parse(options.body);
      calls.push(input);
      if (input.action === 'private') {
        return Response.json({ stamp: 'before', entries: [{ key: 'profile', revision: 'v1', value: { language: 'English' } }] });
      }
      if (input.action === 'load') return new Response('{}', { status: 401 });
      if (input.manifest && !release) return new Promise(resolve => { release = resolve; });
      return Response.json({ stamp: 'before', trips: [{ tripId: 'x', revision: 1 }] });
    });
    await loadPrivate();
    await store.listTrips();
    assert.equal(readPrivate('profile', {}).language, 'English');
    const late = store.listTrips();
    if (reason === 'logout') await signOut();
    else await assert.rejects(request({ action: 'load', tripId: 'x' }), /expired/);
    assert.deepEqual(readPrivate('profile', {}), {});
    release(Response.json({ trips: [], stamp: 'stale' }));
    await assert.rejects(late, /changed/);
    await store.listTrips();
    await loadPrivate();
    assert.deepEqual(calls.slice(-2), [{ action: 'list' }, { action: 'private' }]);
  });
}
