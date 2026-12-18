import test from 'node:test';
import assert from 'node:assert/strict';
import { deviceDays, daysKey, offlineStore, reconcileDays } from '../sync/offline.mjs';
import { sharedView } from '../plans.mjs';
import { addVisit, createTrip } from '../../src/domain/trips.mjs';
import { confirmVisit } from '../../src/domain/visits.mjs';
import { configureRoute } from '../../src/domain/routes.mjs';
import { todayPlan } from '../../src/domain/today-plan.mjs';

function setup() {
  const values = new Map();
  const storage = {
    setItem: (key, value) => values.set(key, value),
    getItem: key => values.get(key) ?? null,
    removeItem: key => values.delete(key),
  };
  const single = 'travel-planner:single-day:v1';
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
  return { snapshot, pending, cache: reopen(), reopen, value: () => storage.getItem(single),
    tick: ms => { now += ms; }, corrupt: text => storage.setItem(single, text) };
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

function personalDays() {
  const { snapshot } = setup();
  snapshot.trip.days.push({ dayId: 'third', offset: 2, date: '2038-03-22',
    visits: [{ visitId: 'private', name: 'Private day' }] });
  snapshot.trip.visitFacts.push({ visitId: 'private', actualDate: '2038-04-04' });
  const values = new Map();
  const storage = { setItem: (key, value) => values.set(key, value), getItem: key => values.get(key) ?? null,
    removeItem: key => values.delete(key) };
  let now = 1000;
  const reopen = () => deviceDays(storage, () => now);
  const store = reopen();
  return { snapshot, values, storage, reopen, store, advance: ms => { now += ms; } };
}

function timedWalk() {
  const date = '2038-03-20';
  let trip = createTrip({ title: 'Walk', startDate: date, endDate: date });
  const [{ dayId }] = trip.days;
  for (const name of ['Tower', 'Park', 'Pier']) {
    trip = addVisit(trip, dayId, { name, time: '09:00', mode: 'walking' });
  }
  const ids = trip.days[0].visits.map(v => v.visitId);
  trip = configureRoute(trip, { days: [{ dayId, timeZone: 'UTC', origin: 'Private point' }],
    legs: ids.map((toId, i) => ({ dayId, fromId: ids[i - 1] ?? null, toId, mode: 'walking', minutes: 10 + i })) });
  return { trip, dayId, date, ids, now: Date.parse(date + 'T07:00Z') };
}

test('shared estimates omit the wrong origin and an earlier completed stop while keeping the day clock', () => {
  const { trip, date, ids: [a, b], now } = timedWalk();
  const second = confirmVisit(trip, b, { actualDate: date });
  const both = confirmVisit(second, a, { actualDate: date });
  for (const role of ['owner', 'editor', 'viewer']) {
    for (const [source, index] of [[second, 0], [both, 2]]) {
      const projected = sharedView(source, role);
      const stop = projected.days[0].visits[index];
      assert.equal(stop.zone, 'UTC');
      assert.equal(stop.lead, undefined);
      const next = todayPlan(projected, now);
      assert.equal(next.stop.visitId, stop.visitId);
      assert.equal(next.departure, null);
    }
  }
});

test('saved estimates follow queued completion order after reopening without a server refresh', () => {
  const { trip, dayId, date, ids: [a, b, c], now } = timedWalk();
  const initial = { scope: 'a'.repeat(64), role: 'editor', trip: sharedView(trip, 'editor') };
  for (const order of [[b, a], [a, b]]) {
    const { store, reopen } = personalDays();
    store.save(initial, [dayId]);
    const check = (visitId, departure) => {
      const { snapshot, pending } = reopen().read();
      const visitFacts = [...snapshot.trip.visitFacts, ...(pending?.operation.completions ?? [])];
      const plan = todayPlan({ ...snapshot.trip, offlineDay: true, visitFacts }, now);
      assert.equal(plan.stop.visitId, visitId);
      assert.equal(plan.departure?.time ?? null, departure);
    };
    check(a, '08:50');
    store.confirm(order[0], date);
    if (order[0] === b) check(a, null);
    else check(b, '08:49');
    store.confirm(order[1], date);
    check(c, order[1] === b ? '08:48' : null);
    assert.deepEqual(reopen().read().pending.operation.completions.map(row => row.visitId), order);
  }
});

test('selected days keep only chosen dated visits for 24 hours and reject untrusted or unrelated fields', () => {
  const { store, reopen, snapshot, values, advance } = personalDays();
  assert.equal(store.read(), null);
  for (const ids of [[], ['day0', 'day0'], ['missing']]) assert.throws(() => store.save(snapshot, ids));
  const floating = structuredClone(snapshot);
  floating.trip.days[0].date = '';
  assert.throws(() => store.save(floating, ['day0']));
  store.save(snapshot, ['day0', 'day1']);
  assert.equal(values.size, 1);
  assert.deepEqual(reopen().read().snapshot.trip.days.map(d => d.dayId), ['day0', 'day1']);
  assert.doesNotMatch(values.get(daysKey), /hidden|Private day|third|2038-04-04|2038-03-22|expenses|participants|traveler|delay|token/);
  assert.throws(() => store.confirm('private', '2038-03-22'));
  assert.throws(() => store.confirm('visit0', '2038-02-31'));
  store.confirm('visit1', '2038-03-21');
  advance(86400000);
  assert.equal(reopen().read(), null);
  assert.equal(values.size, 0);
  store.save({ ...snapshot, role: 'viewer' }, ['day0']);
  assert.throws(() => store.confirm('visit0', '2038-03-20'));
  values.set(daysKey, values.get(daysKey).replace('Tower', 'Tower","note":"secret'));
  assert.equal(store.read(), null);
  store.save(snapshot, ['day0']);
  store.confirm('visit0', '2038-03-20');
  const pending = store.read();
  advance(-1);
  assert.deepEqual(store.read(), pending);
  advance(-299999);
  assert.deepEqual(store.read(), pending);
  advance(-1);
  assert.equal(store.read(), null);
  assert.equal(store.expiry(), 'clock');
  assert.equal(values.size, 0);
});

test('selected days seal one batch after a fresh scope check and recover the exact receipt after a lost response', async () => {
  const { store, snapshot, reopen } = personalDays();
  store.save(snapshot, ['day0', 'day1']);
  store.confirm('visit0', '2038-03-20');
  const key = store.read().pending.key;
  store.confirm('visit1', '2038-03-21');
  assert.throws(() => store.confirm('visit0', '2038-03-20'));
  const writes = [], calls = [];
  const server = structuredClone(snapshot);
  async function request(action, { scope, input }) {
    if (action === 'apply') assert.equal(scope, snapshot.scope);
    calls.push(action);
    if (action === 'load') return structuredClone(server);
    writes.push(structuredClone(input));
    if (writes.length === 1) {
      server.trip.revision++;
      server.trip.factsRevision += 2;
      server.trip.visitFacts.push(...input.operation.completions);
      throw new Error('Reply lost');
    }
    return { ...server, replayed: true };
  }
  assert.equal(await reconcileDays(store, request), 'waiting');
  assert.throws(() => store.save(snapshot, ['day1']));
  assert.equal(await reconcileDays(reopen(), request), 'confirmed');
  assert.deepEqual(calls, ['load', 'apply', 'load', 'apply']);
  assert.equal(writes[0].key, key);
  assert.deepEqual(writes[1], writes[0]);
  assert.equal(store.read().pending, null);
  assert.equal(store.read().snapshot.trip.visitFacts.length, 2);
  assert.equal(store.read().snapshot.trip.revision, 10);
  store.clear();
  assert.equal(reopen().read(), null);
});

test('selected days cannot replay after access loss, a conflicting revision, expiry, sign-out or replacement', async () => {
  for (const issue of ['viewer', 'scope', 'trip', 401, 403, 429, 'stale', 'expire', 'logout', 'replace']) {
    const { store, snapshot, advance, reopen } = personalDays();
    store.save(snapshot, ['day0', 'day1']);
    store.confirm('visit0', '2038-03-20');
    let count = 0;
    const status = await reconcileDays(store, async action => {
      count++;
      if (typeof issue === 'number') throw Object.assign(new Error('Unavailable'), { status: issue });
      const other = structuredClone(snapshot);
      if (issue === 'viewer') other.role = 'viewer';
      if (issue === 'scope') other.scope = 'b'.repeat(64);
      if (issue === 'trip') other.trip.tripId = 'foreign';
      if (issue === 'stale') other.trip.revision++;
      if (issue === 'expire') advance(86400000);
      if (issue === 'logout') reopen().clear();
      if (issue === 'replace') {
        reopen().clear();
        reopen().save(snapshot, ['day1']);
      }
      return other;
    });
    assert.equal(count, 1);
    if (issue === 'replace') assert.deepEqual(store.read().snapshot.trip.days.map(d => d.dayId), ['day1']);
    else if (issue === 'trip' || issue === 401) {
      assert.equal(status, issue === 'trip' ? 'different' : 'signin');
      assert.ok(store.read().pending);
    } else if (issue === 'stale' || issue === 429) {
      assert.equal(status, issue === 'stale' ? 'conflict' : 'waiting');
      assert.ok(store.read().pending);
    } else assert.equal(store.read(), null);
  }
});

test('selected days cannot adopt an old one-day copy or silently discard its queued work on upgrade', () => {
  const { snapshot, store, storage, values } = personalDays();
  const original = offlineStore(storage);
  original.save(snapshot, 'day0');
  assert.equal(store.read(), null);
  assert.throws(() => store.save(snapshot, ['day0', 'day1']));
  assert.equal(original.read().dayId, 'day0');
  original.clear();
  store.save(snapshot, ['day1']);
  assert.equal(original.read(), null);
  assert.equal(values.size, 1);
  assert.equal(store.read().snapshot.trip.days[0].dayId, 'day1');
});

test('an expired session keeps the sealed visit until the original membership returns', async () => {
  const { store, snapshot, reopen } = personalDays();
  store.save(snapshot, ['day0', 'day1']);
  store.confirm('visit0', '2038-03-20');
  const pending = store.read().pending;
  const expired = async action => {
    if (action === 'load') return snapshot;
    throw Object.assign(new Error('Sign in'), { status: 401 });
  };
  assert.equal(await reconcileDays(store, expired), 'signin');
  assert.deepEqual(reopen().read().pending, pending);
  assert.equal(reopen().read().paused, 'signin');
  assert.equal(await reconcileDays(store, async () => { throw new Error('Unreachable'); }), 'signin');
  const current = structuredClone(snapshot);
  current.trip.revision++;
  current.trip.visitFacts.push(...pending.operation.completions);
  assert.equal(await reconcileDays(store, async (action, { input }) => {
    if (action === 'load') return current;
    assert.deepEqual(input, pending);
    return { ...current, replayed: true };
  }), 'confirmed');
  assert.equal(store.read().pending, null);
  assert.equal(store.read().paused, undefined);
});

test('after a lost reply, a confirmed completion survives a subsequent day change with a distinct result', async () => {
  const { store, snapshot } = personalDays();
  store.save(snapshot, ['day0', 'day1']);
  store.confirm('visit0', '2038-03-20');
  const current = structuredClone(snapshot);
  assert.equal(await reconcileDays(store, async (action, { input }) => {
    if (action === 'load') return snapshot;
    current.trip.visitFacts.push(...input.operation.completions);
    current.trip.revision += 2;
    current.trip.days.splice(1, 1);
    throw new Error('Reply lost');
  }), 'waiting');
  assert.equal(await reconcileDays(store, async action => action === 'load' ? current : { ...current, replayed: true }), 'confirmed-removed');
  assert.equal(store.read(), null);
});

test('live device refresh advances only the opted-in days and keeps the original expiry and subsequent queue', () => {
  const { snapshot, store, advance } = personalDays();
  store.save(snapshot, ['day0', 'day1']);
  const first = store.read();
  advance(300000);
  const newer = structuredClone(snapshot);
  newer.trip.revision++;
  newer.trip.factsRevision++;
  newer.trip.visitFacts.push({ visitId: 'visit0', actualDate: '2038-03-20' });
  store.refresh(newer);
  assert.equal(store.read().savedAt, first.savedAt);
  assert.deepEqual(store.read().snapshot.trip.visitFacts.map(row => row.visitId), ['visit0']);
  assert.deepEqual(store.read().snapshot.trip.days.map(row => row.dayId), ['day0', 'day1']);
  assert.throws(() => store.confirm('visit0', '2038-03-20'));
  store.confirm('visit1', '2038-03-21');
  const current = store.read();
  assert.equal(current.pending.base.revision, newer.trip.revision);
  store.refresh(snapshot);
  assert.deepEqual(store.read(), current);
  store.discard(current);
  newer.trip.days[1].date = '2038-03-28';
  newer.trip.revision++;
  assert.equal(store.refresh(newer), 'removed');
  assert.equal(store.read(), null);
});

test('an unrelated expense needs explicit fresh approval and an immutable new key before resubmission', async () => {
  const { store, snapshot } = personalDays();
  store.save(snapshot, ['day0', 'day1']);
  store.confirm('visit0', '2038-03-20');
  const first = store.read();
  const writes = [];
  const request = async (action, { input }) => {
    if (action === 'load') return snapshot;
    writes.push(input);
    snapshot.trip.visitFacts.push(...input.operation.completions);
    snapshot.trip.revision++;
    return snapshot;
  };
  snapshot.trip.revision++;
  const review = {};
  assert.equal(await reconcileDays(store, request, false, false, review), 'conflict');
  assert.equal(review.offer.revision, snapshot.trip.revision);
  assert.deepEqual(store.read().pending, first.pending);
  snapshot.trip.revision++;
  const again = { approved: review.offer };
  assert.equal(await reconcileDays(store, request, false, false, again), 'conflict');
  assert.deepEqual(writes, []);
  assert.equal(again.offer.revision, snapshot.trip.revision);
  assert.equal(await reconcileDays(store, request, false, false, { approved: again.offer }), 'confirmed');
  assert.equal(writes.length, 1);
  assert.notEqual(writes[0].key, first.pending.key);
  assert.deepEqual(writes[0].operation, first.pending.operation);
  assert.equal(writes[0].base.revision, again.offer.revision);
});

test('a moved, renamed, completed or already sent visit cannot silently acquire a new base', async () => {
  for (const issue of ['moved', 'renamed', 'complete', 'sent']) {
    const { store, snapshot } = personalDays();
    store.save(snapshot, ['day0', 'day1']);
    store.confirm('visit0', '2038-03-20');
    const first = store.read();
    if (issue === 'sent') store.replace(first, { ...first, sealed: true, conflict: true });
    if (issue === 'moved') snapshot.trip.days[1].visits.push(snapshot.trip.days[0].visits.pop());
    if (issue === 'renamed') snapshot.trip.days[0].visits[0].name = 'New venue';
    if (issue === 'complete') snapshot.trip.visitFacts.push({ visitId: 'visit0', actualDate: '2038-03-20' });
    snapshot.trip.revision++;
    const review = {};
    assert.equal(await reconcileDays(store, async action => {
      assert.equal(action, 'load');
      return snapshot;
    }, false, false, review), 'conflict');
    assert.equal(review.offer, undefined);
    assert.deepEqual(store.read().pending, first.pending);
    store.discard(store.read());
    assert.equal(store.read().pending, null);
    assert.equal(store.read().selection, first.selection);
  }
});

test('routine login expiry keeps device reading and queuing available until the 24 hour deadline with a loss notice', async () => {
  for (const sent of [false, true]) {
    const { store, snapshot, advance } = personalDays();
    store.save(snapshot, ['day0', 'day1']);
    const denied = async () => { throw { status: 401 }; };
    assert.equal(await reconcileDays(store, denied), 'signin');
    store.confirm('visit0', '2038-03-20');
    const current = store.read();
    if (sent) store.replace(current, { ...current, sealed: true });
    advance(86400000);
    assert.equal(store.read(), null);
    assert.equal(store.expiry(), sent ? 'expired-sealed' : 'expired-pending');
  }
});

test('a committed batch settles even when the latest selected day no longer fits the reader', async () => {
  const { store, snapshot } = personalDays();
  store.save(snapshot, ['day0', 'day1']);
  store.confirm('visit0', '2038-03-20');
  const calls = [];
  const result = await reconcileDays(store, async (action, { input }) => {
    calls.push(action);
    if (action === 'apply') {
      snapshot.trip.visitFacts.push(...input.operation.completions);
      snapshot.trip.revision++;
      snapshot.trip.days[1].visits[0].name = 'x'.repeat(301);
    }
    return snapshot;
  });
  assert.equal(result, 'confirmed-unavailable');
  assert.equal(store.read(), null);
  assert.deepEqual(calls, ['load', 'apply']);
});

test('an unsupported latest title removes an old copy but never loses or silently sends pending visits', async () => {
  for (const pending of [false, true]) {
    const { store, snapshot } = personalDays();
    store.save(snapshot, ['day0']);
    if (pending) store.confirm('visit0', '2038-03-20');
    const previous = store.read();
    snapshot.trip.revision++;
    snapshot.trip.title = 'x'.repeat(301);
    if (pending) {
      const review = {};
      assert.equal(await reconcileDays(store, async action => {
        assert.equal(action, 'load');
        return snapshot;
      }, false, false, review), 'conflict');
      assert.deepEqual(store.read().pending, previous.pending);
      assert.equal(review.offer, undefined);
    } else {
      assert.equal(store.refresh(snapshot), 'unavailable');
      assert.equal(store.read(), null);
    }
  }
});

test('a lost reply followed by revocation warns that the sent visits may already be recorded', async () => {
  const { store, snapshot } = personalDays();
  store.save(snapshot, ['day0']);
  store.confirm('visit0', '2038-03-20');
  assert.equal(await reconcileDays(store, async action => {
    if (action === 'load') return snapshot;
    throw new Error('Interrupted');
  }), 'waiting');
  assert.equal(store.read().sealed, true);
  assert.equal(await reconcileDays(store, async () => { throw { status: 403 }; }), 'denied-sealed');
  assert.equal(store.read(), null);
});

test('expiry, revocation and automatic removal all drop the multi-day fallback cache', async t => {
  const removed = [];
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'caches');
  Object.defineProperty(globalThis, 'caches', { configurable: true, value: {
    delete: async name => { removed.push(name); },
  } });
  t.after(() => { if (previous) Object.defineProperty(globalThis, 'caches', previous); else delete globalThis.caches; });
  for (const reason of ['expire', 'revoke', 'dates', 'invalid']) {
    const { store, snapshot, advance, values } = personalDays();
    snapshot.trip.days[0].visits[0].lead = 24;
    store.save(snapshot, ['day0']);
    assert.equal(values.size, 2);
    if (reason === 'expire') advance(86400000);
    if (reason === 'invalid') values.set(daysKey, 'broken');
    if (reason === 'revoke') await reconcileDays(store, async () => { throw { status: 403 }; });
    if (reason === 'dates') {
      snapshot.trip.revision++;
      snapshot.trip.days[0].date = '2038-05-20';
      store.refresh(snapshot);
    }
    assert.equal(store.read(), null);
    assert.equal(values.size, 0);
    assert.deepEqual(removed.splice(0), ['travel-planner-reader-v2'], reason);
  }
});

