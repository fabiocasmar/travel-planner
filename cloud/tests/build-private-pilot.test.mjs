import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildClient } from '../../scripts/build.mjs';
import { inspectDistribution } from '../../scripts/distribution.mjs';
import { buildPrivatePilot } from '../../scripts/build-private-pilot.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'pilot-build-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cloud = join(root, 'cloud');
  mkdirSync(cloud);
  for (const file of readdirSync(new URL('../', import.meta.url))) {
    if (file.endsWith('.mjs')) cpSync(new URL('../' + file, import.meta.url), join(cloud, file));
  }
  for (const path of ['cloud/sync', 'cloud/guest.html', 'src/ui/today.mjs', 'src/ui/print.mjs', 'src/domain', 'src/i18n', 'scripts/mcp-tools.mjs']) {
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
    ['GET', ['/', '/shared/', '/shared/start.mjs', '/shared/style.css', '/shared/app.mjs', '/shared/client.mjs', '/shared/money.mjs', '/shared/payments.mjs', '/shared/activity.mjs', '/shared/polls.mjs', '/shared/itinerary.mjs', '/shared/transport.mjs', '/shared/offline-ui.mjs',
      '/shared/domain/today.mjs', '/shared/ui/today.mjs', '/shared/ui/print.mjs',
      '/shared/i18n/language.mjs', '/shared/i18n/shared.mjs', '/shared/i18n/domain.mjs']],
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
  for (const path of ['cloud/pilot-runtime.mjs', 'cloud/activity.mjs', 'cloud/polls.mjs', 'cloud/sync/polls.mjs', 'cloud/itineraries.mjs', 'cloud/sync/activity.mjs', 'cloud/shared-itinerary.mjs',
    'cloud/sync/itinerary.mjs', 'cloud/sync/index.html', 'scripts/mcp-tools.mjs', 'src/domain/trips.mjs', 'src/domain/today.mjs', 'src/domain/today-plan.mjs', 'src/ui/print.mjs']) {
    assert.ok(existsSync(join(func, path)));
  }
  for (const path of ['cloud/.env', 'cloud/unlisted.mjs', 'src/domain/unlisted.mjs', 'cloud/sync/unlisted.html',
    'cloud/test.mjs', 'cloud/sync/offline-worker.mjs', 'cloud/sync/offline-ui.mjs',
    'cloud/pilot-consent.mjs', 'cloud/pilot-issuer.mjs', 'cloud/sync/remote-chat.mjs']) {
    assert.equal(existsSync(join(func, path)), false);
  }
});

