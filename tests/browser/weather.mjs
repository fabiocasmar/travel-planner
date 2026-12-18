import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { planner } from '../../src/i18n/planner.mjs';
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

test('owner weather rendering tolerates missing days, undated ideas and unsupported zones', async t => {
  const source = await build({
    stdin: { resolveDir: process.cwd(), contents: `
      import { site } from './src/ui/site.mjs';
      import { hostedWeather } from './src/ui/hosted-weather.mjs';
      import { chooseLanguage } from './src/i18n/language.mjs';
      import { planner } from './src/i18n/planner.mjs';
      export const language = locale => chooseLanguage(locale, planner);
      site.hostedWeather = hostedWeather;
      export { renderWeather } from './src/ui/weather.mjs';` },
    bundle: true, write: false, format: 'iife', globalName: 'weather',
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ offline: true });
  const errors = [];
  page.on('pageerror', error => errors.push(error.name));
  await page.route('**/*', route => { errors.push('Unexpected request'); return route.abort(); });
  await page.setContent('<main></main>');
  await page.addScriptTag({ content: source.outputFiles[0].text });
  const hidden = await page.evaluate(() => {
    const empty = { days: [] };
    const day = { dayId: 'idea', visits: [] };
    const missing = [undefined, null].map(item => weather.renderWeather(empty, item).hidden);
    missing.push(weather.renderWeather({ days: [day] }, day).hidden);
    const stop = { visitId: 'stop', name: 'Walk', timeZone: 'Invalid/Zone', time: '10:00' };
    const active = { ...day, date: '2040-08-10', visits: [stop] };
    const trip = { days: [active], routeData: { stops: [{ visitId: 'stop', latitude: 1, longitude: 2 }] } };
    const section = weather.renderWeather(trip, active);
    document.querySelector('main').append(section);
    section.open = true;
    return missing;
  });
  assert.deepEqual(hidden, [true, true, true]);
  const unsupported = 'This device does not recognize a stop’s time zone. Choose a supported time zone for that stop.';
  const panel = page.locator('#trip-weather');
  assert.ok((await panel.innerText()).includes(unsupported));
  assert.doesNotMatch(await panel.innerText(), /Add a date|coordinates/);
  assert.equal(await page.getByRole('button', { name: 'Review forecast request' }).count(), 0);
  const show = (completed, locale = 'en') => page.evaluate(({ completed, locale }) => {
    weather.language(locale);
    const day = { dayId: 'day', date: '2040-08-10', visits: [
      { visitId: 'unknown', name: 'Walk', timeZone: 'Invalid/Zone' },
      { visitId: 'valid', name: 'Pier', timeZone: 'UTC' },
    ] };
    const trip = { tripId: 'trip', days: [day], visitFacts: day.visits.slice(0, completed).map(({ visitId }) => ({ visitId })),
      routeData: { stops: day.visits.map(({ visitId }) => ({ visitId, latitude: 1, longitude: 2 })) } };
    const section = weather.renderWeather(trip, day);
    document.querySelector('main').replaceChildren(section);
    section.open = true;
  }, { completed, locale });
  await show(0, 'es');
  assert.ok(planner[unsupported] && (await panel.innerText()).includes(planner[unsupported]));
  assert.equal(await panel.locator('option').count(), 1);
  await show(1);
  assert.equal(await panel.locator('option').count(), 1);
  assert.doesNotMatch(await panel.innerText(), /Only upcoming|Add a date|Add coordinates|recognize|complete/);
  await show(2);
  assert.match(await panel.innerText(), /All stops for this day are complete/);
  assert.equal(await panel.locator('button, select').count(), 0);
  assert.deepEqual(errors, []);
});