test('sealing waits for a concurrent append and never sends a partial batch under the same key', async t => {
  // Node 22 predates native Web Locks. Use a serialized stand-in there.
  if (!navigator.locks) {
    let last = Promise.resolve();
    Object.defineProperty(navigator, 'locks', { configurable: true, value: {
      request(name, run) { assert.equal(name, daysKey); return last = last.then(run); },
    } });
    t.after(() => { delete navigator.locks; });
  }
  const { store, snapshot, reopen } = personalDays();
  store.save(snapshot, ['day0', 'day1']);
  store.confirm('visit0', '2038-03-20');
  const key = store.read().pending.key;
  let result;
  const calls = [];
  await navigator.locks.request(daysKey, async () => {
    result = reconcileDays(store, async action => {
      calls.push(action);
      return snapshot;
    });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls, ['load']);
    reopen().confirm('visit1', '2038-03-21');
  });
  assert.equal(await result, 'changed');
  assert.equal(store.read().sealed, false);
  assert.equal(store.read().pending.key, key);
  assert.deepEqual(store.read().pending.operation.completions.map(row => row.visitId), ['visit0', 'visit1']);
});

test('changed editor permissions require a reviewed fresh scope, including a second change before approval', async () => {
  const { store, snapshot } = personalDays();
  const original = snapshot.scope;
  store.save(snapshot, ['day0']);
  store.confirm('visit0', '2038-03-20');
  const before = store.read();
  const writes = [];
  const request = async (action, { scope, input }) => {
    if (action === 'apply') {
      writes.push({ scope, input });
      snapshot.trip.visitFacts.push(...input.operation.completions);
      snapshot.trip.revision++;
    }
    return snapshot;
  };
  snapshot.continuity = original;
  snapshot.scope = 'b'.repeat(64);
  const first = {};
  assert.equal(await reconcileDays(store, request, true, false, first), 'conflict');
  assert.equal(first.offer.scope, snapshot.scope);
  assert.deepEqual(store.read().pending, before.pending);
  const second = { approved: first.offer };
  snapshot.scope = 'c'.repeat(64);
  assert.equal(await reconcileDays(store, request, true, false, second), 'conflict');
  assert.equal(second.offer.scope, snapshot.scope);
  assert.equal(writes.length, 0);
  assert.equal(await reconcileDays(store, request, true, false, { approved: second.offer }), 'confirmed');
  assert.equal(writes.length, 1);
  assert.equal(writes[0].scope, snapshot.scope);
  assert.notEqual(writes[0].input.key, before.pending.key);
  assert.equal(store.read().snapshot.continuity, original);
  assert.equal(store.read().savedAt, before.savedAt);
});

