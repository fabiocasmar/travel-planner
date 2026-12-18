import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { buildClient } from '../../scripts/build.mjs';
import { workspace } from '../client-fixture.mjs';

test('offline shortlist respects strict criteria, survives reload, protects stale tabs and stays out of backups', async t => {
  const { root, dist } = workspace(t);
  await buildClient(root);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ offline: true, hasTouch: true, viewport: { width: 375, height: 812 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.name));
  page.on('request', request => { if (!request.url().startsWith('file:')) errors.push('Unexpected network request'); });
  page.context().setDefaultTimeout(4000);
  await page.goto(pathToFileURL(join(dist, 'index.html')).href);
  const click = (name, root = page) => root.getByRole('button', { name, exact: true }).tap();
  const field = name => page.getByLabel(name, { exact: true });
  const fits = async () => assert.ok(await page.evaluate(() =>
    document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('dialog[open]')]
      .every(dialog => dialog.scrollWidth <= dialog.clientWidth)));
  const backup = async () => {
    const pending = page.waitForEvent('download');
    await click('Download backup');
    return JSON.parse(readFileSync(await (await pending).path(), 'utf8'));
  };
  await click('Save an idea');
  await field('Trip name').fill('Journey');
  await field('Currency').fill('EUR');
  await field('Budget').fill('1000');
  await click('Save idea');
  const before = await backup();
  await click('Trip preferences');
  await field('Interests').fill('Art');
  await field('Transport').fill('Private preference');
  await click('Save preferences');
  await click('Compare destinations');
  await click('Set criteria');
  await field('Comparison brief').fill('Quiet time');
  await field('Interests · Art').check();
  await field('Exclude overnight transfers').check();
  await page.getByLabel(/^Budget · /).check();
  await field('Stay within budget').check();
  await click('Save criteria');
  await click('Review request');
  const request = JSON.parse(await field('Request JSON').inputValue());
  assert.deepEqual(request.preferences, { interests: 'Art' });
  assert.doesNotMatch(JSON.stringify(request), /Private|Journey|tripId|participants|expenses/);
  await click('Close', page.getByRole('dialog', { name: 'Review request' }));
  await click('Add destination');
  await field('Destination').fill('Harbor');
  await field('Travel window').fill('Summer');
  await page.getByRole('combobox', { name: 'Overnight transfers', exact: true }).selectOption('no');
  await field('Estimated total').fill('850');
  await field('Public source URL').fill('https://source.example.invalid/fares');
  await field('Date checked').fill('2020-01-02');
  await field('I checked the price and conditions at this source').check();
  await fits();
  await click('Add to comparison');
  const card = name => page.getByRole('article', { name });
  await card('Harbor').getByText(/150.00 remaining/).waitFor();
  await click('Save candidate', card('Harbor'));
  await card('Harbor').getByText('Saved', { exact: true }).waitFor();
  await click('Import suggestions');
  await field('Response JSON').fill(JSON.stringify({
    schemaVersion: 1, kind: 'destination-options', requestId: request.requestId,
    candidates: [{ destination: 'Marina', seasonal: 'Warm evenings', overnight: 'yes' }, { destination: 'South Bay' }],
  }));
  await click('Add suggestions');
  await card('Marina').getByText(/Seasonal information/).waitFor();
  assert.ok(await card('Marina').getByRole('button', { name: 'Save candidate' }).isDisabled());
  await card('Marina').getByText(/Unconfirmed/).waitFor();
  await fits();
  const stale = await page.context().newPage();
  await stale.goto(page.url());
  await click('Journey', stale);
  await click('Compare destinations', stale);
  await stale.getByRole('article', { name: 'Marina' }).waitFor();
  await click('Dismiss', card('Marina'));
  await card('Marina').getByText('Dismissed', { exact: true }).waitFor();
  await click('Dismiss', stale.getByRole('article', { name: 'Harbor' }));
  await stale.getByRole('alert').filter({ hasText: /changed elsewhere/ }).waitFor();
  await page.reload();
  await click('Journey');
  await click('Compare destinations');
  await card('Marina').getByText('Dismissed', { exact: true }).waitFor();
  await card('Harbor').getByText('Saved', { exact: true }).waitFor();
  await click('Close');
  assert.deepEqual(await backup(), before);
  await click('Delete trip');
  await click('Confirm deletion');
  await page.locator('#library').waitFor();
  await page.locator('#restore-file').setInputFiles({
    name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(before)),
  });
  await click('Compare destinations');
  await page.getByText(/No destinations yet/).waitFor();
  assert.equal(await page.getByRole('article').count(), 0);
  await click('Dismiss', stale.getByRole('article', { name: 'South Bay' }));
  await stale.getByRole('alert').filter({ hasText: /trip changed/ }).waitFor();
  assert.deepEqual(errors, []);
});

test('a title-only idea can compare different seasons manually with no assistant or budget', async t => {
  const { root, dist } = workspace(t);
  await buildClient(root);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ offline: true });
  page.setDefaultTimeout(4000);
  await page.goto(pathToFileURL(join(dist, 'index.html')).href);
  const click = name => page.getByRole('button', { name, exact: true }).click();
  await click('Save an idea');
  await page.getByLabel('Trip name', { exact: true }).fill('Anytime');
  await click('Save idea');
  await click('Compare destinations');
  for (const season of ['Spring', 'Autumn']) {
    await click('Add destination');
    await page.getByLabel('Destination', { exact: true }).fill('Hillside');
    await page.getByLabel('Travel window', { exact: true }).fill(season);
    await click('Add to comparison');
    await page.getByRole('article', { name: 'Hillside · ' + season }).getByText('Cost unknown').waitFor();
  }
  assert.equal(await page.getByRole('article').count(), 2);
  assert.equal(await page.getByRole('button', { name: 'Review request' }).count(), 0);
});
