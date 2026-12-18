import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium, webkit } from 'playwright-core';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildClient } from '../../scripts/build.mjs';
import { workspace } from '../client-fixture.mjs';
import { createTrip, addVisit, addExpense, toBackup } from '../../src/domain/trips.mjs';

for (const engine of [chromium, webkit]) test(engine.name() + ' previews a private copy and leaves the original untouched', async t => {
  const { root, dist } = workspace(t);
  await buildClient(root);
  const browser = await engine.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 730 }, hasTouch: true });
  const errors = [];
  page.on('pageerror', error => errors.push(error.name));
  await page.route('**/*', route => {
    if (route.request().url().startsWith('file:')) return route.continue();
    errors.push('Unexpected network access');
    return route.abort();
  });
  page.setDefaultTimeout(6000);
  await page.goto(pathToFileURL(join(dist, 'index.html')).href);
  const button = name => page.getByRole('button', { name, exact: true });
  const click = name => button(name).click();
  const heading = name => page.getByRole('heading', { name, level: 1, exact: true }).waitFor();
  const field = name => page.getByLabel(name, { exact: true });
  const original = createTrip({ title: 'Original', currency: 'EUR', startDate: '2031-04-01', endDate: '2031-04-02' });
  const day = original.days[0].dayId;
  const trip = addExpense(addVisit(original, day, { name: 'Harbor', note: 'Personal note' }), day,
    { description: 'Old payment', amountMinor: 100 });
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), click('Restore backup')]);
  await chooser.setFiles({ name: 'plan.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(toBackup(trip))) });
  await heading('Original');
  await button('Duplicate trip').tap();
  const dialog = page.getByRole('dialog');
  assert.match(await dialog.innerText(), /Harbor/);
  assert.doesNotMatch(await dialog.innerText(), /Personal note|Old payment/);
  await page.keyboard.press('Escape');
  await click('My trips');
  await button('Original').waitFor();
  assert.equal(await page.locator('#trips > li').count(), 1);
  await click('Original');
  await click('Duplicate trip');
  await field('Copy name').fill('Private copy');
  await field('New start date').fill('2032-02-29');
  assert.match(await dialog.innerText(), /2032-02-29.*2032-03-01/);
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
  if (engine === chromium) {
    await page.evaluate(() => {
      const add = IDBObjectStore.prototype.add;
      IDBObjectStore.prototype.add = function (value) {
        const result = add.call(this, value);
        IDBObjectStore.prototype.add = add;
        this.transaction.abort();
        return result;
      };
    });
    await click('Create private copy');
    await dialog.getByRole('alert').filter({ hasText: /Could not save changes to local trip storage/ }).waitFor();
    assert.equal(await field('Copy name').inputValue(), 'Private copy');
    await heading('Original');
  }
  await button('Create private copy').focus();
  await page.keyboard.press('Enter');
  await heading('Private copy');
  assert.match(await page.locator('.summary').innerText(), /2032-02-29.*2032-03-01/);
  assert.doesNotMatch(await page.locator('#workspace').innerText(), /Old payment|Personal note/);
  await click('Edit trip');
  await field('Trip name').fill('Changed copy');
  await click('Save changes');
  await heading('Changed copy');
  await page.reload();
  await click('Original');
  await heading('Original');
  assert.match(await page.locator('#workspace').innerText(), /Old payment/);
  assert.match(await page.locator('.summary').innerText(), /2031-04-01.*2031-04-02/);
  await click('Duplicate trip');
  await field('Copy name').fill('Private copy');
  await field('New start date').fill('2032-02-29');
  await click('Create private copy');
  await dialog.getByRole('alert').filter({ hasText: /already exists.*My trips/ }).waitFor();
  await click('Cancel');
  await click('My trips');
  await button('Changed copy').waitFor();
  assert.equal(await page.locator('#trips > li').count(), 2);
  assert.deepEqual(errors, []);
});
