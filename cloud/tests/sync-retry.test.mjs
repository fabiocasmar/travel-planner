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

test('an initially hidden client waits for visibility and connectivity in either order', async t => {
  const calls = [];
  const client = createSyncClient({
    request: async action => {
      calls.push(action);
      return action === 'watch' ? listening() : plan(1);
    },
  });
  t.after(client.close);
  client.setHidden(true);
  await client.start();
  client.disconnected();
  await client.setHidden(false);
  assert.deepEqual(calls, []);
  await Promise.all([client.connected(), client.connected(), client.setHidden(false)]);
  await client.retry();
  assert.deepEqual(calls, ['load', 'watch']);
  client.setHidden(true);
  client.disconnected();
  await client.retry();
  assert.deepEqual(calls, ['load', 'watch']);
  await client.setHidden(false);
  assert.deepEqual(calls, ['load', 'watch', 'load', 'watch']);
});

test('hiding cancels a watch or a reload and a late response cannot replace the new listener', async t => {
  const calls = [], confirmed = [];
  const client = createSyncClient({
    onConfirmed: snapshot => confirmed.push(snapshot.trip.revision),
    request: (action, { scope, input }, signal) => {
      const reply = Promise.withResolvers();
      calls.push({ action, scope, input, signal, ...reply });
      return reply.promise;
    },
  });
  t.after(client.close);
  const start = client.start();
  calls[0].resolve(plan(1));
  await start;
  client.setHidden(true);
  assert.ok(calls[1].signal.aborted);
  calls[1].resolve({ changed: true });
  await setImmediate();
  assert.equal(calls.length, 2);

  const first = client.setHidden(false);
  assert.equal(calls[2].scope, 'same-trip');
  assert.throws(() => client.apply(payment));
  await assert.rejects(client.preview({}));
  client.setHidden(true);
  assert.ok(calls[2].signal.aborted);
  const second = client.setHidden(false);
  calls[3].resolve(plan(4));
  await second;
  calls[2].resolve(plan(2));
  await first;
  assert.deepEqual(calls.map(c => c.action), ['load', 'watch', 'load', 'load', 'watch']);
  assert.deepEqual(calls[4].input, { role: 'editor', revision: 4 });
  assert.deepEqual(confirmed, [1, 4]);

  calls[4].resolve({ changed: true });
  await setImmediate();
  client.setHidden(true);
  assert.ok(calls[5].signal.aborted);
  calls[5].reject(failure(403));
  await setImmediate();
  const resume = client.setHidden(false);
  calls[6].resolve(plan(5));
  await resume;
  assert.deepEqual(confirmed, [1, 4, 5]);
  assert.deepEqual(calls.slice(5).map(c => c.action), ['load', 'load', 'watch']);
});

test('hidden retries never run in the background or shorten Retry-After on return', async t => {
  const tick = clock(t);
  const calls = [];
  const client = createSyncClient({
    request: async action => {
      calls.push(action);
      if (action === 'load') return plan(1);
      if (calls.length < 6) throw Object.assign(failure(429), { retryAfter: '60' });
      return listening();
    },
  });
  t.after(client.close);
  await client.start();
  await tick(0);
  client.setHidden(true);
  await tick(40000);
  await client.setHidden(false);
  await client.retry();
  await tick(19999);
  assert.deepEqual(calls, ['load', 'watch']);
  await tick(1);
  assert.deepEqual(calls, ['load', 'watch', 'load', 'watch']);
  client.setHidden(true);
  await tick(120000);
  assert.equal(calls.length, 4);
  await client.setHidden(false);
  assert.deepEqual(calls.slice(4), ['load', 'watch']);
});

test('a resume read never acknowledges an interrupted write or replays it before authorization', async t => {
  const tick = clock(t);
  const calls = [], queue = [], confirmations = [];
  let state;
  const client = createSyncClient({
    onChange: next => { state = next; },
    onConfirmed: snapshot => confirmations.push(snapshot.trip.revision),
    onPending: (pending, scope, key) => queue.push(pending ?? key),
    request: async (action, value, signal) => {
      calls.push({ action, value: structuredClone(value), signal });
      if (action === 'watch') return listening();
      if (calls.length === 3) return listening();
      if (calls.length === 4) throw failure(408);
      return plan(calls.length === 1 ? 1 : 2);
    },
  });
  t.after(client.close);
  await client.start();
  void client.apply(payment);
  client.setHidden(true);
  assert.ok(calls[2].signal.aborted);
  await client.setHidden(false);
  assert.deepEqual(calls.map(c => c.action), ['load', 'watch', 'apply', 'load']);
  const original = calls[2].value;
  assert.deepEqual(state.pending, original.input);
  assert.deepEqual(queue, [original.input]);
  await tick(1000);
  assert.deepEqual(calls.slice(4).map(c => c.action), ['load', 'apply', 'watch']);
  assert.deepEqual(calls[5].value, original);
  assert.deepEqual(confirmations, [1, 2]);
  assert.deepEqual(queue, [original.input, original.input.key]);
});