test('a fresh editor grant cannot replay a sealed request or bypass role, account or invitation loss', async () => {
  for (const reason of ['sealed', 'viewer', 'account', 'reinvite']) {
    const { store, snapshot } = personalDays();
    snapshot.continuity = 'c'.repeat(64);
    store.save(snapshot, ['day0']);
    store.confirm('visit0', '2038-03-20');
    const before = store.read();
    if (reason === 'sealed') store.replace(before, { ...before, sealed: true });
    if (reason === 'viewer') snapshot.role = 'viewer';
    if (reason === 'account') snapshot.continuity = 'd'.repeat(64);
    if (reason === 'reinvite') delete snapshot.continuity;
    snapshot.scope = 'b'.repeat(64);
    const review = {};
    const status = await reconcileDays(store, async action => {
      assert.equal(action, 'load');
      return snapshot;
    }, true, false, review);
    assert.equal(review.offer, undefined);
    if (reason === 'sealed') {
      assert.equal(status, 'conflict');
      assert.equal(store.read().sealed, true);
      assert.deepEqual(store.read().pending, before.pending);
    } else {
      assert.equal(status, 'denied');
      assert.equal(store.read(), null);
    }
  }
});

for (const multiple of [false, true]) test('Today keeps trip completion outside the strict ' +
  (multiple ? 'selected-days record' : 'single-day record'), () => {
  const { storage, values, snapshot } = personalDays();
  const slot = multiple ? daysKey : 'travel-planner:single-day:v1';
  const timing = slot + ':approach';
  const day = multiple ? ['day0'] : 'day0';
  const now = Date.parse('2038-03-20T06:30Z');
  const reopen = () => (multiple ? deviceDays : offlineStore)(storage, () => now);
  const state = () => todayPlan(reopen().read().snapshot.trip, now).state;
  const cache = reopen();
  cache.save(snapshot, day);
  const original = values.get(slot);
  assert.equal(state(), 'next');
  snapshot.trip.completed = true;
  cache.refresh(snapshot);
  assert.equal(state(), 'completed');
  assert.equal(values.get(slot), original);
  const saved = JSON.parse(values.get(timing));
  assert.equal(saved.completed, true);
  assert.doesNotMatch(values.get(timing), /hidden|Tower|day0|planning/);
  for (const patch of [{ completed: 'true' }, { selection: 'other' }, { revision: 0 }]) {
    values.set(timing, JSON.stringify({ ...saved, ...patch }));
    assert.equal(state(), 'next');
    assert.equal(values.get(slot), original);
  }
  values.delete(timing);
  cache.refresh(snapshot);
  assert.equal(state(), 'completed');
  delete snapshot.trip.completed;
  cache.refresh(snapshot);
  assert.equal(state(), 'next');
  assert.ok(!values.has(timing));
  const invalid = JSON.parse(original);
  invalid.snapshot.trip.completed = true;
  values.set(slot, JSON.stringify(invalid));
  assert.equal(reopen().read(), null);
});

