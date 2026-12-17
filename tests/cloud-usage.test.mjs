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
