import assert from 'node:assert/strict';
import test from 'node:test';
import { createUsage } from '../src/storage/cloud-usage.mjs';
import { plannerUsage, request } from '../src/storage/cloud.mjs';

test.beforeEach(() => plannerUsage.reset());

test('the planner counts UTF-8 payload bytes, including response whitespace, without retaining request details', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response('{  "title":"雪⛵" }\n'));
  const value = await request({ action: 'load', tripId: 'météo' });
  assert.deepEqual(value, { title: '雪⛵' });
  assert.deepEqual(plannerUsage.snapshot(), {
    requests: 1, pending: 0, sent: 36, received: 22, failures: 0, timeouts: 0,
  });
});

test('a malformed reply reports a safe error without echoing any response data', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response('{bad-json'));
  await assert.rejects(request({ action: 'list' }), /invalid response/i);
  assert.deepEqual(plannerUsage.snapshot(), {
    requests: 1, pending: 0, sent: 17, received: 9, failures: 1, timeouts: 0,
  });
});

test('HTTP failures count error bodies while preserving the existing conflict warning', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response('{"notes":"☂"}', { status: 409 }));
  await assert.rejects(request({ action: 'list' }), /saved version changed/);
  assert.deepEqual(plannerUsage.snapshot(), {
    requests: 1, pending: 0, sent: 17, received: 15, failures: 1, timeouts: 0,
  });
});

test('a network failure and timeouts in both fetch and body reading count once per attempt', async t => {
  const timeout = () => new DOMException('Overdue', 'TimeoutError');
  const broken = new ReadableStream({ start(controller) { controller.error(timeout()); } });
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(broken));
  fetch.mock.mockImplementationOnce(async () => { throw new TypeError('Disconnected'); });
  fetch.mock.mockImplementationOnce(async () => { throw timeout(); });
  for (let i = 0; i < 3; i++) {
    await assert.rejects(request({ action: 'list' }), /connection/);
  }
  assert.deepEqual(plannerUsage.snapshot(), {
    requests: 3, pending: 0, sent: 51, received: 0, failures: 3, timeouts: 2,
  });
});

test('reset excludes late responses from the previous interval without cancelling work', async t => {
  const old = Promise.withResolvers();
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('{}'));
  fetch.mock.mockImplementationOnce(() => old.promise);
  const pending = request({ action: 'private' });
  await request({ action: 'list' });
  assert.deepEqual(plannerUsage.snapshot(), {
    requests: 2, pending: 1, sent: 37, received: 2, failures: 0, timeouts: 0,
  });
  plannerUsage.reset();
  assert.deepEqual(plannerUsage.snapshot(), {
    requests: 0, pending: 1, sent: 0, received: 0, failures: 0, timeouts: 0,
  });
  await request({ action: 'list' });
  old.resolve(new Response('{"entries":[]}'));
  assert.deepEqual(await pending, { entries: [] });
  assert.deepEqual(plannerUsage.snapshot(), {
    requests: 1, pending: 0, sent: 17, received: 2, failures: 0, timeouts: 0,
  });
});

test('usage observers receive numeric snapshots and stop when the panel closes', () => {
  const usage = createUsage();
  const updates = [];
  const stop = usage.subscribe(() => updates.push(usage.snapshot()));
  const finish = usage.begin(10);
  finish({ received: 9, failed: true });
  usage.reset();
  stop();
  usage.begin(8);
  assert.deepEqual(updates, [
    { requests: 1, pending: 1, sent: 10, received: 0, failures: 0, timeouts: 0 },
    { requests: 1, pending: 0, sent: 10, received: 9, failures: 1, timeouts: 0 },
    { requests: 0, pending: 0, sent: 0, received: 0, failures: 0, timeouts: 0 },
  ]);
});

test('late failures update the live count across resets and leave current totals alone', () => {
  const usage = createUsage();
  const old = usage.begin(17);
  usage.reset();
  const second = usage.begin(20);
  usage.reset();
  const current = usage.begin(23);
  const updates = [];
  const stop = usage.subscribe(() => updates.push(usage.snapshot()));
  second({ received: 4, failed: true });
  old({ received: 0, failed: true, timedOut: true });
  current({ received: 9 });
  stop();
  assert.deepEqual(updates, [
    { requests: 1, pending: 2, sent: 23, received: 0, failures: 0, timeouts: 0 },
    { requests: 1, pending: 1, sent: 23, received: 0, failures: 0, timeouts: 0 },
    { requests: 1, pending: 0, sent: 23, received: 9, failures: 0, timeouts: 0 },
  ]);
});

test('clearing the session detaches old work even while a fresh request runs', () => {
  const usage = createUsage();
  const old = usage.begin(10);
  usage.clearSession();
  assert.deepEqual(usage.snapshot(), {
    requests: 0, pending: 0, sent: 0, received: 0, failures: 0, timeouts: 0,
  });
  const current = usage.begin(11);
  old({ received: 22, failed: true });
  assert.deepEqual(usage.snapshot(), {
    requests: 1, pending: 1, sent: 11, received: 0, failures: 0, timeouts: 0,
  });
  current({ received: 9 });
  assert.equal(usage.snapshot().pending, 0);
});

test('deferring sign-in after a passive 401 clears cached owner data and counts only one failed read', async t => {
  const { privateValues, pageSession } = await import('../src/storage/cloud-cache.mjs');
  privateValues.set('trip', 'Private value');
  const before = pageSession();
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('Private failure', { status: 401 }));
  await assert.rejects(request({ action: 'load', tripId: 'visit' }, { deferSignIn: true }),
    error => error.status === 401 && !error.message.includes('Private'));
  assert.equal(fetch.mock.callCount(), 1);
  assert.deepEqual(JSON.parse(fetch.mock.calls[0].arguments[1].body), { action: 'load', tripId: 'visit' });
  assert.equal(privateValues.size, 0);
  assert.equal(pageSession(), before + 1);
  const { requests, failures, pending } = plannerUsage.snapshot();
  assert.deepEqual({ requests, failures, pending }, { requests: 1, failures: 1, pending: 0 });
});
