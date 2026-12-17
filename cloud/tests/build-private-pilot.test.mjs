import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { buildPrivatePilot } from '../../scripts/build-private-pilot.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'pilot-build-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cloud = join(root, 'cloud');
  mkdirSync(cloud);
  for (const file of readdirSync(new URL('../', import.meta.url))) {
    if (file.endsWith('.mjs')) cpSync(new URL('../' + file, import.meta.url), join(cloud, file));
  }
  for (const path of ['cloud/sync', 'src/domain', 'scripts/mcp-tools.mjs']) {
    cpSync(new URL('../../' + path, import.meta.url), join(root, path), { recursive: true });
  }
  // Exercise npm ci in an isolated dependency-free fixture. No project login,
  // network download or operator settings are needed by the unit suite.
  writeFileSync(join(cloud, 'pilot-runtime.mjs'), 'export default function handler() {}');
  writeFileSync(join(cloud, 'package.json'), '{"name":"fixture","private":true}');
  writeFileSync(join(cloud, 'package-lock.json'), '{"lockfileVersion":3,"packages":{"":{"name":"fixture"}}}');
  return root;
}

test('the private bundle routes only the login and authenticated surface to one function', t => {
  const root = fixture(t);
  for (const path of ['cloud/.env', 'cloud/unlisted.mjs', 'src/domain/unlisted.mjs', 'cloud/sync/unlisted.html']) {
    writeFileSync(join(root, path), 'must stay out');
  }
  const stage = buildPrivatePilot(root);
  assert.deepEqual(readdirSync(stage), ['.vercel']);
  const output = join(stage, '.vercel/output');
  const json = path => JSON.parse(readFileSync(join(output, path), 'utf8'));
  assert.deepEqual(readdirSync(output).sort(), ['config.json', 'functions']);
  const { version, routes } = json('config.json');
  assert.equal(version, 3);
  const match = (method, path) => routes.find(route =>
    (!route.methods || route.methods.includes(method)) && new RegExp(route.src).test(path));
  for (const [method, paths] of [
    ['GET', ['/', '/shared/', '/shared/start.mjs', '/shared/style.css', '/shared/app.mjs', '/shared/client.mjs', '/shared/offline-ui.mjs']],
    ['POST', ['/session', '/logout', '/shared/api']],
  ]) {
    for (const path of paths) assert.equal(match(method, path)?.dest, '/pilot');
  }
  for (const path of ['/shared', '/shared/api', '/shared/other', '/shared/appXmjs', '/mcp', '/session', '/pilot']) {
    assert.equal(match('GET', path)?.dest, undefined);
  }
  assert.deepEqual(json('functions/pilot.func/.vc-config.json'), {
    runtime: 'nodejs24.x', handler: 'cloud/pilot-runtime.mjs', launcherType: 'Nodejs',
    maxDuration: 45, regions: ['iad1'], shouldAddHelpers: false,
  });
  const func = join(output, 'functions/pilot.func');
  for (const path of ['cloud/pilot-runtime.mjs', 'cloud/sync/index.html', 'scripts/mcp-tools.mjs', 'src/domain/trips.mjs']) {
    assert.ok(existsSync(join(func, path)));
  }
  for (const path of ['cloud/.env', 'cloud/unlisted.mjs', 'src/domain/unlisted.mjs', 'cloud/sync/unlisted.html',
    'cloud/test.mjs', 'cloud/sync/offline-worker.mjs', 'cloud/sync/offline-ui.mjs']) {
    assert.equal(existsSync(join(func, path)), false);
  }
});

test('linked source files and redirected output folders cannot enter a private build', t => {
  const root = fixture(t);
  const file = join(root, 'cloud/pilot-runtime.mjs');
  rmSync(file);
  symlinkSync('test.mjs', file);
  assert.throws(() => buildPrivatePilot(root), /link/i);
  rmSync(file);
  writeFileSync(file, 'export default function handler() {}');
  const other = fixture(t);
  symlinkSync(root, join(other, '.private'));
  assert.throws(() => buildPrivatePilot(other), /link/i);
});