test('saved days preserve bounded transfer durations without importing route details', () => {
  for (const lead of [0, 25, 1440, -1, 1441, 2.5, '20', null]) {
    const { snapshot, cache } = setup();
    Object.assign(snapshot.trip.days[0].visits[0], { lead, origin: 'private origin', price: 45 });
    const device = personalDays();
    cache.save(snapshot, 'day0');
    device.store.save(snapshot, ['day0']);
    for (const stored of [cache.read(), device.reopen().read()]) {
      const stop = stored.snapshot.trip.days[0].visits[0];
      assert.equal(stop.lead, [0, 25, 1440].includes(lead) ? lead : undefined);
      assert.doesNotMatch(JSON.stringify(stop), /origin|price/);
    }
  }
});

test('a new selection in a different tab clears previous expiry notices before removal or revocation', async () => {
  for (const revoked of [false, true]) {
    const { snapshot, store, reopen, advance } = personalDays();
    store.save(snapshot, ['day0']);
    store.confirm('visit0', '2038-03-20');
    advance(86400000);
    assert.equal(store.read(), null);
    assert.equal(store.expiry(), 'expired-pending');
    reopen().save(snapshot, ['day1']);
    assert.ok(store.read());
    if (revoked) {
      const denied = await reconcileDays(store, async () => { throw { status: 403 }; });
      assert.equal(denied, 'denied');
    } else store.clear();
    assert.equal(store.read(), null);
    assert.equal(store.expiry(), undefined);
  }
});

