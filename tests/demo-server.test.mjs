import assert from 'node:assert/strict';
import { appendFileSync, readFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import test from 'node:test';
import { buildDemo } from '../scripts/build.mjs';
import { serveDemo } from '../scripts/serve-demo.mjs';
import { workspace } from './client-fixture.mjs';

function status(url, headers) {
  return new Promise((resolve, reject) => {
    const req = request(url, { headers }, res => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject);
    req.end();
  });
}

test('the private demo serves only verified static files on its own loopback origin and path', async t => {
  const { root } = workspace(t);
  await assert.rejects(serveDemo(root));
  const expected = await buildDemo(root);
  const first = await serveDemo(root);
  t.after(first.close);
  const second = await serveDemo(root);
  t.after(second.close);
  const publicUrl = new URL(first.url);
  assert.equal(publicUrl.hostname, '127.0.0.1');
  assert.notEqual(publicUrl.origin, new URL(second.url).origin);
  assert.notEqual(publicUrl.pathname, new URL(second.url).pathname);
  assert.match(publicUrl.pathname, /^\/[a-zA-Z0-9_-]{24}\/$/);
  for (const [path, contents] of expected) {
    const response = await fetch(first.url + path);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), contents);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
    assert.match(response.headers.get('content-security-policy'), /frame-ancestors 'none'/);
    assert.equal(response.headers.has('set-cookie'), false);
    assert.equal(response.headers.has('access-control-allow-origin'), false);
  }
  assert.equal(await (await fetch(first.url)).text(), expected.get('index.html'));
  assert.equal((await fetch(first.url, { method: 'HEAD' })).status, 200);
  for (const path of ['/', '/planner/', '/api', '/shared/', publicUrl.pathname + 'app.js?query',
    publicUrl.pathname + 'example.js', publicUrl.pathname + 'private.json', publicUrl.pathname + 'api']) {
    assert.equal((await fetch(publicUrl.origin + path)).status, 404);
  }
  for (const method of ['POST', 'PUT', 'OPTIONS', 'DELETE']) assert.equal((await fetch(first.url, { method })).status, 404);
  assert.equal(await status(first.url, { Host: 'other.invalid' }), 404);
  assert.equal(await status(first.url, { Origin: new URL(second.url).origin }), 404);
  assert.equal(await status(first.url, { 'Sec-Fetch-Site': 'same-site' }), 404);
  const asset = join(root, 'dist-demo/app.js');
  const old = readFileSync(asset, 'utf8');
  appendFileSync(asset, '\n// unverified change');
  assert.equal(await (await fetch(first.url + 'app.js')).text(), old);
  await assert.rejects(serveDemo(root));
});
