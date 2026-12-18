import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { chromium, webkit } from 'playwright-core';
import { buildClient } from '../../scripts/build.mjs';
import { toBackup } from '../../src/domain/trips.mjs';
import { workspace } from '../client-fixture.mjs';
import { threePayments } from '../settlement-fixture.mjs';

for (const engine of [chromium, webkit]) {
  test(engine.name() + ' records a partial settlement offline, reopens and reverses it on a phone', async t => {
    const { root, dist } = workspace(t);
    await buildClient(root);
    const browser = await engine.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ hasTouch: true, isMobile: true, viewport: { width: 320, height: 760 } });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.name));
    // WebKit's offline mode blocks the planner file too.
    await page.route('**/*', route => {
      if (route.request().url().startsWith('file:')) return route.continue();
      errors.push('Unexpected request');
      return route.abort();
    });
    const tap = name => page.getByRole('button', { name, exact: true }).tap();
    const fits = async () => assert.ok(await page.evaluate(() =>
      document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('dialog[open]')]
        .every(dialog => dialog.scrollWidth <= dialog.clientWidth)));
    const backup = async () => {
      const download = page.waitForEvent('download');
      await tap('Download backup');
      return JSON.parse(readFileSync(await (await download).path(), 'utf8')).trip;
    };
    await page.goto(pathToFileURL(join(dist, 'index.html')).href);
    const original = toBackup(threePayments());
    assert.equal(original.trip.settlements, undefined);
    await page.locator('#restore-file').setInputFiles({
      name: 'sample.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(original)),
    });
    const due = page.getByText(/Traveler 3 · Sam owes Traveler 1 · Alex.*3\.00/).first();
    await due.waitFor();
    await fits();
    await tap(/^Record settlement · Traveler 3 .*Traveler 1/);
    const amount = page.getByLabel('Settlement amount');
    await amount.fill('3.01');
    await tap('Confirm settlement');
    await page.getByRole('alert').filter({ hasText: /outstanding/ }).waitFor();
    await fits();
    await amount.fill('1.23');
    await tap('Confirm settlement');
    await page.getByText(/Traveler 3 · Sam owes Traveler 1 · Alex.*1\.77/).first().waitFor();
    const saved = await backup();
    assert.equal(saved.settlements.length, 1);
    assert.equal(saved.settlements[0].amountMinor, 123);
    assert.deepEqual(saved.expenses, original.trip.expenses);
    await page.reload();
    await tap('Group outing');
    await tap(/^Reverse settlement · 1 · Traveler 3 .*Traveler 1/);
    await tap('Cancel');
    assert.equal((await backup()).settlements[0].reversed, false);
    await tap(/^Reverse settlement · 1 · Traveler 3 .*Traveler 1/);
    await tap('Confirm reversal');
    await due.waitFor();
    const after = await backup();
    assert.deepEqual(after.expenses, original.trip.expenses);
    assert.equal(after.settlements[0].reversed, true);
    await fits();
    assert.deepEqual(errors, []);
  });
}
