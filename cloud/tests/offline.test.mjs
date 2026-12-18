import test from 'node:test';
import assert from 'node:assert/strict';
import { offlineStore } from '../sync/offline.mjs';

function setup() {
  let raw = null;
  const storage = {
    setItem: (_, value) => { raw = value; },
    getItem: () => raw,
    removeItem: () => { raw = null; },
  };
  let now = Date.parse('2038-03-20T12:00Z');
  const clock = () => now;
  const snapshot = {
    scope: 'a'.repeat(64), role: 'editor', token: 'hidden token',
    traveler: { id: 'hidden-id', name: 'hidden traveler', number: 1 }, travelerVersion: 'b'.repeat(64),
    trip: {
      tripId: 'trip', title: 'Day trip', revision: 9, routeRevision: 7, factsRevision: 3,
      currentVersionId: 'current', expenses: [{ description: 'hidden transaction' }],
      reservations: [{ providerReference: 'hidden reference' }], attachments: ['hidden file'],
      settlements: [{ settlementId: 'hidden' }], balances: { plan: ['hidden'] },
      participants: [{ name: 'hidden traveler' }], visitFacts: [], pendingVisits: ['hidden pending name'],
      days: [0, 1].map(offset => ({
        delay: { zone: 'UTC', startTime: '17:20' }, dayId: 'day' + offset, date: '2038-03-2' + offset, offset, visits: [{
          visitId: 'visit' + offset, name: offset ? 'Other day' : 'Tower', time: '09:30',
          timeZone: 'Europe/Paris', note: 'hidden note', location: 'Pier', fixed: false,
        }],
      })),
    },
  };
  const base = { revision: 9, routeRevision: 7, factsRevision: 3, currentVersionId: 'current' };
  const pending = { key: 'same-key', base, operation: { type: 'complete', visitId: 'visit0', actualDate: '2038-03-20' } };
  const reopen = () => offlineStore(storage, clock);
  return { snapshot, pending, cache: reopen(), reopen, value: () => raw,
    tick: ms => { now += ms; }, corrupt: text => { raw = text; } };
}

test('offline storage keeps one opt-in day, a precise version and only an explicitly allowed change', () => {
  const { snapshot, pending, cache, reopen, value, tick } = setup();
  cache.refresh(snapshot);
  assert.equal(value(), null);
  cache.save(snapshot, 'day0');
  const stored = value();
  assert.doesNotMatch(stored, /hidden|Other day|expenses|reservations|settlements|balances|participants|traveler|attachments|pendingVisits|delay/);
  assert.equal(reopen().read().snapshot.trip.days[0].visits[0].name, 'Tower');
  tick(180000);
  cache.queue({ ...pending, operation: { type: 'expense', description: 'hidden' } }, snapshot.scope);
  cache.queue({ ...pending, operation: { type: 'settlement', settlement: { settlementId: 'hidden' } } }, snapshot.scope);
  cache.queue({ ...pending, operation: { type: 'reverseSettlement', settlementId: 'hidden' } }, snapshot.scope);
  cache.queue({ ...pending, operation: { type: 'approveDelay', candidateId: 'hidden' } }, snapshot.scope);
  assert.equal(value(), stored);
  cache.queue(pending, snapshot.scope);
  const saved = reopen().read();
  assert.deepEqual(saved.pending, pending);
  assert.equal(saved.snapshot.trip.currentVersionId, 'current');
  assert.equal(saved.ageMinutes, 3);
  cache.queue(null, snapshot.scope, pending.key);
  assert.equal(cache.read().pending, null);
  const changed = structuredClone(snapshot);
  changed.trip.revision++;
  cache.refresh(changed);
  assert.equal(cache.read().snapshot.trip.revision, 10);
  assert.equal(cache.read().ageMinutes, 0);
  cache.clear();
  assert.equal(value(), null);
});

