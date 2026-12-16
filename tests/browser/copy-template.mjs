import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { buildClient } from '../../scripts/build.mjs';
import { sample, workspace } from '../client-fixture.mjs';

for (const bundled of [false, true]) {
  test(`copy a ${bundled ? 'bundled example' : 'local template without examples'} offline and reopen it`, async t => {
    const { root, dist, putExample } = workspace(t);
    if (bundled) putExample(sample);
    await buildClient(root, { withExample: bundled });
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ offline: true, viewport: { width: bundled ? 1280 : 360, height: 800 } });
    page.setDefaultTimeout(4000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.name));
    page.on('request', request => { if (!request.url().startsWith('file:')) errors.push('Unexpected network request'); });
    await page.goto(pathToFileURL(join(dist, 'index.html')).href);
    await page.locator('#library').waitFor();
    const click = name => page.getByRole('button', { name, exact: true }).click();
    const preview = async () => {
      if (bundled) await page.getByRole('button', { name: /example/i }).click();
      else await page.locator('#template').setInputFiles({
        name: 'sample.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(sample)),
      });
      await page.locator('#preview').waitFor();
      const text = await page.locator('#preview').innerText();
      assert.match(text, /hours and prices/i);
      assert.match(text, /Harbor/);
      assert.match(text, /Meal/);
    };
    await preview();
    await click('Use this template');
    await click('Cancel');
    assert.equal(await page.locator('#trips li').count(), 0);
    await click('Use this template');
    const form = page.getByRole('dialog', { name: 'Copy itinerary' });
    await form.getByLabel('Trip name').fill('Harbor afternoon');
    await form.getByLabel('Destination').fill('Bay');
    await form.getByLabel('Travelers').fill('A, B');
    await form.getByLabel('Start date').fill('2031-04-01');
    assert.ok(await form.evaluate(dialog => dialog.scrollWidth <= dialog.clientWidth));
    await click('Create trip');
    await page.getByRole('heading', { name: 'Harbor afternoon' }).waitFor();
    assert.match(await page.locator('.summary').innerText(), /Bay.*2031-04-01.*2 travelers.*JPY/);
    const downloaded = page.waitForEvent('download');
    await click('Download backup');
    const { trip } = JSON.parse(readFileSync(await (await downloaded).path(), 'utf8'));
    assert.deepEqual(trip.days[0].visits.map(visit => visit.name), ['Harbor', 'Snack']);
    assert.deepEqual(trip.expenses, []);
    assert.ok(trip.routeData.stops.some(rule => rule.visitId === trip.days[0].visits[1].visitId && rule.meal));
    await page.reload();
    await click('Harbor afternoon');
    await click('Delete trip');
    await click('Confirm deletion');
    await page.locator('#library').waitFor();
    assert.equal(await page.locator('#trips li').count(), 0);
    await preview();
    await click('Close preview');
    assert.deepEqual(errors, []);
  });
}