test('a restored completion removed during resume cannot be submitted after the scoped load', async t => {
  let valid = true;
  const calls = [];
  const pending = { key: 'saved', operation: { type: 'complete' } };
  const client = createSyncClient({
    canReplay: () => valid,
    request: async action => {
      calls.push(action);
      valid = false;
      return action === 'watch' ? listening() : plan(2);
    },
  });
  t.after(client.close);
  client.setHidden(true);
  await client.start({ snapshot: plan(1), pending });
  await client.setHidden(false);
  assert.deepEqual(calls, ['load', 'watch']);
});

for (const status of [401, 403]) {
  test('resume denial ' + status + ' clears the trip, pending work and future retries', async t => {
    const tick = clock(t);
    const calls = [], exits = [];
    let state;
    const client = createSyncClient({
      onChange: next => { state = next; },
      onExit: (reason, scope) => exits.push([reason, scope]),
      request: async (action, value) => {
        calls.push([action, value.scope]);
        if (action === 'watch') return listening();
        if (calls.length === 1) return plan(1);
        throw failure(status);
      },
    });
    await client.start();
    client.disconnected();
    await client.apply(payment);
    client.setHidden(true);
    await client.retry();
    await client.setHidden(false);
    await tick(60000);
    client.setHidden(true);
    await client.setHidden(false);
    await client.retry();
    assert.deepEqual(state, { phase: 'denied' });
    assert.deepEqual(exits, [['denied', 'same-trip']]);
    assert.deepEqual(calls, [['load', undefined], ['watch', 'same-trip'], ['load', 'same-trip']]);
  });
}

test('sign-out while refreshing prevents a late load from restoring private data', async () => {
  const calls = [];
  const delayed = Promise.withResolvers();
  let state;
  const client = createSyncClient({
    onChange: next => { state = next; },
    request: async action => {
      calls.push(action);
      if (action === 'signOut') return { ended: true };
      if (action === 'watch') return listening();
      return calls.length === 1 ? plan(1) : delayed.promise;
    },
  });
  await client.start();
  client.setHidden(true);
  const resume = client.setHidden(false);
  await client.signOut();
  delayed.resolve(plan(2));
  await resume;
  client.setHidden(true);
  await client.setHidden(false);
  assert.deepEqual(state, { phase: 'signedOut' });
  assert.deepEqual(calls, ['load', 'watch', 'load', 'signOut']);
});

test('a rejected resume read does not discard an edit and changed access prevents replay', async t => {
  for (const access of [{ role: 'viewer' }, { scope: 'other-trip' }]) {
    const calls = [], acknowledgements = [], confirmed = [];
    let state;
    const client = createSyncClient({
      onPending: (value, scope, key) => acknowledgements.push([value, scope, key]),
      onConfirmed: snapshot => confirmed.push(snapshot),
      onChange: next => { state = next; },
      request: async action => {
        calls.push(action);
        if (action === 'watch') return listening();
        if (calls.length === 1) throw failure(422);
        return { ...plan(2), ...access };
      },
    });
    t.after(client.close);
    client.setHidden(true);
    const pending = { key: 'original', operation: payment };
    await client.start({ snapshot: plan(1), pending });
    await client.setHidden(false);
    assert.deepEqual(state.pending, pending);
    assert.equal(state.phase, 'refreshFailed');
    assert.equal(state.refreshing, true);
    await client.retry();
    if (access.role === 'viewer') {
      assert.equal(confirmed.length, 1);
      assert.equal(confirmed[0].role, 'viewer');
      assert.deepEqual(calls, ['load', 'load', 'watch']);
      assert.deepEqual(acknowledgements, [[null, 'same-trip', 'original']]);
      assert.equal(state.pending, null);
      assert.equal(state.role, 'viewer');
      assert.equal(state.phase, 'confirmed');
      assert.equal(state.skippedEdit, true);
      assert.match(state.change, /view.only|read.only/i);
      assert.match(state.change, /not retried/i);
      assert.throws(() => client.apply(payment));
    } else {
      assert.deepEqual(confirmed, []);
      assert.deepEqual(calls, ['load', 'load']);
      assert.deepEqual(state, { phase: 'denied' });
    }
  }
});

