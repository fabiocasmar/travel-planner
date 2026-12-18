import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { buildClient } from '../../scripts/build.mjs';
import { addVisit, createTrip } from '../../src/domain/trips.mjs';
import { configureRoute } from '../../src/domain/routes.mjs';
import { validateOuting } from '../outings.mjs';

const train = { city: 'Harbor', mode: 'train', address: 'https://Rail.example.test/routes' };
const reading = {
  visitId: 'pier', context: ['day', '2040-08-10', 20, 5, 'UTC', 'morning'],
  entry: { period: 'morning', checkedAt: Date.now(), feelsLike: 8, wind: 12, rain: 40,
    packed: ['Warm layer'], breaks: false, accessible: false, usePreferences: false, children: false },
};

test('operator links are unique, scoped and restricted to public HTTPS destinations', () => {
  const validate = rows => validateOuting('operators-trip', rows);
  assert.deepEqual(validate([train]), [{ ...train, address: train.address.toLowerCase() }]);
  assert.deepEqual(validate([]), []);
  for (const address of ['javascript:void(0)', 'http://rail.example.test', 'https://127.0.0.1/',
    'https://localhost/', 'https://rail.example.test/routes?code=private', 'https://rail.example.test/#private',
    'https://user' + '@' + 'rail.example.test/']) {
    assert.throws(() => validate([{ ...train, address }]));
  }
  assert.throws(() => validate([{ ...train, mode: 'walking' }]));
  assert.throws(() => validate([train, train]));
  assert.throws(() => validate([{ ...train, secret: true }]));
  assert.throws(() => validateOuting('operators-../one', []));
  assert.throws(() => validateOuting('wishlist', []));
});

test('manual forecasts require valid stop context and a distinct visit per reading', () => {
  const validate = rows => validateOuting('weather-trip', rows);
  assert.deepEqual(validate([reading]), [reading]);
  assert.throws(() => validate([reading, reading]));
  assert.throws(() => validate([{ ...reading, entry: { ...reading.entry, rain: 101 } }]));
  for (const [index, value] of [[0, '/'], [1, '2040-02-31'], [2, -91], [3, 181], [4, 'unknown'], [5, 'night']]) {
    assert.throws(() => validate([{ ...reading, context: reading.context.with(index, value) }]));
  }
});

test('the hosted planner reopens private outing settings across fresh browsers without a device cache', async t => {
  const files = await buildClient(fileURLToPath(new URL('../../', import.meta.url)), { hosted: true });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  let trip = createTrip({ title: 'Coast', startDate: '2040-08-10', endDate: '2040-08-10' });
  const day = trip.days[0].dayId;
  trip = addVisit(trip, day, { name: 'Port', location: 'Pier', timeZone: 'UTC', time: '09:00' });
  trip = addVisit(trip, day, { name: 'Museum', city: 'Harbor', location: 'Gallery', mode: 'train' });
  trip = configureRoute(trip, { stops: [{ visitId: trip.days[0].visits[0].visitId, latitude: 20, longitude: 5 }] });
  trip.revision = 1;
  const entries = [];
  async function open() {
    const page = await browser.newPage();
    page.setDefaultTimeout(4000);
    await page.route('**/*', async route => {
      const request = route.request();
      const url = new URL(request.url());
      assert.equal(url.origin, 'https://planner.example.test');
      if (request.method() === 'GET') {
        const name = url.pathname.slice('/planner/'.length) || 'index.html';
        const types = { js: 'text/javascript', html: 'text/html', css: 'text/css', svg: 'image/svg+xml' };
        return route.fulfill({ contentType: types[name.split('.').at(-1)], body: files.get(name) });
      }
      const { action, key, value } = request.postDataJSON();
      if (action === 'list') return route.fulfill({ json: { trips: [trip] } });
      if (action === 'load') return route.fulfill({ json: { trip } });
      if (action === 'private') return route.fulfill({ json: { entries } });
      assert.equal(action, 'putPrivate');
      const row = { key, value: validateOuting(key, value), revision: crypto.randomUUID() };
      entries.push(row);
      return route.fulfill({ json: row });
    });
    await page.goto('https://planner.example.test/planner/#trip=' + trip.tripId);
    await page.getByText('Weather & clothing', { exact: true }).click();
    return page;
  }
  const first = await open();
  await first.getByText('Train operator · Harbor').click();
  await first.getByLabel('Operator URL for Harbor').fill(train.address);
  await first.getByText('Save link', { exact: true }).click();
  await first.getByRole('link', { name: 'Train operator from Pier to Gallery' }).waitFor();
  await first.getByText('Add weather', { exact: true }).click();
  await first.getByLabel('Feels like (°C)').fill('8');
  await first.getByLabel('Wind (km/h)').fill('12');
  await first.getByLabel('Rain chance (%)').fill('40');
  await first.getByText('Save weather', { exact: true }).click();
  await first.getByText('Update weather', { exact: true }).waitFor();
  assert.deepEqual(entries.map(item => item.key), ['operators-' + trip.tripId, 'weather-' + trip.tripId]);
  assert.equal(await first.evaluate(() => localStorage.length), 0);
  await first.close();
  const second = await open();
  await second.getByText('Update weather', { exact: true }).waitFor();
  assert.equal(await second.getByRole('link', { name: 'Train operator from Pier to Gallery' }).getAttribute('href'), train.address.toLowerCase());
});

test('the hosted owner bundle limits weather access to the exact forecast path', async () => {
  const hosted = await buildClient(fileURLToPath(new URL('../../', import.meta.url)), { hosted: true });
  const targets = hosted.get('index.html').match(/connect-src ([^;]+)/g);
  assert.deepEqual(targets, ["connect-src 'self' https://tile.openstreetmap.org https://api.open-meteo.com/v1/forecast"]);
  assert.match(hosted.get('app.js'), /Review forecast request/);
});
