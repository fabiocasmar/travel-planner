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

test('a waiting localized worker preserves the previous shell and saved day through offline activation', async t => {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const handler = createSyncHandler({ origin, access: {}, plans: {}, session: () => null });
  let mixedRelease = true;
  server.on('request', (req, res) => {
    if (mixedRelease && req.url === '/shared/style.css') {
      return res.writeHead(200, { 'Content-Type': 'text/css' }).end('/* stale stylesheet */');
    }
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
