import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { buildClient, buildDemo } from '../../scripts/build.mjs';
import { createTrip, toBackup } from '../../src/domain/trips.mjs';
import { serveDemo } from '../../scripts/serve-demo.mjs';
import { demoFile, fits, money, tap } from '../demo-fixture.mjs';
import { workspace } from '../client-fixture.mjs';

test('resetting one file demo leaves a simultaneous demonstration and actual planner library intact', async t => {
  const { root, dist, context, open, failures } = await demoFile(t, chromium, 1240);
  await buildClient(root);
  const planner = await context.newPage();
  planner.setDefaultTimeout(4500);
  await planner.goto(pathToFileURL(join(dist, 'index.html')).href);
  const sentinel = createTrip({ title: 'Library sentinel', relativeDays: 2 });
  await planner.locator('#restore-file').setInputFiles({ name: 'trip.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(toBackup(sentinel))) });
  await planner.getByRole('heading', { level: 1, name: sentinel.title }).waitFor();
  const snapshot = async () => {
    const result = planner.waitForEvent('download');
    await tap(planner, 'Download backup');
    return JSON.parse(readFileSync(await (await result).path()));
  };
  const before = await snapshot();
  const storage = () => planner.evaluate(() => JSON.stringify([localStorage, sessionStorage]));
  await planner.evaluate(() => { localStorage.setItem('canary', 'unchanged'); });
  const original = await storage();
  const left = await open(false), right = await open(false);
  await fits(left);
  await tap(left, 'Move to day 2');
  await tap(right, 'Move to day 2');
  await tap(right, 'Mark as visited');
  await tap(right, 'Save lunch split');
  await left.locator('#language').selectOption('es');
  const { demo } = await import('../../src/i18n/demo.mjs');
  await tap(left, demo['Reset demo']);
  assert.equal(await money(right.locator('#spent')), '€48.01');
  assert.equal(await right.locator('html').getAttribute('lang'), 'en');
  assert.doesNotMatch(await right.locator('body').innerText(), /Library sentinel/);
  assert.equal(await storage(), original);
  await planner.reload();
  await tap(planner, sentinel.title);
  assert.deepEqual(await snapshot(), before);
  assert.equal(await planner.locator('#trips > li').count(), 1);
  assert.deepEqual(failures, []);
});

test('a loopback browser loads only the five local resources, then finishes and resets without connectivity', async t => {
  const { root } = workspace(t);
  await buildDemo(root);
  const server = await serveDemo(root);
  t.after(server.close);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const traffic = [];
  await context.route('**/*', route => {
    const req = route.request();
    const path = req.url().startsWith(server.url) ? req.url().slice(server.url.length) : 'external';
    traffic.push([req.method(), path]);
    if (!['', 'icon.svg', 'landscape.svg', 'styles.css', 'app.js'].includes(path)) return route.abort();
    return route.continue();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(4500);
  await page.goto(server.url);
  const click = name => page.getByRole('button', { name, exact: true }).click();
  await page.getByRole('heading', { name: 'Briar Quay' }).waitFor();
  assert.ok(traffic.every(([method, path]) => method === 'GET' && path !== 'external'));
  for (const path of ['', 'landscape.svg', 'styles.css', 'app.js']) assert.ok(traffic.some(([, item]) => item === path));
  const count = traffic.length;
  await context.setOffline(true);
  await click('Move to day 2');
  await click('Mark as visited');
  await click('Save lunch split');
  await page.getByRole('heading', { name: 'Walkthrough complete' }).waitFor();
  await click('Reset demo');
  assert.equal(traffic.length, count);
  assert.deepEqual(await page.evaluate(async () => [localStorage.length, sessionStorage.length, document.cookie,
    (await indexedDB.databases()).length, (await caches.keys()).length]), [0, 0, '', 0, 0]);
});

test('a desktop double-click never advances the new guide or changes the other trip', async t => {
  const { open } = await demoFile(t, chromium, 1240);
  const page = await open(true);
  const guide = page.locator('#guide button');
  const title = page.locator('#step-title');
  const selected = page.locator('#trip');
  await guide.dblclick();
  assert.equal(await title.innerText(), 'Record a visit');
  assert.equal(await page.locator('.visited').count(), 0);
  assert.equal(await title.evaluate(node => node === document.activeElement), true);
  // A keyboard user can follow the focused heading immediately.
  await page.keyboard.press('Tab');
  assert.equal(await guide.evaluate(node => node === document.activeElement), true);
  await page.keyboard.press('Enter');
  assert.equal(await title.innerText(), 'Split lunch three ways');
  await guide.dblclick();
  assert.equal(await title.innerText(), 'Walkthrough complete');
  assert.equal(await selected.inputValue(), '0');
  assert.equal(await page.locator('#expenses li').count(), 2);
  await guide.dblclick();
  assert.equal(await selected.inputValue(), '1');
  assert.equal(await title.innerText(), 'Make time for the view');
  assert.equal(await page.locator('[data-day="1"] li').count(), 3);
  await selected.selectOption('0');
  assert.equal(await title.innerText(), 'Walkthrough complete');
  assert.equal(await page.locator('#expenses li').count(), 2);
});