test('a pre-Today reader can reopen an upgraded selection and append to its untouched queue', async () => {
  const { store, snapshot, reopen, values, advance } = personalDays();
  store.save(snapshot, ['day0', 'day1']);
  const original = store.read();
  snapshot.trip.revision++;
  Object.assign(snapshot.trip.days[0].visits[0], { lead: 14 });
  assert.equal(store.refresh(snapshot), 'ready');
  store.confirm('visit0', '2038-03-20');
  const expected = store.read().pending;
  const legacy = JSON.parse(values.get(daysKey));
  assert.equal(legacy.savedAt, original.savedAt);
  assert.deepEqual(legacy.snapshot.trip.days, original.snapshot.trip.days);
  legacy.pending.operation.completions.push({ visitId: 'visit1', actualDate: '2038-03-21' });
  values.set(daysKey, JSON.stringify(legacy));
  assert.equal(reopen().read().pending.key, expected.key);
  assert.equal(reopen().read().snapshot.trip.days[0].visits[0].lead, 14);
  assert.equal(reopen().read().pending.operation.completions.length, 2);
  const extra = [...values].find(([key]) => key !== daysKey);
  assert.doesNotMatch(extra[1], /Tower|Pier|visit0|visit1|Time|hidden|day0|day1|Other day/);
  values.set(extra[0], 'broken');
  assert.deepEqual(reopen().read().pending, legacy.pending);
  advance(86400000);
  assert.equal(reopen().read(), null);
  assert.equal(values.size, 0);
});

test('route changes still require explicit review, while a changed stop zone blocks resubmission', async () => {
  for (const field of ['lead', 'zone', 'timeZone']) {
    const { store, snapshot } = personalDays();
    const stop = snapshot.trip.days[0].visits[0];
    Object.assign(stop, { zone: 'Europe/Paris', timeZone: '', lead: 10 });
    store.save(snapshot, ['day0']);
    store.confirm('visit0', '2038-03-20');
    const queued = store.read().pending;
    snapshot.trip.revision++;
    stop[field] = field === 'lead' ? 20 : 'Europe/London';
    const review = {};
    const actions = [];
    const request = async (action, { input }) => {
      actions.push(action);
      if (input) {
        assert.deepEqual(input.operation, queued.operation);
        snapshot.trip.visitFacts.push(...input.operation.completions);
        snapshot.trip.revision++;
      }
      return snapshot;
    };
    assert.equal(await reconcileDays(store, request, false, false, review), 'conflict');
    assert.deepEqual(actions, ['load']);
    assert.deepEqual(store.read().pending, queued);
    if (field === 'timeZone') {
      assert.equal(review.offer, undefined);
      continue;
    }
    assert.equal(review.offer.revision, snapshot.trip.revision);
    assert.equal(await reconcileDays(store, request, false, false, { approved: review.offer }), 'confirmed');
    assert.deepEqual(actions, ['load', 'load', 'apply']);
    assert.equal(store.read().snapshot.trip.days[0].visits[0][field], stop[field]);
  }
});

test('an unavailable timing cache cannot block an unsent visit or introduce stale advice', async () => {
  const { snapshot, store, storage, values } = personalDays();
  const stop = snapshot.trip.days[0].visits[0];
  Object.assign(stop, { zone: 'Europe/London', timeZone: '', lead: 25 });
  store.save(snapshot, ['day0']);
  const key = [...values.keys()].find(k => k !== daysKey);
  const old = values.get(key);
  assert.deepEqual(JSON.parse(old).estimates, [[25, 'Europe/London']]);
  assert.doesNotMatch(old, /Pier|Tower|visit0|day0/);
  snapshot.trip.revision++;
  store.refresh(snapshot);
  values.set(key, old);
  assert.equal(store.read().snapshot.trip.days[0].visits[0].lead, undefined);
  const write = storage.setItem;
  storage.setItem = (id, raw) => {
    if (id === key) throw new Error('No space');
    write(id, raw);
  };
  store.save(snapshot, ['day0']);
  store.confirm('visit0', '2038-03-20');
  values.set(key, old);
  assert.equal(store.read().snapshot.trip.days[0].visits[0].lead, undefined);
  assert.equal(store.read().pending.operation.completions.length, 1);
  store.clear();
  assert.equal(values.size, 0);
});

test('a previous self-hosted single-day reader can reopen a refreshed copy and queue one visit', () => {
  const { snapshot, cache, pending, reopen, value } = setup();
  cache.save(snapshot, 'day0');
  const initial = JSON.parse(value());
  snapshot.trip.days[0].visits[0].lead = 26;
  cache.refresh(snapshot);
  assert.deepEqual(JSON.parse(value()), initial);
  cache.queue(pending, snapshot.scope);
  assert.deepEqual(JSON.parse(value()).snapshot, initial.snapshot);
  const current = reopen().read();
  assert.equal(current.snapshot.trip.days[0].visits[0].lead, 26);
  assert.deepEqual(current.pending, pending);
});

test('an inferred zone never becomes explicit when timing data is missing during review', async () => {
  for (const loss of ['removed', 'full', 'broken']) {
    const { store, reopen, storage, snapshot, values } = personalDays();
    const stop = snapshot.trip.days[0].visits[0];
    Object.assign(stop, { zone: 'Europe/London', timeZone: '', lead: 14 });
    const key = daysKey + ':approach';
    if (loss === 'full') {
      const write = storage.setItem;
      storage.setItem = (name, raw) => {
        if (name === key) throw new Error('Full');
        write(name, raw);
      };
    }
    store.save(snapshot, ['day0']);
    store.confirm('visit0', '2038-03-20');
    const expected = store.read().pending;
    if (loss === 'removed') values.delete(key);
    if (loss === 'broken') values.set(key, 'corrupt');
    const copy = reopen();
    snapshot.trip.revision++;
    stop.zone = 'Europe/Paris';
    const review = {};
    assert.equal(await reconcileDays(copy, async action => {
      assert.equal(action, 'load');
      return snapshot;
    }, false, false, review), 'conflict');
    assert.equal(review.offer?.revision, snapshot.trip.revision, loss);
    assert.equal(JSON.parse(values.get(daysKey)).snapshot.trip.days[0].visits[0].timeZone, '');
    assert.deepEqual(copy.read().pending, expected);
    const writes = [];
    assert.equal(await reconcileDays(copy, async (action, { input }) => {
      if (action === 'apply') {
        writes.push(input);
        snapshot.trip.visitFacts.push(...input.operation.completions);
        snapshot.trip.revision++;
      }
      return snapshot;
    }, false, false, { approved: review.offer }), 'confirmed');
    assert.equal(writes.length, 1);
    assert.deepEqual(writes[0].operation, expected.operation);
  }
});

