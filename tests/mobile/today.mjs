import assert from 'node:assert/strict';
import test from 'node:test';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, webkit } from 'playwright-core';
import { buildClient } from '../../scripts/build.mjs';
import { addExpense, addVisit, createTrip, toBackup } from '../../src/domain/trips.mjs';
import { configureRoute } from '../../src/domain/routes.mjs';
import { domain } from '../../src/i18n/domain.mjs';
import { planner } from '../../src/i18n/planner.mjs';
import { workspace } from '../client-fixture.mjs';

const at = '2030-03-01T06:40:00Z';
function tour(endDate = '2030-03-01') {
  let trip = createTrip({ title: 'Three walks', startDate: '2030-03-01', endDate, currency: 'EUR' });
  const { dayId } = trip.days[0];
  for (const [index, name] of ['Market', 'Garden', 'Ferry'].entries()) {
    trip = addVisit(trip, dayId, { name, location: index === 2 ? '' : 'Place #' + index,
      mode: 'walking', time: '0' + (7 + index) + ':00', timeZone: 'Europe/Paris', durationMinutes: 30 });
  }
  const [a, b] = trip.days[0].visits;
  trip = configureRoute(trip, { days: [{ dayId, timeZone: 'Europe/Paris', origin: 'Private hotel' }],
    stops: [{ visitId: a.visitId, latitude: 30, longitude: -30 }, { visitId: b.visitId, bufferMinutes: 5 }],
    legs: [{ dayId, fromId: a.visitId, toId: b.visitId, mode: 'walking', minutes: 20 }] });
  return addExpense(trip, dayId, { description: 'Breakfast', amountMinor: 215 });
}

for (const engine of [chromium, webkit]) test(engine.name() + ' Today follows three stops, keeps direction requests explicit and finishes the day', async t => {
  const trip = tour('2030-03-03');
  const { root, dist } = workspace(t);
  await buildClient(root);
  const browser = await engine.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 720 }, hasTouch: true, timezoneId: 'Pacific/Honolulu' });
  page.setDefaultTimeout(5500);
  const errors = [];
  page.on('pageerror', error => errors.push(error.name));
  await page.route('**/*', route => {
    if (route.request().url().startsWith('file:')) return route.continue();
    errors.push('unexpected request');
    return route.abort();
  });
  await page.addInitScript(() => {
    window.opened = [];
    window.open = (...request) => window.opened.push(request);
  });
  await page.clock.install({ time: new Date(at) });
  await page.goto(pathToFileURL(join(dist, 'index.html')).href);
  await page.locator('#restore-file').setInputFiles({
    name: 'trip.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(toBackup(trip))),
  });
  const panel = page.locator('#mobile-today');
  const click = name => panel.getByRole('button', { name, exact: true }).tap();
  const stop = name => panel.getByRole('heading', { name, exact: true }).waitFor();
  await stop('Market');
  assert.match(await panel.innerText(), /07:40.*Europe\/Paris/);
  assert.match(await panel.innerText(), /40 min late/);
  assert.match(await panel.innerText(), /2\.15/);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.deepEqual(await page.evaluate(() => window.opened), []);
  await click('Directions in Google Maps');
  const [[target, where, policy]] = await page.evaluate(() => window.opened);
  assert.equal(new URL(target).searchParams.get('destination'), 'Place #0');
  assert.doesNotMatch(target, /Private|hotel|Market/);
  assert.deepEqual([where, policy], ['_blank', 'noopener,noreferrer']);
  const selected = page.locator('select[name=day]');
  await selected.selectOption('2');
  await click('Mark visited');
  await stop('Garden');
  assert.equal(await selected.inputValue(), '2');
  assert.match(await panel.innerText(), /07:35/);
  await page.locator('#language').selectOption('es');
  await panel.getByText('Hoy', { exact: true }).waitFor();
  assert.match(await panel.innerText(), /2,15/);
  await click('Marcar como visitada');
  await stop('Ferry');
  assert.equal(await panel.getByRole('button', { name: /Google Maps/ }).count(), 0);
  assert.match(await panel.innerText(), /ubicación/);
  await click('Marcar como visitada');
  await panel.getByText('Visitas de hoy completadas', { exact: true }).waitFor();
  assert.equal(await selected.inputValue(), '2');
  assert.equal(await panel.getByRole('button').count(), 0);
  assert.equal(await page.evaluate(() => window.opened.length), 1);
  assert.deepEqual(errors, []);
});