test('the remote pilot adds only its own consent, discovery and chat surface', t => {
  const root = fixture(t);
  writeFileSync(join(root, 'cloud/pilot-consent.mjs'), 'export function createPilotConsent() {}');
  assert.throws(() => buildPrivatePilot(root, { remote: 'yes' }));
  const path = join(buildPrivatePilot(root, { remote: true }), '.vercel/output');
  const { routes } = JSON.parse(readFileSync(join(path, 'config.json'), 'utf8'));
  const match = (method, url) => routes.find(route =>
    (!route.methods || route.methods.includes(method)) && new RegExp(route.src).test(url));
  const meta = '/.well-known/oauth-protected-resource/mcp';
  for (const [method, urls] of [
    ['GET', ['/mcp', '/oauth/authorize', meta, '/shared/remote-chat.mjs', '/']],
    ['POST', ['/mcp', '/oauth/authorize', '/oauth/redeem', '/shared/api']],
  ]) {
    for (const url of urls) {
      const route = match(method, url);
      assert.equal(route.dest, '/pilot');
      assert.equal(route.caseSensitive, true);
    }
  }
  for (const [method, url] of [['GET', '/oauth/redeem'], ['POST', meta], ['POST', '/shared/remote-chat.mjs'],
    ['GET', '/token'], ['GET', '/mcp/'], ['GET', '/shared/offline-worker.mjs'], ['PUT', '/mcp']]) {
    assert.equal(match(method, url).status, 404);
  }
  const func = join(path, 'functions/pilot.func/cloud');
  assert.ok(existsSync(join(func, 'pilot-consent.mjs')));
  assert.ok(existsSync(join(func, 'sync/remote-chat.mjs')));
  assert.ok(!existsSync(join(func, 'pilot-issuer.mjs')));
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

test('Google build includes the sign-in script and invitation panel only behind the host', t => {
  const root = fixture(t);
  // The full SDK build is exercised by the browser tests. Keep this fixture self-contained.
  writeFileSync(join(root, 'cloud/google-start.mjs'), 'document.title="Travel Planner";');
  const stage = buildPrivatePilot(root, { google: true, remote: true });
  const output = join(stage, '.vercel/output');
  const rootFunc = join(output, 'functions/pilot.func');
  const { routes } = JSON.parse(readFileSync(join(output, 'config.json'), 'utf8'));
  for (const path of ['/google-start.mjs', '/shared/invitations.mjs']) {
    assert.equal(routes.find(r => new RegExp(r.src).test(path))?.dest, '/pilot');
    assert.ok(!routes.some(r => r.methods?.includes('POST') && new RegExp(r.src).test(path)));
  }
  for (const file of ['google-login.mjs', 'google-roster.mjs', 'google-start.mjs', 'sync/invitations.mjs']) {
    assert.ok(existsSync(join(rootFunc, 'cloud', file)), file);
  }
  assert.ok(!existsSync(join(output, 'static')));
  assert.throws(() => buildPrivatePilot(root, { google: 'true' }));
});

test('the multi-trip build protects its planner, includes only reviewed assets and requires Google', t => {
  const root = fixture(t);
  writeFileSync(join(root, 'cloud/google-start.mjs'), 'document.title="Travel Planner";');
  const planner = new Map(['index.html', 'styles.css', 'app.js', 'icon.svg', 'landscape.svg', 'example.js']
    .map(name => [name, 'planner asset']));
  assert.throws(() => buildPrivatePilot(root, { planner }), /Google/);
  const stage = buildPrivatePilot(root, { google: true, planner });
  const output = join(stage, '.vercel/output');
  const { routes } = JSON.parse(readFileSync(join(output, 'config.json'), 'utf8'));
  const match = (method, path) => routes.find(r => (!r.methods || r.methods.includes(method))
    && new RegExp(r.src).test('/planner/' + path));
  for (const file of ['', 'styles.css', 'app.js', 'guest.js', 'icon.svg', 'landscape.svg']) {
    assert.equal(match('GET', file).dest, '/pilot');
    assert.equal(match('POST', file).status, 404);
  }
  assert.equal(match('POST', 'api').dest, '/pilot');
  assert.deepEqual(JSON.parse(readFileSync(join(output, 'config.json'), 'utf8')).crons,
    [{ path: '/planner/expire-trash', schedule: '0 6 * * *' }]);
  assert.equal(match('GET', 'expire-trash').dest, '/pilot');
  assert.equal(match('POST', 'expire-trash').status, 404);
  const publicRoute = (method, url) => routes.find(r => (!r.methods || r.methods.includes(method))
    && new RegExp(r.src).test(url));
  for (const path of ['/app.webmanifest', '/app-180.png', '/app-192.png', '/app-512.png', '/install-worker.js', '/install.js']) {
    assert.equal(publicRoute('GET', path).dest, '/pilot');
    assert.equal(publicRoute('POST', path).status, 404);
  }
  for (const name of ['saved.html', 'saved.mjs', 'offline.mjs', 'device-days.mjs']) {
    assert.equal(publicRoute('GET', '/shared/' + name).dest, '/pilot');
    assert.equal(publicRoute('POST', '/shared/' + name).status, 404);
    assert.ok(existsSync(join(output, 'functions/pilot.func/cloud/sync', name)));
  }
  assert.equal(publicRoute('GET', '/shared/offline-worker.mjs').status, 404);
  for (const path of ['/app-256.png', '/install.mjs', '/install.js/other']) {
    assert.equal(publicRoute('GET', path).status, 404);
  }
  for (const name of ['api', 'example.js', 'guest.html', 'workspace.mjs']) assert.equal(match('GET', name).status, 404);
  assert.ok(!existsSync(join(output, 'static')));
  assert.ok(!existsSync(join(output, 'functions/pilot.func/cloud/planner/example.js')));
});

test('packaging the private planner keeps the checked default distribution intact', async t => {
  const root = fixture(t);
  for (const path of ['LICENSE', 'src', 'scripts/build.mjs', 'scripts/build-private-pilot.mjs',
    'scripts/build-google-login.mjs', 'scripts/privacy-rules.mjs']) {
    cpSync(new URL('../../' + path, import.meta.url), join(root, path), { recursive: true });
  }
  writeFileSync(join(root, 'cloud/google-start.mjs'), 'document.title="Travel Planner";');
  mkdirSync(join(root, 'node_modules'));
  const esbuild = dirname(fileURLToPath(import.meta.resolve('esbuild/package.json')));
  symlinkSync(esbuild, join(root, 'node_modules/esbuild'), 'junction');
  const inspect = () => inspectDistribution(root, join(root, 'dist'), false);
  await buildClient(root);
  const before = await inspect();
  const stage = execFileSync(process.execPath, ['scripts/build-private-pilot.mjs', '--with-google', '--with-planner'], {
    cwd: root, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: root, npm_config_offline: 'true' },
  }).trim();
  const planner = join(root, stage, '.vercel/output/functions/pilot.func/cloud/planner/index.html');
  assert.match(readFileSync(planner, 'utf8'), /data-storage="cloud"/);
  assert.match(readFileSync(join(root, 'dist/index.html'), 'utf8'), /data-storage="local"/);
  assert.deepEqual(await inspect(), before);
});