test('expired, invalid or foreign offline copies are discarded and cannot replay writes', () => {
  const { snapshot, pending, cache, value, tick, corrupt } = setup();
  cache.save(snapshot, 'day0');
  cache.queue(pending, snapshot.scope);
  tick(86400001);
  assert.equal(cache.read(), null);
  assert.equal(value(), null);
  cache.save(snapshot, 'day0');
  cache.refresh({ ...snapshot, scope: 'b'.repeat(64) });
  assert.equal(value(), null);
  cache.save(snapshot, 'day0');
  corrupt(value().replace('Tower', 'Tower","note":"hidden'));
  assert.equal(cache.read(), null);
  cache.save(snapshot, 'day0');
  cache.queue(pending, snapshot.scope);
  corrupt(value().replace('complete', 'undo'));
  assert.equal(cache.read(), null);
  cache.save(snapshot, 'day0');
  cache.refresh({ ...snapshot, trip: { ...snapshot.trip, days: [] } });
  assert.equal(value(), null);
  cache.save({ ...snapshot, role: 'viewer' }, 'day1');
  cache.queue(pending, snapshot.scope);
  assert.equal(cache.read().pending, null);
  tick(-200000);
  assert.equal(cache.read(), null);
});

test('another tab cannot replace a pending visit while refreshing or acknowledging its own write', () => {
  const { snapshot, pending, cache, reopen } = setup();
  cache.save(snapshot, 'day0');
  cache.queue(pending, snapshot.scope);
  const other = reopen();
  other.refresh(snapshot);
  assert.deepEqual(cache.read().pending, pending);
  other.queue(null, snapshot.scope, 'unrelated');
  other.queue({ ...pending, key: 'another' }, snapshot.scope);
  assert.deepEqual(cache.read().pending, pending);
  cache.queue(null, snapshot.scope, pending.key);
  assert.equal(cache.read().pending, null);
});

test('a stored visit cannot outlive a sign-out, change of account or expiry during the network check', async () => {
  const { resumeDay } = await import('../sync/offline-ui.mjs');
  for (const change of ['expire', 'remove', 'switch', 'denied']) {
    const { snapshot, pending, cache, tick } = setup();
    cache.save(snapshot, 'day0');
    cache.queue(pending, snapshot.scope);
    const result = await resumeDay(cache, async () => {
      if (change === 'expire') tick(86400001);
      if (change === 'remove') cache.clear();
      if (change === 'switch') {
        cache.clear();
        cache.save({ ...snapshot, scope: 'c'.repeat(64) }, 'day1');
      }
      throw Object.assign(new Error('no access'), { status: change === 'denied' ? 403 : 503 });
    });
    assert.equal(result.snapshot, undefined);
    assert.equal(result.pending, undefined);
    if (change === 'switch') assert.equal(cache.read().dayId, 'day1');
    else assert.equal(cache.read(), null);
  }
});

test('a temporary preflight failure keeps the saved day and the exact pending visit', async () => {
  const { resumeDay } = await import('../sync/offline-ui.mjs');
  for (const status of [408, 429]) {
    const { snapshot, pending, cache } = setup();
    cache.save(snapshot, 'day0');
    cache.queue(pending, snapshot.scope);
    const result = await resumeDay(cache, async () => {
      throw Object.assign(new Error('Try later'), { status, retryAfter: '60' });
    });
    assert.equal(result.wait, 60000);
    assert.deepEqual(result.pending, pending);
    assert.equal(result.snapshot.trip.offlineDay, true);
    assert.deepEqual(cache.read().pending, pending);
  }
});

test('a restored request must still exist at retry, and failed cleanup cannot cancel server sign-out', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const { createSyncClient } = await import('../sync/client.mjs');
  const { snapshot, pending } = setup();
  const calls = [];
  let valid = true;
  const client = createSyncClient({
    request: async action => { calls.push(action); if (action !== 'signOut') throw new Error('offline'); },
    canReplay: () => valid,
    onExit: () => { throw new Error('storage disabled'); },
  });
  await client.start({ snapshot, pending });
  valid = false;
  t.mock.timers.tick(1000);
  assert.deepEqual(calls, ['apply', 'load']);
  await client.retry();
  await assert.rejects(client.signOut());
  assert.equal(calls.filter(value => value === 'apply').length, 1);
  assert.ok(calls.includes('signOut'));
});

