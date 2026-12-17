import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import ICAL from 'ical.js';
import { chromium } from 'playwright-core';
import { buildClient } from '../../scripts/build.mjs';
import { addVisit, createTrip } from '../../src/domain/trips.mjs';

test('hosted owner downloads the displayed selection with no extra request or storage', async t => {
  const assets = await buildClient(fileURLToPath(new URL('../../', import.meta.url)), { hosted: true });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ timezoneId: 'Asia/Tokyo' });
  page.setDefaultTimeout(5000);
  const origin = 'https://planner.example.test';
  let trip = createTrip({ title: 'Private stay', startDate: '2030-06-01', endDate: '2030-06-01' });
  trip = addVisit(trip, trip.days[0].dayId, { name: 'Harbor', time: '23:45', durationMinutes: 30 });
  trip = addVisit(trip, trip.days[0].dayId, {
    name: 'Exhibit', location: 'Gallery', time: '23:45', timeZone: 'Europe/Paris', durationMinutes: 60, note: 'Private note',
  });
  const errors = [], actions = [];
  page.on('pageerror', error => errors.push(error.name));
  await page.route('**/*', route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin === origin && url.pathname.startsWith('/planner/')) {
      const name = url.pathname.slice('/planner/'.length) || 'index.html';
      if (request.method() === 'GET' && assets.has(name)) {
        const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml' };
        return route.fulfill({ contentType: types[name.split('.').at(-1)], body: assets.get(name) });
      }
      if (request.method() === 'POST' && name === 'api') {
        const { action } = request.postDataJSON();
        actions.push(action);
        if (action === 'private') return route.fulfill({ json: { entries: [] } });
        if (action === 'list') return route.fulfill({ json: { trips: [trip] } });
        if (action === 'load') return route.fulfill({ json: { trip } });
      }
    }
    errors.push('Unexpected request');
    return route.abort();
  });
  const click = name => page.getByRole('button', { name, exact: true }).click();
  await page.goto(origin + '/planner/#trip=' + trip.tripId);
  await click('Export calendar');
  const dialog = page.getByRole('dialog');
  await dialog.getByText(/set a time zone/i).waitFor();
  await click('Select all');
  assert.ok(await dialog.getByRole('checkbox', { name: /Harbor/ }).isDisabled());
  const [file] = await Promise.all([page.waitForEvent('download'), click('Download .ics')]);
  const text = readFileSync(await file.path(), 'utf8');
  assert.doesNotMatch(text, /Private|Harbor/);
  const calendar = new ICAL.Component(ICAL.parse(text));
  const events = calendar.getAllSubcomponents('vevent').map(item => new ICAL.Event(item));
  assert.deepEqual(events.map(event => event.summary), ['Exhibit']);
  assert.equal(events[0].startDate.toString(), '2030-06-01T21:45:00Z');
  assert.equal(events[0].endDate.toString(), '2030-06-01T22:45:00Z');
  assert.deepEqual(actions.sort(), ['list', 'load', 'private']);
  assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0);
  assert.deepEqual(errors, []);
});
