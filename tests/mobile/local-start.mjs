import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { chromium, webkit } from 'playwright-core';
import { buildClient } from '../../scripts/build.mjs';
import { workspace } from '../client-fixture.mjs';

// A non-loopback HTTP origin exercises the browser's own insecure-context
// restrictions. Every request is fulfilled from the fixture or aborted.
const origin = 'http://planner.invalid';
const files = new Set(['/index.html', '/app.js', '/styles.css', '/icon.svg', '/landscape.svg']);

for (const engine of [chromium, webkit]) {
  test(engine.name() + ' saves a moved stop and a purchase without randomUUID on local HTTP', async t => {
    const { root, dist } = workspace(t);
    await buildClient(root);
    const browser = await engine.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({
      viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true, serviceWorkers: 'block',
    });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.name));
    await page.route('**/*', route => {
      const request = route.request();
      const url = new URL(request.url());
      if (request.method() === 'GET' && url.origin === origin && files.has(url.pathname) && !url.search) {
        return route.fulfill({ path: join(dist, url.pathname.slice(1)) });
      }
      errors.push('Unexpected request');
      return route.abort();
    });
    await page.addInitScript(() => {
      const api = window.crypto;
      const randomValues = api.getRandomValues;
      const keys = Reflect.ownKeys(api);
      let weak = false;
      Math.random = () => {
        weak = true;
        throw new Error('Weak randomness');
      };
      window.checkRandomness = () => ({
        secure: isSecureContext,
        uuid: typeof window.crypto.randomUUID,
        strong: typeof randomValues === 'function' && api.getRandomValues === randomValues,
        unchanged: window.crypto === api && Reflect.ownKeys(api).length === keys.length
          && keys.every(key => Object.hasOwn(api, key)),
        weak,
      });
    });
    const check = async () => assert.deepEqual(await page.evaluate(() => window.checkRandomness()), {
      secure: false, uuid: 'undefined', strong: true, unchanged: true, weak: false,
    });
    const tap = name => page.getByRole('button', { name, exact: true }).tap();
    const fill = (name, value) => page.getByLabel(name, { exact: true }).fill(value);
    const select = (name, value) => page.getByRole('combobox', { name, exact: true }).selectOption(value);
    await page.goto(origin + '/index.html');
    await check();
    await tap('Create my trip');
    await fill('Trip name', 'Harbor weekend');
    await fill('Start date', '2032-04-02');
    await fill('End date', '2032-04-03');
    await fill('Currency', 'EUR');
    await fill('Travelers', 'Ari');
    await tap('Create trip');
    const heading = page.getByRole('heading', { name: 'Harbor weekend', exact: true });
    const error = page.getByRole('dialog').getByRole('alert');
    await heading.or(error).waitFor();
    assert.ok(await heading.isVisible(), await error.isVisible() ? await error.innerText() : 'Trip did not open');
    await tap('Add activity');
    await fill('Activity name', 'Pier');
    await tap('Save activity');
    await tap('Move');
    await select('Move to day', { index: 1 });
    await tap('Move activity');
    await page.locator('select[name=day] option:checked').filter({ hasText: '2032-04-03' }).waitFor({ state: 'attached' });
    await tap('Costs');
    await tap('Add expense');
    await fill('Description', 'Lunch');
    await fill('Amount', '12.34');
    await tap('Save expense');
    const costs = page.getByRole('region', { name: 'Expenses', exact: true });
    await costs.getByText(/Spent.*12\.34/).waitFor();
    await check();

    await page.reload();
    await tap('Harbor weekend');
    await select('Trip day', '1');
    await page.getByText('Pier', { exact: true }).first().waitFor();
    assert.equal(await costs.getByText('Lunch', { exact: true }).count(), 1);
    const [file] = await Promise.all([page.waitForEvent('download'), tap('Download backup')]);
    const { trip } = JSON.parse(readFileSync(await file.path(), 'utf8'));
    const [first, second] = trip.days;
    assert.deepEqual(first.visits, []);
    assert.deepEqual(second.visits.map(visit => visit.name), ['Pier']);
    assert.deepEqual(trip.expenses.map(item => [item.dayId, item.amountMinor]), [[second.dayId, 1234]]);
    const ids = [trip.tripId, first.dayId, second.dayId, second.visits[0].visitId, trip.expenses[0].expenseId];
    assert.equal(new Set(ids).size, ids.length);
    for (const id of ids) assert.match(id, /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i);
    await check();
    assert.deepEqual(errors, []);
  });
}