test('a read-only session preflight discards the pending editor write', async () => {
  const { resumeDay } = await import('../sync/offline-ui.mjs');
  const { snapshot, pending, cache } = setup();
  cache.save(snapshot, 'day0');
  cache.queue(pending, snapshot.scope);
  const recovered = await resumeDay(cache, async () => ({ ...snapshot, role: 'viewer' }));
  assert.equal(recovered.pending, undefined);
  assert.equal(cache.read(), null);
});

test('sign-out hides shared data immediately and confirms only after the server and local cleanup succeed', async () => {
  const { createSyncClient } = await import('../sync/client.mjs');
  for (const outcome of ['success', 'rejected', 'unconfirmed']) {
    const { snapshot } = setup();
    const reply = Promise.withResolvers(), cleanup = Promise.withResolvers();
    const states = [], exits = [];
    const client = createSyncClient({
      request: async action => {
        if (action === 'load') return snapshot;
        if (action === 'watch') return new Promise(() => {});
        assert.equal(action, 'signOut');
        return reply.promise;
      },
      onChange: value => states.push(value),
      onExit: (reason, scope) => { exits.push([reason, scope]); return cleanup.promise; },
    });
    await client.start();
    const pending = client.signOut();
    await Promise.resolve();
    assert.deepEqual(states.at(-1), { phase: 'signingOut' });
    assert.deepEqual(exits, [['signedOut', snapshot.scope]]);
    if (outcome === 'rejected') reply.reject(new Error('offline'));
    else reply.resolve({ ended: outcome === 'success' });
    await Promise.resolve();
    assert.equal(states.at(-1).phase, 'signingOut');
    cleanup.resolve();
    if (outcome === 'success') {
      await pending;
      assert.deepEqual(states.at(-1), { phase: 'signedOut' });
    } else {
      await assert.rejects(pending);
      assert.ok(!states.some(state => state.phase === 'signedOut'));
    }
  }
});

test('a hidden-to-offline return rechecks the saved day, limits writes and expires the local view', async t => {
  const { createSyncClient } = await import('../sync/client.mjs');
  const { savedDay } = await import('../sync/offline-ui.mjs');
  const { snapshot, pending, cache, tick } = setup();
  cache.save(snapshot, 'day0');
  let state;
  const calls = [];
  const client = createSyncClient({
    readSavedDay: current => savedDay(cache, current),
    onChange: next => { state = next; },
    request: async action => {
      calls.push(action);
      return action === 'watch' ? new Promise(() => {}) : snapshot;
    },
  });
  t.after(client.close);
  await client.start();
  client.disconnected();
  client.setHidden(true);
  await client.setHidden(false);
  assert.equal(state.trip.offlineDay, true);
  assert.deepEqual(state.trip.days.map(day => day.dayId), ['day0']);
  assert.deepEqual(state.trip.expenses, []);
  assert.throws(() => client.apply({ type: 'undo' }));
  assert.throws(() => client.apply({ ...pending.operation, visitId: 'visit1' }));
  await assert.rejects(client.extension('privateFiles', { action: 'list' }));
  client.setHidden(true);
  tick(86400000);
  await client.setHidden(false);
  assert.throws(() => client.apply(pending.operation));
  assert.deepEqual(calls, ['load', 'watch']);
});

test('offline visibility checks reject a foreign trip, replaced membership or changed role', async () => {
  const { savedDay } = await import('../sync/offline-ui.mjs');
  const { snapshot, cache } = setup();
  cache.save(snapshot, 'day0');
  for (const patch of [{ scope: 'different' }, { role: 'viewer' }, { trip: { tripId: 'different' } }]) {
    assert.equal(savedDay(cache, { ...snapshot, ...patch }), undefined);
  }
});
