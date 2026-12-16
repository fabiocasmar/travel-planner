import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startBridge } from '../scripts/mcp-bridge.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { launchClient } from './mcp-child.mjs';

test('MCP stdio lists only three tools and fails closed without a connected traveler', { timeout: 10000 }, async t => {
  const { origin, logs, init, request, call } = await launchClient(t, 'claude');
  assert.equal(init.result.protocolVersion, '2025-06-18');
  assert.deepEqual(init.result.capabilities, { tools: {} });
  const names = (await request('tools/list')).result.tools.map(tool => tool.name);
  assert.deepEqual(names, ['get_trip_context', 'preview_trip_changes', 'submit_trip_proposal']);
  for (const name of [...names, 'approve', 'save_trip', 'book', 'pay']) {
    assert.equal((await call(name, { marker: 'PrivateCanary' })).isError, true);
  }
  assert.equal((await call('get_trip_context')).isError, true);
  assert.equal((await request('other/private')).error.code, -32601);
  assert.doesNotMatch(logs.join(''), /PrivateCanary/);
  const page = await fetch(origin);
  assert.match(await page.text(), /connect-src 'self'/);
  assert.equal((await fetch(origin + '/src/app.mjs')).status, 404);
  assert.equal((await fetch(origin + '/grant', {
    method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://other.invalid' }, body: '{}',
  })).status, 403);
  assert.equal((await fetch(origin + '/grant', { method: 'POST', body: '{}' })).status, 403);
});

test('loopback rejects other tabs and late replies after an unanswered request', { timeout: 5000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), 'planner-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'index.html'), '<head></head>');
  writeFileSync(join(root, 'LICENSE'), 'Sample license');
  const bridge = await startBridge({ root: realpathSync(root), client: 'local', port: 0, timeout: 400 });
  t.after(bridge.close);
  const { origin } = bridge;
  const page = await (await fetch(origin)).text();
  const session = page.match(/name="planner-session" content="([^"]+)"/)[1];
  const channel = crypto.randomUUID();
  const post = (path, data = {}, key = channel) => fetch(origin + path, {
    method: 'POST', headers: { origin, 'content-type': 'application/json', 'x-planner-session': session,
      'x-planner-channel': key }, body: JSON.stringify(data),
  });
  assert.equal((await post('/grant')).status, 200);
  assert.equal((await post('/grant', {}, crypto.randomUUID())).status, 409);
  assert.equal((await post('/next', {}, crypto.randomUUID())).status, 403);
  const result = bridge.call({ name: 'get_trip_context', args: {} });
  const { id } = await (await post('/next')).json();
  assert.ok(id);
  assert.equal(await result, null);
  assert.equal((await post('/result', { id, answer: { status: 'pending' } })).status, 403);
  assert.equal(bridge.call({ name: 'get_trip_context', args: {} }), null);
  assert.equal((await fetch(origin + '/LICENSE')).status, 200);
});
