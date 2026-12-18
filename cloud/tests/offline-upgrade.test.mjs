import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { createSyncHandler } from '../sync-handler.mjs';

const legacy = 'travel-planner-shared-shell-v1';
const oldWorker = `
  self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
  self.addEventListener('fetch', event => {
    if (event.request.url === self.registration.scope) {
      event.respondWith(caches.match(event.request, { cacheName: '${legacy}' }));
    }
  });
`;

// Hold activation after install to inspect both caches, then let the
// browser finish the upgrade while offline.
const holdActivation = `
  self.addEventListener('message', event => {
    if (event.data === 'release-install') event.waitUntil(self.skipWaiting());
  });
`;

async function start(t, intercept) {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const handler = createSyncHandler({ origin, access: {}, plans: {}, session: () => null });
  server.on('request', (req, res) => {
    if (intercept(req, res)) return;
    if (req.url === '/shared/seed') return res.writeHead(200, { 'Content-Type': 'text/html' }).end('Seed page');
    if (req.url === '/shared/old.mjs') return res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(oldWorker);
    if (req.url === '/shared/offline-worker.mjs') {
      const end = res.end.bind(res);
      res.end = data => end(String(data).replace('await self.skipWaiting();', '') + holdActivation);
    }
    return handler(req, res);
  });
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(6500);
  await page.goto(origin + '/shared/seed');
  return { origin, page };
}

test('a waiting localized worker preserves the previous shell and saved day through offline activation', async t => {
  let mixedRelease = true;
  const { page, origin } = await start(t, (req, res) => {
    if (mixedRelease && req.url === '/shared/style.css') {
      return res.writeHead(200, { 'Content-Type': 'text/css' }).end('/* stale stylesheet */');
    }
  });
  const stored = await page.evaluate(async legacy => {
    const { offlineStore } = await import('./offline.mjs');
    const day = offlineStore(localStorage);
    const version = { revision: 9, routeRevision: 7, factsRevision: 3, currentVersionId: 'current' };
    const scope = 'a'.repeat(64);
    day.save({ scope, role: 'editor', trip: {
      tripId: 'trip', title: 'Café', ...version, visitFacts: [],
      days: [{ dayId: 'day', date: '2038-03-20', offset: 0, visits: [{ visitId: 'visit', name: 'Tower' }] }],
    } }, 'day');
    day.queue({ key: 'completion', base: version,
      operation: { type: 'complete', visitId: 'visit', actualDate: '2038-03-20' } }, scope);
    localStorage.setItem('travel-planner:language', 'es');
    await caches.open('another-application');
    const previous = await caches.open(legacy);
    await previous.put('./', new Response('Previous shell', { headers: { 'Content-Type': 'text/html' } }));
    await navigator.serviceWorker.register('./old.mjs');
    await navigator.serviceWorker.ready;
    return localStorage.getItem('travel-planner:single-day:v1');
  }, legacy);
  assert.match(stored, /completion/);
  await page.waitForFunction(() => navigator.serviceWorker.controller?.scriptURL.endsWith('/old.mjs'));
  const install = () => page.evaluate(async () => {
    window.upgrade = await navigator.serviceWorker.register('./offline-worker.mjs', { updateViaCache: 'none' });
  });
  await install();
  await page.waitForFunction(() => !window.upgrade.installing);
  assert.ok(await page.evaluate(() => !window.upgrade.waiting && window.upgrade.active.scriptURL.endsWith('/old.mjs')));
  assert.deepEqual((await page.evaluate(() => caches.keys())).sort(), ['another-application', legacy]);
  mixedRelease = false;
  await install();
  await page.waitForFunction(() => window.upgrade.waiting?.state === 'installed');
  const previous = await page.evaluate(async name => (await caches.match('./', { cacheName: name })).text(), legacy);
  assert.equal(previous, 'Previous shell');
  await page.context().setOffline(true);
  await page.goto(origin + '/shared/');
  await page.getByText('Previous shell').waitFor();
  await page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).waiting.postMessage('release-install'));
  await page.waitForFunction(() => navigator.serviceWorker.controller?.scriptURL.endsWith('/offline-worker.mjs')
    && navigator.serviceWorker.controller.state === 'activated');
  const keys = await page.evaluate(() => caches.keys());
  assert.ok(keys.includes('another-application'));
  assert.ok(!keys.includes(legacy));
  assert.equal(keys.filter(name => /^travel-planner-shared-shell-[a-f0-9]{64}$/.test(name)).length, 1);
  await page.reload();
  await page.getByRole('heading', { name: 'Café', exact: true }).waitFor();
  assert.equal(await page.locator('html').getAttribute('lang'), 'es');
  assert.equal(await page.evaluate(() => localStorage.getItem('travel-planner:single-day:v1')), stored);
});

