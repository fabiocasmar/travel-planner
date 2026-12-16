import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { build } from 'esbuild';

let browser;
let source;
before(async () => {
  source = (await build({
    entryPoints: ['src/ui/transport.mjs'], bundle: true, write: false,
    format: 'iife', globalName: 'transport',
  })).outputFiles[0].text;
  browser = await chromium.launch();
});
after(async () => { await browser?.close(); });

async function setup(t) {
  const page = await browser.newPage({ offline: true });
  t.after(() => page.close());
  page.setDefaultTimeout(1500);
  await page.route('https://planner.invalid/', route => route.fulfill({
    contentType: 'text/html', body: '<!doctype html><title>Transport</title><main></main>',
  }));
  await page.goto('https://planner.invalid/');
  const requests = [];
  page.on('request', request => requests.push(request.url()));
  t.after(() => assert.deepEqual(requests, []));
  await page.addScriptTag({ content: source });
  async function show({ mode = 'train', city = 'Port', tripId = 'first', fail = false, previous = true } = {}) {
    await page.evaluate(({ mode, city, tripId, fail, previous }) => {
      document.querySelector('main').replaceChildren(transport.renderDirections(
        { name: 'Harbor', location: 'Pier', city, mode },
        previous ? { name: 'Hall', location: 'Plaza' } : null,
        { tripId, destinations: ['Port'] },
        async value => {
          if (fail) throw new Error('Write rejected');
          window.lastMode = value;
        },
      ));
    }, { mode, city, tripId, fail, previous });
  }
  return { page, show };
}

test('an imported leg can be corrected, with an explicitly opened driving link', async t => {
  const { page, show } = await setup(t);
  await show({ mode: 'Night shuttle' });
  const picker = page.getByLabel('Travel mode to Harbor');
  assert.equal(await picker.inputValue(), 'Night shuttle');
  assert.equal(await page.getByRole('link').count(), 0);
  await picker.selectOption('vehicle');
  assert.equal(await page.evaluate(() => window.lastMode), 'vehicle');
  const link = page.getByRole('link', { name: 'Vehicle directions' });
  assert.equal(new URL(await link.getAttribute('href')).searchParams.get('travelmode'), 'driving');
  assert.equal(await link.getAttribute('target'), '_blank');
  assert.match(await link.getAttribute('rel'), /noreferrer/);
  await show({ mode: 'walking', fail: true });
  await picker.selectOption('bus');
  await page.getByRole('alert').waitFor();
  assert.equal(await picker.inputValue(), 'walking');
  await show({ mode: 'driving', previous: false });
  assert.equal(await page.getByRole('link').count(), 0);
});

test('operator URLs require an explicit city and stay private to each trip, city and service', async t => {
  const { page, show } = await setup(t);
  await show({ city: '' });
  assert.equal(await page.locator('details').count(), 0);
  await show();
  await page.locator('summary').click();
  const field = page.getByLabel('Operator URL for Port');
  const save = page.getByRole('button', { name: 'Save link' });
  await field.fill('http://rail.example/');
  await save.click();
  assert.equal(await page.getByRole('link').count(), 0);
  await field.fill('https://rail.example/lines');
  await save.click();
  assert.equal(await page.getByRole('link').getAttribute('href'), 'https://rail.example/lines');
  for (const override of [{ city: '' }, { city: 'Hill' }, { tripId: 'other' }, { mode: 'ferry' }]) {
    await show(override);
    assert.equal(await page.getByRole('link').count(), 0);
  }
  await show();
  assert.equal(await page.getByRole('link').getAttribute('href'), 'https://rail.example/lines');
  await page.locator('summary').click();
  await page.getByRole('button', { name: 'Remove link' }).click();
  await show();
  assert.equal(await page.getByRole('link').count(), 0);
});

test('deleting a trip clears its saved operators only', async t => {
  const { page, show } = await setup(t);
  for (const tripId of ['first', 'first2']) {
    await show({ tripId });
    await page.locator('summary').click();
    await page.getByLabel('Operator URL for Port').fill('https://rail.example/');
    await page.getByRole('button', { name: 'Save link' }).click();
  }
  await page.evaluate(() => transport.clearOperators('first'));
  await show();
  assert.equal(await page.getByRole('link').count(), 0);
  await show({ tripId: 'first2' });
  assert.equal(await page.getByRole('link').count(), 1);
});

test('repeat legs refresh after updating a service even after editing another city', async t => {
  const { page } = await setup(t);
  await page.evaluate(() => {
    for (const city of ['Port', 'Hill', 'Port']) {
      document.querySelector('main').append(transport.renderDirections(
        { name: 'Station', location: 'Platform', city, mode: 'train' },
        { location: 'Library' }, { tripId: 'first' }, async () => {},
      ));
    }
  });
  const rows = page.locator('.leg');
  for (const index of [1, 0]) {
    const row = rows.nth(index);
    await row.locator('summary').click();
    await row.locator('input').fill('https://rail.example/line-' + index);
    await row.getByRole('button', { name: 'Save link' }).click();
  }
  assert.deepEqual(await page.getByRole('link').evaluateAll(links => links.map(link => link.href)),
    ['https://rail.example/line-0', 'https://rail.example/line-1', 'https://rail.example/line-0']);
});
