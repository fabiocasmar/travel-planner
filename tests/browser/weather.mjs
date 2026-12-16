import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

test('mobile weather stays local, responds to fresh entries and hides stale or unscoped advice', async t => {
  const source = await build({
    entryPoints: ['src/ui/weather.mjs'], bundle: true, write: false, format: 'iife', globalName: 'weather',
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ offline: true, viewport: { width: 360, height: 800 }, hasTouch: true });
  page.setDefaultTimeout(2500);
  await page.clock.install({ time: new Date('2040-08-09T23:30:00Z') });
  await page.route('https://planner.invalid/', route => route.fulfill({
    contentType: 'text/html', body: '<!doctype html><main class="wrap"></main>',
  }));
  await page.goto('https://planner.invalid/');
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', () => errors.push('Unexpected network request'));
  await page.addStyleTag({ path: 'src/ui/styles.css' });
  await page.addScriptTag({ content: source.outputFiles[0].text });
  const show = () => page.evaluate(() => {
    const day = { dayId: 'day', date: '2040-08-10', visits: [
      { visitId: 'east', name: 'Pier', time: '10:00', timeZone: 'Asia/Tokyo' },
      { visitId: 'west', name: 'Hill', time: '15:00', timeZone: 'America/Los_Angeles' },
    ] };
    const trip = { tripId: 'trip', days: [day], routeData: {
      stops: day.visits.map((v, i) => ({ visitId: v.visitId, latitude: i, longitude: i })),
    } };
    const prefs = { getTrip: id => id === 'trip' ? { accessibility: 'Step-free', ageRanges: 'Adults only' } : {} };
    document.querySelector('main').replaceChildren(weather.renderWeather(trip, day, prefs));
  });
  const click = name => page.getByRole('button', { name, exact: true }).click();
  const fill = (label, value) => page.getByLabel(label, { exact: true }).fill(value);
  const summary = page.getByText('Weather & clothing', { exact: true });
  const screen = page.locator('main');
  await show();
  await summary.click();
  await click('Add weather');
  await fill('Feels like (°C)', '8');
  await fill('Wind (km/h)', '30');
  await fill('Rain chance (%)', '70');
  await page.getByLabel('Warm layer').check();
  await page.getByLabel('Use trip preferences').check();
  assert.doesNotMatch(await page.getByRole('dialog').innerText(), /child/i);
  assert.ok(await page.evaluate(() => document.querySelector('dialog').scrollWidth <= innerWidth));
  await click('Save weather');
  assert.match(await screen.innerText(), /Warm layer/);
  assert.match(await screen.innerText(), /Step-free/);
  assert.doesNotMatch(await screen.innerText(), /child/i);
  await click('Update weather');
  await fill('Feels like (°C)', '25');
  await click('Save weather');
  assert.match(await screen.innerText(), /Light top/);
  assert.doesNotMatch(await screen.innerText(), /Warm layer/);
  await show();
  await summary.click();
  await page.getByRole('button', { name: 'Update weather' }).waitFor();
  assert.match(await screen.innerText(), /Light top/);
  await page.clock.fastForward('06:01:00');
  await page.getByText('Last saved weather', { exact: true }).waitFor();
  await click('Update weather');
  await fill('Forecast age (hours)', '12');
  await click('Save weather');
  assert.match(await screen.innerText(), /Last saved weather/);
  assert.doesNotMatch(await screen.innerText(), /Light top|Step-free/);
  await page.getByRole('combobox', { name: 'Weather stop' }).selectOption('west');
  assert.doesNotMatch(await screen.innerText(), /Last saved weather|Step-free/);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.deepEqual(errors, []);
});