test('manual Retry replaces a stalled write with the same key and ignores the old response', async t => {
  const stalled = Promise.withResolvers();
  const calls = [], confirmations = [];
  const client = createSyncClient({
    onConfirmed: value => confirmations.push(value.trip.revision),
    request: async (action, data, signal) => {
      calls.push({ action, data: structuredClone(data), signal });
      if (action === 'watch') return listening();
      if (action === 'load') return plan(1);
      return calls.length === 3 ? stalled.promise : plan(2);
    },
  });
  t.after(client.close);
  await client.start();
  const first = client.apply(payment);
  await client.connected();
  assert.equal(calls.length, 3);
  assert.equal(calls[2].signal.aborted, false);
  await client.retry();
  assert.ok(calls[2].signal.aborted);
  assert.deepEqual(calls.map(c => c.action), ['load', 'watch', 'apply', 'apply', 'watch']);
  assert.deepEqual(calls[3].data, calls[2].data);
  stalled.resolve(plan(1));
  await first;
  assert.deepEqual(confirmations, [1, 2]);
});

test('manual Retry can replace a stalled authorization read without bypassing Retry-After', async t => {
  const tick = clock(t);
  const calls = [], stalled = Promise.withResolvers();
  const client = createSyncClient({
    request: async (action, { scope }, signal) => {
      calls.push({ action, scope, signal });
      if (action === 'watch') return listening();
      if (calls.length === 3) return stalled.promise;
      if (calls.length === 4) throw Object.assign(failure(429), { retryAfter: '8' });
      return plan(1);
    },
  });
  t.after(client.close);
  await client.start();
  client.setHidden(true);
  const first = client.setHidden(false);
  await client.connected();
  assert.equal(calls.length, 3);
  assert.equal(calls[2].signal.aborted, false);
  await client.retry();
  assert.ok(calls[2].signal.aborted);
  assert.equal(calls[3].scope, 'same-trip');
  stalled.resolve(plan(3));
  await first;
  await client.retry();
  await tick(7999);
  assert.deepEqual(calls.map(c => c.action), ['load', 'watch', 'load', 'load']);
  await tick(1);
  assert.deepEqual(calls.slice(4).map(c => c.action), ['load', 'watch']);
});

test('a stale queued request keeps its original base and a single refresh supplies the conflict view', async t => {
  const actions = [], phases = [], writes = [];
  const pending = { key: 'original', operation: payment, base: { revision: 1 } };
  const client = createSyncClient({
    onChange: next => phases.push(next.phase),
    request: async (action, { input }) => {
      actions.push(action);
      if (action === 'apply') {
        writes.push(structuredClone(input));
        throw failure(409);
      }
      return action === 'watch' ? listening() : plan(2);
    },
  });
  t.after(client.close);
  client.setHidden(true);
  await client.start({ snapshot: plan(1), pending });
  await client.setHidden(false);
  await setImmediate();
  assert.deepEqual(actions, ['load', 'apply', 'watch']);
  assert.deepEqual(writes, [pending]);
  assert.deepEqual(phases.slice(-2), ['conflict', 'confirmed']);
});

test('signing out while hidden prevents a same-turn visibility event from reopening a trip', async () => {
  const calls = [];
  const client = createSyncClient({
    request: async action => {
      calls.push(action);
      if (action === 'signOut') return { ended: true };
      return action === 'watch' ? listening() : plan(1);
    },
  });
  await client.start();
  client.setHidden(true);
  const ending = client.signOut();
  await client.setHidden(false);
  await ending;
  assert.deepEqual(calls, ['load', 'watch', 'signOut']);
});

