import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { pathToFileURL } from 'node:url';

test('phone route keeps all markers and links in order and can enter transfer times for pending visits', async t => {
  const result = await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `
        import { createTrip, addVisit } from './src/domain/trips.mjs';
        import { postponeVisit } from './src/domain/visits.mjs';
        import { renderRoute } from './src/ui/routes.mjs';
        const main = document.createElement('main');
        document.body.replaceChildren(main);
        function render(trip) {
          main.replaceChildren(renderRoute(trip, trip.days[0], render));
        }
        let trip = createTrip({ title: 'Long walk', startDate: '2032-03-01', endDate: '2032-03-02', currency: 'EUR' });
        for (let i = 1; i <= 17; i++) {
          trip = addVisit(trip, trip.days[0].dayId, { name: 'Gallery ' + i, mode: 'walking', location: 'Pier ' + i });
        }
        render(postponeVisit(trip, trip.days[0].visits.at(-1).visitId));
      `,
    }, bundle: true, write: false,
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 780 }, hasTouch: true, offline: true });
  page.setDefaultTimeout(3000);
  await page.goto(pathToFileURL('README.md').href);
  await page.addStyleTag({ path: 'src/ui/styles.css' });
  await page.addScriptTag({ content: result.outputFiles[0].text });
  const click = name => page.getByRole('button', { name, exact: true }).first().tap();
  const choice = name => page.getByRole('combobox', { name, exact: true });
  const label = name => page.getByLabel(name, { exact: true });
  const markers = page.locator('svg [data-visit-id]');
  const timeline = page.locator('li[data-visit-id]');
  assert.equal(await markers.count(), 16);
  const ids = nodes => nodes.map(node => node.dataset.visitId);
  assert.deepEqual(await markers.evaluateAll(ids), await timeline.evaluateAll(ids));
  assert.equal(await page.locator('a[data-leg-id]').count(), 15);
  const last = new URL(await page.locator('a[data-leg-id]').last().getAttribute('href'));
  assert.equal(last.searchParams.get('destination'), 'Pier 16');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await click('Add travel time');
  await choice('From').selectOption({ label: 'Gallery 1' });
  await choice('To').selectOption({ label: 'Gallery 17' });
  await choice('Travel mode').selectOption('walking');
  await label('Minutes').fill('12');
  await click('Save travel time');
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await click('Add travel time');
  await choice('From').selectOption({ label: 'Gallery 1' });
  await choice('To').selectOption({ label: 'Gallery 17' });
  await choice('Travel mode').selectOption('walking');
  assert.equal(await label('Minutes').inputValue(), '12');
  await click('Cancel');
  await click('Choose restaurant');
  await label('Restaurant name').fill('Green Table');
  await label('Meal estimate').fill('12.30');
  await click('Save restaurant');
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  assert.equal(await markers.count(), 16);
  assert.match(await timeline.first().innerText(), /Green Table/);
  assert.match(await timeline.first().innerText(), /12\.30/);
});
