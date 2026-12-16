import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { createSyncClient } from '../sync/client.mjs';

const plan = revision => ({ scope: 'same-trip', role: 'editor', trip: { revision }, features: ['remoteMcp'] });
const failure = status => Object.assign(new Error('Unavailable'), { status });
const payment = { type: 'expense', expense: { expenseId: 'fare', amountMinor: 425 } };
const listening = () => new Promise(() => {});

function clock(t) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.UTC(2030, 0, 1) });
  return async ms => {
    t.mock.timers.tick(ms);
    await setImmediate();
  };
}

for (const status of [408, 429]) {
  test(status + ' during load and watch refreshes the plan and resumes listening', async t => {
    const tick = clock(t);
    const states = [];
    let reads = 0, watches = 0;
    const client = createSyncClient({
      onChange: state => states.push(state),
      request: async action => {
        if (action === 'load') {
          if (++reads === 1) throw failure(status);
          return plan(reads - 1);
        }
        if (++watches === 1) throw failure(status);
        return listening();
      },
    });
    t.after(client.close);
    await client.start();
    assert.equal(states.at(-1).phase, 'offline');
    await tick(999);
    assert.equal(reads, 1);
    await tick(1);
    assert.equal(states.at(-1).phase, 'offline');
    assert.equal(states.at(-1).trip.revision, 1);
    await tick(2000);
    assert.equal(states.at(-1).phase, 'confirmed');
    assert.equal(states.at(-1).trip.revision, 2);
    assert.equal(watches, 2);
  });

  test(status + ' preserves an unacknowledged write until the same request succeeds', async t => {
    const tick = clock(t);
    const writes = [], queue = [];
    let state;
    const client = createSyncClient({
      onChange: next => { state = next; },
      onPending: (item, scope, key) => queue.push(item ?? key),
      request: async (action, input) => {
        if (action === 'load') return plan(1);
        if (action === 'watch') return listening();
        writes.push(structuredClone(input));
        if (writes.length === 1) throw failure(status);
        return plan(2);
      },
    });
    t.after(client.close);
    await client.start();
    await client.apply(payment);
    assert.equal(state.phase, 'pending');
    assert.deepEqual(queue, [writes[0].input]);
    await tick(1000);
    assert.deepEqual(writes, [writes[0], writes[0]]);
    assert.equal(writes[1].input.operation.expense.expenseId, 'fare');
    assert.deepEqual(queue, [writes[0].input, writes[0].input.key]);
    assert.equal(state.phase, 'confirmed');
    assert.equal(state.trip.revision, 2);
  });
}

test('retry timing respects seconds and HTTP dates, ignores malformed hints and caps excessive waits', async t => {
  const tick = clock(t);
  const at = Date.now();
  const hints = ['3', new Date(at + 8000).toUTCString(), '-10', '999999999999'];
  const reads = [];
  t.mock.method(globalThis, 'fetch', async (_, { body }) => {
    if (JSON.parse(body).action === 'watch') return listening();
    reads.push(Date.now() - at);
    return hints.length ? new Response(null, { status: 429, headers: { 'Retry-After': hints.shift() } })
      : Response.json(plan(1));
  });
  const client = createSyncClient();
  t.after(client.close);
  await client.start();
  await tick(2000);
  await client.retry();
  assert.deepEqual(reads, [0]);
  await tick(1000);
  await tick(5000);
  await tick(4000);
  await tick(299999);
  assert.deepEqual(reads, [0, 3000, 8000, 12000]);
  await tick(1);
  assert.equal(reads.at(-1), 312000);
});

test('reconnecting respects a long server wait and resumes after an explicit pause', async t => {
  const tick = clock(t);
  const at = Date.now(), reads = [];
  let state;
  const client = createSyncClient({
    onChange: next => { state = next; },
    request: async action => {
      if (action === 'watch') return listening();
      reads.push(Date.now() - at);
      if (reads.length === 1) throw Object.assign(failure(429), { retryAfter: '60' });
      if (reads.length === 2) throw Object.assign(failure(429), {
        retryAfter: new Date(at + 180000).toUTCString(),
      });
      return plan(2);
    },
  });
  t.after(client.close);
  await client.start();
  await tick(30000);
  assert.deepEqual(reads, [0]);
  client.disconnected();
  await tick(10000);
  await client.retry();
  await tick(19999);
  assert.deepEqual(reads, [0]);
  await tick(1);
  for (let i = 0; i < 3; i++) await tick(30000);
  assert.deepEqual(reads, [0, 60000]);
  client.disconnected();
  await tick(20000);
  await client.retry();
  await tick(9999);
  assert.deepEqual(reads, [0, 60000]);
  await tick(1);
  assert.deepEqual(reads, [0, 60000, 180000]);
  assert.equal(state.phase, 'confirmed');
  assert.equal(state.trip.revision, 2);
});

test('disconnect pauses queued work and close prevents later requests or state changes', async t => {
  const tick = clock(t);
  const calls = [];
  const late = Promise.withResolvers();
  let state;
  const client = createSyncClient({
    onChange: next => { state = next; },
    request: async action => {
      calls.push(action);
      if (action === 'load') return plan(1);
      if (action === 'watch') throw failure(429);
      return late.promise;
    },
  });
  await client.start();
  client.disconnected();
  const queued = client.apply(payment);
  await tick(60000);
  assert.deepEqual(calls, ['load', 'watch']);
  await queued;
  const attempt = client.retry();
  client.close();
  late.resolve(plan(2));
  await attempt;
  await tick(60000);
  await client.retry();
  assert.equal(state.phase, 'closed');
  assert.deepEqual(calls, ['load', 'watch', 'apply']);
});

test('access denial ends retries and a validation failure never resubmits an edit', async t => {
  const tick = clock(t);
  for (const status of [401, 403, 409, 422]) {
    const phases = [];
    let writes = 0;
    const client = createSyncClient({
      onChange: state => phases.push(state.phase),
      request: async action => {
        if (action === 'load') return plan(1);
        if (action === 'watch') return listening();
        if (++writes === 1) throw failure(408);
        throw failure(status);
      },
    });
    await client.start();
    await client.apply(payment);
    await tick(1000);
    await tick(60000);
    assert.equal(writes, 2);
    if (status === 401 || status === 403) {
      await client.retry();
      assert.equal(phases.at(-1), 'denied');
    } else {
      assert.deepEqual(phases.slice(-2), [status === 409 ? 'conflict' : 'rejected', 'confirmed']);
    }
    client.close();
  }
});