test('an access check rejection stays hidden across offline, online and visibility events until manual retry', async t => {
  let state;
  const calls = [];
  const client = createSyncClient({
    readSavedDay: () => ({ ...plan(1).trip, offlineDay: true }),
    onChange: next => { state = next; },
    request: async action => {
      calls.push(action);
      if (calls.length === 1) throw failure(422);
      return action === 'watch' ? listening() : plan(2);
    },
  });
  t.after(client.close);
  client.setHidden(true);
  await client.start({ snapshot: plan(1) });
  await client.setHidden(false);
  assert.equal(state.phase, 'refreshFailed');
  client.disconnected();
  assert.equal(state.showSavedDay, false);
  assert.equal(state.phase, 'refreshFailed');
  assert.throws(() => client.apply(payment), /writable trip/);
  await client.connected();
  client.setHidden(true);
  await client.setHidden(false);
  assert.equal(state.phase, 'refreshFailed');
  assert.deepEqual(calls, ['load']);
  await client.retry();
  assert.deepEqual(calls, ['load', 'load', 'watch']);
  assert.equal(state.phase, 'confirmed');
});

test('resuming after a hidden rate-limit deadline displays loading while the new read is pending', async t => {
  const tick = clock(t);
  const stalled = Promise.withResolvers();
  const calls = [];
  let state;
  const client = createSyncClient({
    onChange: next => { state = next; },
    request: async action => {
      calls.push(action);
      if (calls.length === 2) throw Object.assign(failure(429), { retryAfter: '5' });
      if (calls.length === 3) return stalled.promise;
      return action === 'watch' ? listening() : plan(1);
    },
  });
  t.after(client.close);
  await client.start();
  await setImmediate();
  client.setHidden(true);
  await tick(5100);
  const resume = client.setHidden(false);
  assert.deepEqual(calls, ['load', 'watch', 'load']);
  assert.equal(state.phase, 'loading');
  stalled.resolve(plan(2));
  await resume;
  assert.equal(state.phase, 'confirmed');
});

for (const mismatch of [false, true]) {
  test('offline expense review ' + (mismatch ? 'rejects a different assignment' : 'is checked once and retried unchanged'), async t => {
    const tick = clock(t);
    const input = { expense: { expenseId: 'fare', payerId: 'two', amount: '4.25' } };
    const approved = { ...payment, dayId: 'first', assignment: { payerId: 'two' } };
    const writes = [];
    let checks = 0, state;
    const client = createSyncClient({
      onChange: next => { state = next; },
      request: async (action, body) => {
        if (action === 'load') return plan(1);
        if (action === 'reviewExpense') {
          checks++;
          assert.deepEqual(body.input, input);
          return { operation: { ...approved, assignment: { payerId: mismatch ? 'one' : 'two' }, review: 'verified' } };
        }
        if (action === 'apply') {
          writes.push(body.input);
          if (writes.length === 1) throw failure(408);
          return plan(2);
        }
        return listening();
      },
    });
    t.after(client.close);
    await client.start();
    client.disconnected();
    await client.apply({ ...approved, offlineInput: input });
    assert.equal(writes.length, 0);
    const key = state.pending.key;
    await client.connected();
    assert.equal(checks, 1);
    if (mismatch) {
      assert.equal(writes.length, 0);
      return;
    }
    await tick(1000);
    assert.equal(checks, 1);
    assert.equal(writes.length, 2);
    assert.deepEqual(writes[0], writes[1]);
    assert.equal(writes[0].key, key);
    assert.deepEqual(writes[0].operation, { ...approved, review: 'verified' });
    assert.equal(state.trip.revision, 2);
  });
}

test('a newer authorized read keeps a throttled replay pending until its own receipt arrives', async t => {
  const tick = clock(t);
  const confirmations = [], attempts = [];
  let state;
  const client = createSyncClient({
    onChange: next => { state = next; },
    onConfirmed: snapshot => confirmations.push(snapshot.trip.revision),
    request: async (action, value) => {
      if (action === 'watch') return listening();
      if (action === 'load') return plan(attempts.length ? 2 : 1);
      attempts.push(structuredClone(value.input));
      if (attempts.length === 1) return listening();
      if (attempts.length === 2) throw failure(429);
      return plan(2);
    },
  });
  t.after(client.close);
  await client.start();
  void client.apply(payment);
  client.setHidden(true);
  await client.setHidden(false);
  assert.equal(state.phase, 'pending');
  assert.equal(state.trip.revision, 2);
  assert.deepEqual(state.pending, attempts[0]);
  assert.deepEqual(confirmations, [1]);
  await tick(1000);
  assert.deepEqual(attempts, [attempts[0], attempts[0], attempts[0]]);
  assert.equal(state.phase, 'confirmed');
  assert.equal(state.pending, null);
  assert.deepEqual(confirmations, [1, 2]);
});