test('self-hosted saved days and queued visits reopen with their own dependencies after a shell upgrade', async t => {
  const scripts = ['saved.mjs', 'client.mjs', 'offline.mjs', 'domain/today.mjs', 'ui/today.mjs', 'i18n/language.mjs', 'i18n/shared.mjs', 'i18n/domain.mjs'];
  const files = ['saved.html', 'style.css', ...scripts];
  let previous = true;
  const { page, origin } = await start(t, (req, res) => {
    const file = req.url.slice('/shared/'.length);
    if (!previous || !files.includes(file)) return;
    // The previous reader needs an export absent from the new shell. Keep
    // real response URLs so relative imports exercise the worker's routing.
    const end = res.end.bind(res);
    res.end = data => {
      if (file === 'style.css') return end(data + '\n:root { --reader-release: previous; }');
      if (file === 'saved.html') return end(data);
      let source = String(data);
      if (file === 'offline.mjs') source += '\nexport const previousReader = true;';
      if (file === 'saved.mjs') source += "\nimport { previousReader } from './offline.mjs';";
      return end(source + '\n(window.previousScripts ??= []).push(import.meta.url);');
    };
  });
  const stored = await page.evaluate(async files => {
    const { daysCache, daysKey, deviceDays } = await import('./offline.mjs');
    const store = deviceDays(localStorage);
    await (await caches.open(daysCache)).addAll(files);
    store.save({ scope: 'a'.repeat(64), role: 'editor', trip: {
      tripId: 'trip', title: 'Seaside', revision: 9, routeRevision: 7, factsRevision: 3, currentVersionId: 'current',
      visitFacts: [], days: [
        { dayId: 'day1', date: '2038-03-20', offset: 0, visits: [{ visitId: 'first', name: 'Tower' }] },
        { dayId: 'day2', date: '2038-03-21', offset: 1, visits: [{ visitId: 'second', name: 'Pier' }] },
      ],
    } }, ['day1', 'day2']);
    store.confirm('first', '2038-03-20');
    await navigator.serviceWorker.register('./old.mjs');
    await navigator.serviceWorker.ready;
    return localStorage.getItem(daysKey);
  }, files);
  assert.match(stored, /completeOffline/);
  await page.waitForFunction(() => navigator.serviceWorker.controller?.scriptURL.endsWith('/old.mjs'));
  previous = false;
  await page.evaluate(async () => {
    window.upgrade = await navigator.serviceWorker.register('./offline-worker.mjs', { updateViaCache: 'none' });
  });
  await page.waitForFunction(() => window.upgrade.waiting?.state === 'installed');
  await page.context().setOffline(true);
  await page.evaluate(() => window.upgrade.waiting.postMessage('release-install'));
  await page.waitForFunction(() => navigator.serviceWorker.controller?.scriptURL.endsWith('/offline-worker.mjs')
    && navigator.serviceWorker.controller.state === 'activated');

  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  for (const path of ['/shared/', '/shared/saved.html']) {
    const response = await page.goto(origin + path);
    assert.match(response.headers()['content-security-policy'], /script-src 'self'/);
    assert.equal(response.headers()['referrer-policy'], 'no-referrer');
    assert.deepEqual(errors, [], path);
    await page.getByText('Waiting to sync', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Complete Pier' }).waitFor();
    const state = await page.evaluate(() => ({
      scripts: window.previousScripts?.sort(),
      css: getComputedStyle(document.documentElement).getPropertyValue('--reader-release').trim(),
      stored: localStorage.getItem('travel-planner:selected-days:v2'),
    }));
    assert.deepEqual(state.scripts, scripts.map(file => origin + '/shared/offline-reader/' + file).sort());
    assert.equal(state.css, 'previous');
    assert.equal(state.stored, stored);
  }

  // Normal shell requests must still see the current release. Queries,
  // private routes and non-navigation requests cannot read the reader cache.
  assert.equal(await page.evaluate(async () => 'previousReader' in await import('./offline.mjs')), false);
  const blocked = ['/shared/api', '/shared/saved.html', '/shared/saved.html?x', '/shared/saved.mjs',
    '/shared/offline-reader/client.mjs', '/shared/offline-reader/api', '/planner/'];
  assert.deepEqual(await page.evaluate(paths => Promise.all(paths.map(path =>
    fetch(path).then(() => false, () => true))), blocked), blocked.map(() => true));
  const cached = await page.evaluate(async () => {
    const paths = async name => (await (await caches.open(name)).keys()).map(request => new URL(request.url).pathname);
    const shell = (await caches.keys()).find(name => name.startsWith('travel-planner-shared-shell-'));
    return { shell: await paths(shell), reader: await paths('travel-planner-reader-v2') };
  });
  assert.deepEqual(cached.reader.sort(), files.map(file => '/shared/' + file).sort());
  assert.ok(cached.shell.every(path => path.startsWith('/shared/') && !blocked.includes(path)));

  // An evicted dependency must not be silently replaced by the new shell.
  const failed = [];
  page.on('requestfailed', request => failed.push(request.url()));
  assert.ok(await page.evaluate(async () => (await caches.open('travel-planner-reader-v2')).delete('/shared/client.mjs')));
  await page.reload();
  assert.ok(failed.includes(origin + '/shared/offline-reader/client.mjs'));
  assert.equal(await page.evaluate(() => localStorage.getItem('travel-planner:selected-days:v2')), stored);
});