test('receipt review keeps a viewer projection and expiry only with continuous read access', async () => {
  const { snapshot, store } = personalDays();
  snapshot.role = 'viewer';
  store.save(snapshot, ['day0']);
  const original = store.read();
  snapshot.continuity = snapshot.scope;
  for (const token of ['b', 'c']) {
    snapshot.scope = token.repeat(64);
    snapshot.trip.revision++;
    snapshot.trip.days[0].visits[0].name = 'Square ' + token;
    assert.equal(await reconcileDays(store, async action => {
      assert.equal(action, 'load');
      return snapshot;
    }, true), 'ready');
    const saved = store.read();
    assert.equal(saved.savedAt, original.savedAt);
    assert.equal(saved.selection, original.selection);
    assert.equal(saved.snapshot.trip.days[0].visits[0].name, 'Square ' + token);
    assert.equal(saved.snapshot.trip.expenses, undefined);
    assert.equal(saved.snapshot.continuity, undefined);
    assert.throws(() => store.confirm('visit0', '2038-03-20'));
  }
  delete snapshot.continuity;
  snapshot.scope = 'd'.repeat(64);
  assert.equal(await reconcileDays(store, async () => snapshot, true), 'denied');
  assert.equal(store.read(), null);
});

test('receipt review reopens only a batch explicitly rejected after a missing receipt', async () => {
  for (const [where, status, uncommitted, expected] of [
    ['apply', 409, true, true], ['apply', 422, true, true],
    ['apply', 409, false, false], ['apply', 422, false, false],
    ['apply', 503, true, false], ['apply', 408, true, false], ['load', 409, true, false],
  ]) {
    const { snapshot, store } = personalDays();
    store.save(snapshot, ['day0']);
    store.confirm('visit0', '2038-03-20');
    const queued = store.read().pending;
    // A lost response leaves an immutable request, even on the next load.
    assert.equal(await reconcileDays(store, async action => {
      if (action === 'load') return snapshot;
      throw new Error('Lost reply');
    }), 'waiting');
    assert.equal(store.read().sealed, true);
    const request = async action => {
      if (action === where) throw Object.assign(new Error('Rejected'), { status, uncommitted });
      return snapshot;
    };
    await reconcileDays(store, request);
    const record = store.read();
    assert.equal(record.sealed, !expected, where + ' ' + status);
    assert.deepEqual(record.pending, queued);
    if (!expected) continue;
    assert.equal(record.conflict, true);
    snapshot.trip.revision++;
    const review = {};
    assert.equal(await reconcileDays(store, async action => {
      assert.equal(action, 'load');
      return snapshot;
    }, false, false, review), 'conflict');
    assert.equal(review.offer.revision, snapshot.trip.revision);
    assert.deepEqual(store.read().pending, queued);
  }
});

test('absent selection after another tab removes a copy does not imply the saved dates changed', async () => {
  const { snapshot, store, reopen } = personalDays();
  const failed = () => assert.fail('Nothing to authorize');
  assert.equal(await reconcileDays(store, failed, true, true), 'absent');
  store.save(snapshot, ['day0']);
  assert.ok(store.read());
  reopen().clear();
  assert.equal(await reconcileDays(store, failed), 'absent');
  store.save(snapshot, ['day0']);
  snapshot.trip.days[0].date = '2038-04-01';
  snapshot.trip.revision++;
  assert.equal(await reconcileDays(store, async () => snapshot), 'removed');
  assert.equal(await reconcileDays(store, failed), 'absent');
});

test('starting either reader removes only orphaned estimates left by a previous cached release', () => {
  const oldKey = 'travel-planner:single-day:v1';
  for (const active of [oldKey, daysKey]) for (const elapsed of [0, 1]) {
    const { storage, values, snapshot } = personalDays();
    Object.assign(snapshot.trip.days[0].visits[0], { lead: 15, timeZone: '', zone: 'Europe/Paris' });
    let now = 1000;
    const clock = () => now;
    const open = () => active === oldKey ? offlineStore(storage, clock) : deviceDays(storage, clock);
    const other = active === oldKey ? daysKey : oldKey;
    if (active === oldKey) open().save(snapshot, 'day0');
    else open().save(snapshot, ['day0']);
    values.set(other + ':approach', 'orphan');
    now += elapsed;
    const store = open();
    assert.equal(values.has(other + ':approach'), false);
    assert.equal(store.read().snapshot.trip.days[0].visits[0].lead, 15);
    // An older reader can remove the selection directly. A later read of
    // a multi-day selection also records a separate clock observation.
    const stamps = active === daysKey && elapsed
      ? [[daysKey + ':clock', JSON.stringify([1000, now])]] : [];
    storage.removeItem(active);
    assert.equal(values.has(active + ':approach'), true);
    assert.equal(values.size, 1 + stamps.length);
    open();
    assert.deepEqual([...values], stamps);
    store.clear();
    assert.equal(values.size, 0);
  }
});

test('empty day zones survive reload without changing the single-day or queued multi-day payload', () => {
  const single = setup();
  Object.assign(single.snapshot.trip.days[1], { visits: [], timeZone: 'America/Bogota' });
  single.cache.save(single.snapshot, 'day1');
  assert.equal(single.reopen().read().snapshot.trip.days[0].timeZone, 'America/Bogota');
  assert.deepEqual(JSON.parse(single.value()).snapshot.trip.days[0], {
    dayId: 'day1', offset: 1, date: '2038-03-21', visits: [],
  });
  const { snapshot, store, reopen, values } = personalDays();
  snapshot.trip.days[0].timeZone = 'Europe/London';
  Object.assign(snapshot.trip.days[1], { visits: [], timeZone: 'Europe/Paris', origin: 'Private house' });
  snapshot.trip.days[2].timeZone = 'Asia/Tokyo';
  store.save(snapshot, ['day0', 'day1']);
  store.confirm('visit0', '2038-03-20');
  const current = reopen().read();
  assert.equal(current.snapshot.trip.days[0].timeZone, undefined);
  assert.equal(current.snapshot.trip.days[1].timeZone, 'Europe/Paris');
  assert.deepEqual(JSON.parse(values.get(daysKey)).snapshot.trip.days[1], {
    dayId: 'day1', offset: 1, date: '2038-03-21', visits: [],
  });
  assert.doesNotMatch([...values.values()].join(''), /London|Private|Tokyo/);
  const key = daysKey + ':approach';
  const timing = JSON.parse(values.get(key));
  assert.deepEqual(timing.zones, [null, 'Europe/Paris']);
  for (const patch of [{ zones: [null] }, { zones: ['UTC', 'Private house'] }, { zones: [null, '+09:00'] },
    { selection: 'changed' }, { revision: 999 }]) {
    values.set(key, JSON.stringify({ ...timing, ...patch }));
    const copy = reopen().read();
    assert.ok(copy.snapshot.trip.days.every(day => !day.timeZone));
    assert.deepEqual(copy.pending, current.pending);
  }
  values.delete(key);
  assert.ok(store.replace(current, { ...current, sealed: true }));
  assert.deepEqual(reopen().read().pending, current.pending);
});