test('Today advances the date at local midnight and updates manual weather without a network call', async t => {
  const { root, dist } = workspace(t);
  await buildClient(root);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ offline: true, viewport: { width: 320, height: 720 }, timezoneId: 'Pacific/Honolulu' });
  page.setDefaultTimeout(5000);
  await page.clock.install({ time: new Date('2030-02-28T22:59:30Z') });
  await page.goto(pathToFileURL(join(dist, 'index.html')).href);
  await page.locator('#restore-file').setInputFiles({
    name: 'trip.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(toBackup(tour()))),
  });
  const panel = page.locator('#mobile-today');
  await panel.getByText('No stops scheduled for today.', { exact: true }).waitFor();
  const session = await page.context().newCDPSession(page);
  await session.send('Network.overrideNetworkState', {
    offline: true, latency: 0, uploadThroughput: -1, downloadThroughput: -1,
  });
  await page.waitForFunction(() => !navigator.onLine);
  await page.clock.fastForward(60000);
  await panel.getByRole('heading', { name: 'Market' }).waitFor();
  assert.equal(await panel.getByRole('button', { name: /Google Maps/ }).count(), 0);
  await panel.getByText('No saved weather for this stop.', { exact: true }).waitFor();
  await page.getByText('Weather & clothing', { exact: true }).click();
  await page.getByRole('button', { name: 'Add weather' }).click();
  await page.locator('dialog input[name=temperature]').fill('14');
  await page.locator('dialog input[name=rain]').fill('35');
  await page.locator('dialog input[name=wind]').fill('5');
  await page.locator('dialog button[type=submit]').click();
  await panel.getByText(/14 °C.*35%/).waitFor();
  await page.clock.fastForward(6 * 3600000);
  await panel.getByText('Saved weather is out of date.').waitFor();
});

test('Today shows an overnight departure before midnight and enables completion on the visit date', async t => {
  let trip = tour();
  const { dayId, visits } = trip.days[0];
  visits[0].time = '00:05';
  trip = configureRoute(trip, { legs: [{ dayId, fromId: null, toId: visits[0].visitId, mode: 'walking', minutes: 20 }] });
  const { root, dist } = workspace(t);
  await buildClient(root);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 720 }, hasTouch: true, timezoneId: 'Pacific/Honolulu' });
  page.setDefaultTimeout(4000);
  await page.clock.install({ time: new Date('2030-02-28T22:45:00Z') });
  await page.goto(pathToFileURL(join(dist, 'index.html')).href);
  await page.locator('#restore-file').setInputFiles({
    name: 'trip.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(toBackup(trip))),
  });
  const panel = page.locator('#mobile-today');
  await panel.getByText(/Leave now.*23:45/).waitFor();
  assert.match(await panel.innerText(), /Tomorrow.*00:05/s);
  assert.equal(await panel.getByRole('button', { name: 'Mark visited' }).count(), 0);
  await page.clock.fastForward(16 * 60000);
  await panel.getByRole('button', { name: 'Mark visited' }).tap();
  await panel.getByRole('heading', { name: 'Garden' }).waitFor();
});

for (const missingZone of [false, true]) test('Today records the previous night’s stop after midnight ' +
  (missingZone ? 'before an unresolved local stop' : 'before an empty day'), async t => {
  let trip = tour('2030-03-02');
  trip.days[0].visits[2].time = '23:30';
  if (missingZone) {
    const { dayId } = trip.days[1];
    trip = addVisit(trip, dayId, { name: 'Hill', time: '08:00' });
    trip = addVisit(trip, dayId, { name: 'Cafe', time: '09:00', timeZone: 'Europe/Paris' });
  }
  const { root, dist } = workspace(t);
  await buildClient(root);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ offline: true, viewport: { width: 320, height: 720 }, hasTouch: true, timezoneId: 'Pacific/Honolulu' });
  page.setDefaultTimeout(4000);
  await page.clock.install({ time: new Date('2030-03-01T23:10:00Z') });
  await page.goto(pathToFileURL(join(dist, 'index.html')).href);
  await page.locator('#restore-file').setInputFiles({
    name: 'trip.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(toBackup(trip))),
  });
  const panel = page.locator('#mobile-today');
  await panel.getByRole('heading', { name: 'Ferry' }).waitFor();
  const picker = page.locator('select[name=day]');
  await picker.selectOption('1');
  assert.match(await panel.innerText(), /Yesterday.*23:30.*40 min late/s);
  await panel.getByRole('button', { name: 'Mark visited' }).tap();
  await panel.getByText(missingZone ? 'Set a time zone to check the departure.' : 'No stops scheduled for today.',
    { exact: true }).waitFor();
  assert.equal(await picker.inputValue(), '1');
  const [file] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Download backup', exact: true }).tap()]);
  const { readFile } = await import('node:fs/promises');
  const backup = JSON.parse(await readFile(await file.path(), 'utf8'));
  assert.equal(backup.trip.visitFacts[0].actualDate, '2030-03-02');
});

