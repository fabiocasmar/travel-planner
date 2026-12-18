import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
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

function demoCommands(t) {
  const { root } = workspace(t);
  const output = join(root, 'dist-demo');
  for (const file of ['build.mjs', 'privacy.mjs', 'privacy-rules.mjs', 'serve-demo.mjs', 'distribution.mjs', 'audit-git.mjs']) {
    cpSync(new URL('../scripts/' + file, import.meta.url), join(root, 'scripts', file));
  }
  mkdirSync(join(root, 'node_modules'));
  const esbuild = dirname(fileURLToPath(import.meta.resolve('esbuild/package.json')));
  symlinkSync(esbuild, join(root, 'node_modules/esbuild'), 'junction');
  function failure(...args) {
    const result = spawnSync(process.execPath, args, {
      cwd: root, env: { PATH: process.env.PATH }, encoding: 'utf8', timeout: 10000,
    });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.doesNotMatch(result.stderr, /Error:|\n\s+at |file:\/\/|planner-client-|private-fixture|127\.0\.0\.1/);
    return result.stderr;
  }
  return { root, output, failure };
}

for (const [command, args] of [['build', ['scripts/build.mjs', '--demo']], ['serve', ['scripts/serve-demo.mjs']]]) {
  test('the demo ' + command + ' command leaves hidden and unexpected files intact and explains safe recovery', async t => {
    const { root, output, failure } = demoCommands(t);
    await buildDemo(root);
    const snapshot = () => readdirSync(output).sort().map(name => [name, readFileSync(join(output, name))]);
    for (const name of ['.DS_Store', 'private-fixture.txt']) {
      const path = join(output, name);
      writeFileSync(path, 'private-fixture');
      const before = snapshot();
      const message = failure(...args);
      assert.match(message, /dist-demo/);
      assert.match(message, /hidden.*\.DS_Store/);
      assert.match(message, /move/i);
      assert.match(message, /npm run build:demo/);
      assert.deepEqual(snapshot(), before);
      rmSync(path);
    }
    await buildDemo(root);
    const demo = await serveDemo(root);
    await demo.close();
  });
}

test('the demo server CLI handles missing and stale output and forbidden arguments without a stack trace', async t => {
  const { root, output, failure } = demoCommands(t);
  const cli = 'scripts/serve-demo.mjs';
  assert.match(failure(cli), /npm run build:demo/);
  await buildDemo(root);
  const path = join(output, 'index.html');
  writeFileSync(path, 'private-fixture');
  assert.match(failure(cli), /npm run build:demo/);
  assert.equal(readFileSync(path, 'utf8'), 'private-fixture');
  assert.match(failure(cli, '--host', 'private-fixture'), /no .*options/);
});

for (const file of ['privacy.mjs', 'build.mjs', 'distribution.mjs']) {
  test('a missing demo tool gives a safe recovery message before listening · ' + file, async t => {
    const { root, output, failure } = demoCommands(t);
    await buildDemo(root);
    const before = readFileSync(join(output, 'app.js'));
    rmSync(join(root, 'scripts', file));
    assert.match(failure('scripts/serve-demo.mjs'), /restore.*checkout/i);
    assert.match(failure('scripts/serve-demo.mjs', '--host', 'private-fixture'), /no .*options/);
    assert.deepEqual(readFileSync(join(output, 'app.js')), before);
  });
}