test('reader keeps an unsent batch editable after a failed check and locks the exact sent batch through a reload', async () => {
  for (const interrupted of ['load', 'apply']) {
    const { store, snapshot, reopen } = personalDays();
    store.save(snapshot, ['day0', 'day1']);
    store.confirm('visit0', '2038-03-20');
    const original = store.read().pending;
    const result = await reconcileDays(store, async action => {
      if (action === interrupted) throw Object.assign(new Error(), { status: 503 });
      assert.equal(action, 'load');
      return structuredClone(snapshot);
    });
    assert.equal(result, 'waiting');
    const next = reopen();
    assert.deepEqual(next.read().pending, original);
    if (interrupted === 'load') {
      assert.equal(next.read().sealed, false);
      next.confirm('visit1', '2038-03-21');
      assert.equal(next.read().pending.key, original.key);
      assert.equal(next.read().pending.operation.completions.length, 2);
    } else {
      assert.equal(next.read().sealed, true);
      assert.throws(() => next.confirm('visit1', '2038-03-21'));
      assert.deepEqual(next.read().pending, original);
    }
  }
});

test('selected days reject a large backward correction even after the original save time', () => {
  const { snapshot, store, reopen, advance, values } = personalDays();
  store.save(snapshot, ['day0']);
  store.confirm('visit0', '2038-03-20');
  advance(20 * 3600000);
  const observed = store.read();
  advance(-300000);
  assert.deepEqual(reopen().read(), observed);
  advance(-1);
  const reader = reopen();
  assert.equal(reader.read(), null);
  assert.equal(reader.expiry(), 'clock');
  assert.equal(values.size, 0);
  reader.save(snapshot, ['day0']);
  advance(10000);
  assert.ok(reopen().read());
  reader.clear();
  assert.equal(values.size, 0);
});

test('replacing a saved selection preserves the new queue when an older removal is confirmed', () => {
  const { snapshot, store, reopen } = personalDays();
  store.save(snapshot, ['day0', 'day1']);
  store.confirm('visit0', '2038-03-20');
  const old = store.read();
  reopen().confirm('visit1', '2038-03-21');
  assert.equal(store.replace(old, null), false);
  assert.equal(store.read().pending.operation.completions.length, 2);
});

test('reader isolation refreshes a changed viewer grant without a trip revision', () => {
  const { snapshot, store, advance } = personalDays();
  snapshot.role = 'viewer';
  snapshot.trip.days[0].visits[0].fixed = true;
  store.save(snapshot, ['day0']);
  const original = store.read();
  advance(15000);
  snapshot.continuity = snapshot.scope;
  snapshot.scope = 'b'.repeat(64);
  snapshot.trip.days[0].visits[0].fixed = false;
  store.refresh(snapshot);
  const saved = store.read();
  assert.equal(saved.snapshot.trip.days[0].visits[0].fixed, false);
  assert.equal(saved.savedAt, original.savedAt);
  assert.equal(saved.selection, original.selection);
  assert.equal(saved.snapshot.trip.revision, original.snapshot.trip.revision);
  snapshot.trip.revision--;
  snapshot.trip.days[0].visits[0].fixed = true;
  store.refresh(snapshot);
  assert.deepEqual(store.read(), saved);
});

test('an interrupted access check distinguishes an empty selection from a waiting confirmation', async () => {
  const { store, snapshot } = personalDays();
  store.save(snapshot, ['day0']);
  const original = store.read();
  for (const status of [429, 503, undefined]) {
    const fail = async () => { throw Object.assign(new Error(), { status }); };
    assert.equal(await reconcileDays(store, fail), 'unchecked');
    assert.deepEqual(store.read(), original);
  }
});

for (const condition of ['changed permissions', 'uncertain rejection', 'partial', 'different date', 'removed member']) {
  test('sealed receipt fallback checks all dates without a write after ' + condition, async () => {
    const { store, snapshot, reopen } = personalDays();
    store.save(snapshot, ['day0', 'day1']);
    store.confirm('visit0', '2038-03-20');
    store.confirm('visit1', '2038-03-21');
    const original = store.read();
    const result = structuredClone(snapshot);
    const uncertain = condition === 'uncertain rejection';
    const status = await reconcileDays(store, async action => {
      if (action === 'load') return snapshot;
      result.trip.revision++;
      result.trip.factsRevision += 2;
      result.trip.visitFacts.push(...structuredClone(original.pending.operation.completions));
      if (uncertain) throw Object.assign(new Error(), { status: 422 });
      throw new Error('Lost response');
    }, true);
    assert.equal(status, uncertain ? 'conflict' : 'waiting');
    if (!uncertain) {
      result.scope = 'b'.repeat(64);
      if (condition !== 'removed member') result.continuity = snapshot.scope;
    }
    if (condition === 'different date') result.trip.visitFacts.at(-1).actualDate = '2038-03-22';
    if (condition === 'partial') result.trip.visitFacts.pop();
    const calls = [];
    const outcome = await reconcileDays(reopen(), async action => { calls.push(action); return result; }, true);
    assert.deepEqual(calls, ['load']);
    if (condition === 'removed member') {
      assert.equal(outcome, 'denied-sealed');
      assert.equal(store.read(), null);
    } else if (['partial', 'different date'].includes(condition)) {
      assert.equal(outcome, 'conflict');
      assert.deepEqual(store.read().pending, original.pending);
      assert.equal(store.read().sealed, true);
    } else {
      assert.equal(outcome, 'confirmed');
      const current = store.read();
      assert.equal(current.snapshot.scope, result.scope);
      assert.equal(current.pending, null);
      assert.equal(current.sealed, false);
      assert.equal(current.conflict, false);
      assert.equal(current.savedAt, original.savedAt);
      assert.equal(current.snapshot.trip.visitFacts.length, 2);
    }
  });
}

