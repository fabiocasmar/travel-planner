import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { buildClient } from '../../scripts/build.mjs';
import { addVisit, createTrip, toBackup } from '../../src/domain/trips.mjs';
import { configureRoute } from '../../src/domain/routes.mjs';
import { workspace } from '../client-fixture.mjs';

test('undoing a venue change after browser reload restores map data and forecast', async t => {
  const { root, dist } = workspace(t);
  await buildClient(root);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ offline: true, viewport: { width: 375, height: 810 } });
  page.setDefaultTimeout(4000);
  const click = name => page.getByRole('button', { name, exact: true }).click();
  const download = async name => {
    const file = page.waitForEvent('download');
    await click(name);
    return JSON.parse(readFileSync(await (await file).path(), 'utf8'));
  };

  const trip = createTrip({ title: 'Lakeside', startDate: '2030-02-05', endDate: '2030-02-05', currency: 'EUR' });
  const dayId = trip.days[0].dayId;
  const plan = addVisit(trip, dayId, { name: 'Café', location: 'Main plaza', mode: 'bus', estimateMinor: 1200 });
  const visitId = plan.days[0].visits[0].visitId;
  const original = configureRoute(plan, {
    days: [{ dayId, origin: 'Station' }],
    stops: [{ visitId, opens: '08:00', closes: '20:00', latitude: 10, longitude: 15, meal: true }],
    legs: [{ dayId, fromId: null, toId: visitId, mode: 'bus', minutes: 20, estimateMinor: 250 }],
  });
  await page.goto(pathToFileURL(join(dist, 'index.html')).href);
  await page.locator('#library').waitFor();
  await page.locator('#restore-file').setInputFiles({
    name: 'trip.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(toBackup(original))),
  });
  await click('Change restaurant');
  await page.getByLabel('Restaurant location').fill('Harbor');
  await click('Save restaurant');
  await page.getByText('Harbor', { exact: true }).first().waitFor();
  await page.reload();
  await click('Lakeside');
  await click('Undo last change');
  await click('Undo change');
  await page.getByText('Main plaza', { exact: true }).first().waitFor();
  const restored = (await download('Download backup')).trip;
  assert.deepEqual(restored.routeData, original.routeData);
  assert.deepEqual(restored.days, original.days);
  assert.equal((await download('Export forecast')).forecastMinor, 1450);
});