for (const engine of [chromium, webkit]) test(engine.name() + ' Today explains a rejected local change and reloads instead of retrying invalid input', async t => {
  const { root, dist } = workspace(t);
  await buildClient(root);
  const browser = await engine.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 720 }, hasTouch: true });
  page.setDefaultTimeout(6000);
  await page.clock.setFixedTime(new Date(at));
  await page.goto(pathToFileURL(join(dist, 'index.html')).href);
  await page.locator('#restore-file').setInputFiles({
    name: 'trip.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(toBackup(tour()))),
  });
  const card = page.locator('#mobile-today');
  await card.getByRole('heading', { name: 'Market' }).waitFor();
  const spanish = engine === webkit;
  if (spanish) await page.locator('#language').selectOption('es');
  // Inject a domain rejection inside the save. This differs from a
  // transaction abort and must not be described as a storage problem.
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name !== 'trips') return put.apply(this, args);
      IDBObjectStore.prototype.put = put;
      throw new RangeError('Total spending is too large.');
    };
  });
  const mark = card.locator('#today-done');
  await mark.tap();
  const alert = card.getByRole('alert');
  await alert.waitFor();
  const message = 'Total spending is too large.';
  assert.equal(await alert.innerText(), spanish ? domain[message] : message);
  assert.equal(await mark.isEnabled(), false);
  await card.getByRole('button', { name: spanish ? domain['Reload trip'] : 'Reload trip', exact: true }).tap();
  await alert.waitFor({ state: 'hidden' });
  assert.equal(await card.locator('#today-stop').innerText(), 'Market');
  assert.ok(await mark.isEnabled());
});

for (const engine of [chromium, webkit]) test(engine.name() + ' Today permits retry after an aborted local planner write', async t => {
  const { root, dist } = workspace(t);
  await buildClient(root);
  const browser = await engine.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 720 }, hasTouch: true });
  page.setDefaultTimeout(5000);
  await page.route('**/*', route => route.request().url().startsWith('file:') ? route.continue() : route.abort());
  await page.clock.setFixedTime(new Date(at));
  await page.goto(pathToFileURL(join(dist, 'index.html')).href);
  await page.locator('#restore-file').setInputFiles({
    name: 'trip.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(toBackup(tour('2030-03-03')))),
  });
  const card = page.locator('#mobile-today');
  await card.getByRole('heading', { name: 'Market' }).waitFor();
  const spanish = engine === webkit;
  if (spanish) await page.locator('#language').selectOption('es');
  const day = page.locator('select[name=day]');
  await day.selectOption('2');
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      const result = put.apply(this, args);
      if (this.name === 'trips') {
        IDBObjectStore.prototype.put = put;
        this.transaction.abort();
      }
      return result;
    };
  });
  const mark = card.locator('#today-done');
  await mark.tap();
  const error = card.getByRole('alert');
  await error.waitFor();
  assert.ok(await mark.isEnabled(), 'A failed local write must not lock the button');
  const message = 'Visit not saved. Check your device storage and try again.';
  assert.equal(await error.innerText(), spanish ? domain[message] : message);
  assert.equal(await card.locator('#today-stop').innerText(), 'Market');
  assert.equal(await day.inputValue(), '2');
  await mark.tap();
  await card.getByRole('heading', { name: 'Garden' }).waitFor();
  assert.equal(await error.count(), 0);
  assert.equal(await day.inputValue(), '2');
  const [file] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: spanish ? planner['Download backup'] : 'Download backup', exact: true }).tap()]);
  const { readFile } = await import('node:fs/promises');
  const backup = JSON.parse(await readFile(await file.path(), 'utf8'));
  assert.equal(backup.trip.visitFacts.length, 1);
  assert.equal(backup.trip.visitFacts[0].visitId, backup.trip.days[0].visits[0].visitId);
});