for (const role of ['owner', 'editor', 'viewer']) test('same-revision timing is restored without renewing or replacing ' + role + ' days', () => {
  const { snapshot, store, values, reopen, advance } = personalDays();
  snapshot.role = role;
  const first = snapshot.trip.days[0].visits[0];
  first.timeZone = '';
  store.save(snapshot, ['day0']);
  const original = values.get(daysKey);
  const timing = daysKey + ':approach';
  assert.equal(values.has(timing), false);
  Object.assign(first, { lead: 12, zone: 'Europe/Paris' });
  advance(60000);
  for (const loss of ['older reader', 'evicted']) {
    if (loss === 'evicted') values.delete(timing);
    const reader = reopen();
    assert.equal(reader.refresh(snapshot), 'ready');
    assert.equal(values.get(daysKey), original);
    const refreshed = reopen().read().snapshot.trip.days[0].visits[0];
    assert.equal(refreshed.zone, first.zone);
    assert.equal(refreshed.lead, 12);
    assert.equal(reader.refresh(snapshot), undefined);
  }
  if (role === 'viewer') return;
  store.confirm('visit0', '2038-03-20');
  const queued = values.get(daysKey);
  values.delete(timing);
  store.refresh(snapshot);
  assert.equal(values.get(daysKey), queued);
  assert.equal(values.has(timing), false);
});

function trackSelectionWrites(storage) {
  const writes = [];
  for (const method of ['setItem', 'removeItem']) {
    const original = storage[method];
    storage[method] = (key, ...args) => {
      writes.push(key);
      return original(key, ...args);
    };
  }
  return writes;
}

for (const role of ['editor', 'owner', 'viewer']) test('an inferred route clock settles after one timing repair for ' + role, () => {
  const { store, storage, values, reopen } = personalDays();
  const date = '2038-03-20';
  let trip = createTrip({ title: 'Local walk', startDate: date, endDate: date });
  const [{ dayId }] = trip.days;
  trip = addVisit(trip, dayId, { name: 'Pier', time: '08:00', mode: 'walking' });
  const [{ visitId }] = trip.days[0].visits;
  trip = configureRoute(trip, { days: [{ dayId, timeZone: 'europe/paris', origin: 'Private point' }],
    legs: [{ dayId, fromId: null, toId: visitId, mode: 'walking', minutes: 20 }] });
  const live = { scope: 'a'.repeat(64), role, trip: sharedView(trip, role) };
  assert.equal(live.trip.days[0].visits[0].zone, 'europe/paris');
  store.save(live, [dayId]);
  const timing = daysKey + ':approach';
  const raw = values.get(daysKey);
  assert.doesNotMatch(raw, /paris|Private point|"lead"|"zone"/i);
  values.delete(timing);
  assert.equal(reopen().refresh(live), 'ready');
  assert.equal(values.get(daysKey), raw);
  const estimates = values.get(timing);
  assert.deepEqual(JSON.parse(estimates).estimates, [[20, 'Europe/Paris']]);
  assert.doesNotMatch(estimates, /Private point|Pier/);
  const writes = trackSelectionWrites(storage);
  for (const reader of [store, reopen()]) {
    assert.equal(reader.refresh(live), undefined);
    const stop = reader.read().snapshot.trip.days[0].visits[0];
    assert.equal(stop.zone, 'Europe/Paris');
    assert.equal(stop.timeZone, '');
    assert.equal(stop.lead, 20);
  }
  assert.deepEqual(writes, []);
  assert.equal(values.get(daysKey), raw);
  if (role === 'viewer') return;
  store.confirm(visitId, date);
  const queued = values.get(daysKey);
  const pending = store.read().pending;
  writes.length = 0;
  live.trip.days[0].visits[0].zone = 'America/Lima';
  assert.equal(reopen().refresh(live), undefined);
  assert.deepEqual(writes, []);
  assert.equal(values.get(daysKey), queued);
  assert.equal(values.get(timing), estimates);
  assert.deepEqual(reopen().read().pending, pending);
});

test('unusable inferred clocks do not cause repeated writes or replace explicit stop clocks', () => {
  for (const zone of ['Not/AZone', '+09:00', 'x'.repeat(101), 'x'.repeat(301), null, 73, 'us/eastern']) {
    const { store, snapshot, storage, reopen, values } = personalDays();
    const [first, second] = snapshot.trip.days;
    Object.assign(first.visits[0], { timeZone: '', zone, lead: 0 });
    Object.assign(second.visits[0], { timeZone: 'europe/paris', zone, lead: 1440 });
    store.save(snapshot, ['day0', 'day1']);
    const original = values.get(daysKey);
    const writes = trackSelectionWrites(storage);
    const expected = zone === 'us/eastern'
      ? new Intl.DateTimeFormat('en', { timeZone: zone }).resolvedOptions().timeZone : undefined;
    for (const reader of [store, reopen()]) {
      assert.equal(reader.refresh(snapshot), undefined, zone);
      const [inferred, explicit] = reader.read().snapshot.trip.days.map(day => day.visits[0]);
      assert.equal(inferred.zone, expected);
      assert.equal(inferred.lead, 0);
      assert.equal(explicit.timeZone, 'europe/paris');
      assert.equal(explicit.zone, undefined);
      assert.equal(explicit.lead, 1440);
    }
    assert.equal(values.get(daysKey), original);
    assert.deepEqual(writes, []);
  }
});

test('a full timing store causes no false refresh and recovers without rewriting the selection', () => {
  const { snapshot, store, storage, reopen, values } = personalDays();
  const timing = daysKey + ':approach';
  const save = storage.setItem;
  let full = true;
  storage.setItem = (key, value) => {
    if (full && key === timing) throw new Error('No space for estimates');
    save(key, value);
  };
  const stop = snapshot.trip.days[0].visits[0];
  Object.assign(stop, { timeZone: '', zone: 'europe/paris', lead: 20 });
  store.save(snapshot, ['day0']);
  const original = values.get(daysKey);
  const writes = trackSelectionWrites(storage);
  for (const reader of [store, reopen()]) {
    assert.equal(reader.refresh(snapshot), undefined);
    assert.equal(reader.read().snapshot.trip.days[0].visits[0].zone, undefined);
  }
  assert.equal(values.get(daysKey), original);
  assert.ok(!writes.includes(daysKey));

  // A real authorization projection change must still reach the saved day.
  stop.fixed = true;
  assert.equal(store.refresh(snapshot), 'ready');
  assert.equal(reopen().read().snapshot.trip.days[0].visits[0].fixed, true);
  const locked = values.get(daysKey);
  writes.length = 0;
  full = false;
  assert.equal(store.refresh(snapshot), 'ready');
  assert.deepEqual(writes, [timing]);
  assert.equal(reopen().refresh(snapshot), undefined);
  assert.deepEqual(writes, [timing]);
  assert.equal(values.get(daysKey), locked);
  assert.equal(reopen().read().snapshot.trip.days[0].visits[0].zone, 'Europe/Paris');
});
