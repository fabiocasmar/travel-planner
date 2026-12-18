import assert from 'node:assert/strict';
import test from 'node:test';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, webkit } from 'playwright-core';
import { buildClient } from '../../scripts/build.mjs';
import { workspace } from '../client-fixture.mjs';
import { createTrip, addVisit, toBackup } from '../../src/domain/trips.mjs';

for (const engine of [chromium, webkit]) test(engine.name() + ' reviews booking files locally and saves only approved rows', async t => {
  const { root, dist } = workspace(t);
  await buildClient(root);
  const browser = await engine.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 820 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => { if (!request.url().startsWith('file:')) errors.push(request.method()); });
  await page.route('**/*', route => route.request().url().startsWith('file:') ? route.continue() : route.abort());
  page.setDefaultTimeout(3500);
  await page.goto(pathToFileURL(join(dist, 'index.html')).href);
  let trip = createTrip({ title: 'Summit', startDate: '2031-04-18', endDate: '2031-04-19',
    participants: ['River'], currency: 'USD' });
  for (const [offset, name] of ['Ridge', 'Harbor'].entries()) {
    trip = addVisit(trip, trip.days[offset].dayId, { name, time: '11:00', timeZone: 'UTC' });
  }
  const button = name => page.getByRole('button', { name, exact: true });
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button('Restore backup').click()]);
  await chooser.setFiles({ name: 'plan.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(toBackup(trip))) });
  const record = ['Activity: Ridge', 'Time: 11:00', 'Date: 2031-04-18', 'Time zone: UTC', 'Guests: River',
    'Currency: USD', 'Total: 47.50', 'Deposit: 10', 'Penalty: 4', 'Cancel by: 2031-04-16 17:00',
    'Other: PRIVATE-NOTES'].join('\n');
  const batch = record + '\n---\n' + record.replace('Ridge', 'Harbor').replace('04-18', '04-19');
  const dialog = page.getByRole('dialog');
  const read = async value => {
    await button('Import reservations').click();
    await page.getByLabel('Booking file').setInputFiles({ name: 'trips.txt', mimeType: 'text/plain', buffer: Buffer.from(value) });
    await button('Read file').click();
  };
  const open = () => page.getByText('Reservations', { exact: true }).click();
  await open();
  await read(batch + '\n<script>');
  await dialog.getByRole('alert').filter({ hasText: /active content/ }).waitFor();
  await button('Cancel').click();
  await read(batch);
  const first = page.getByLabel('Include entry 1');
  const second = page.getByLabel('Include entry 2');
  assert.equal(await first.isChecked(), false);
  assert.equal(await second.isChecked(), false);
  assert.doesNotMatch(await dialog.innerText(), /PRIVATE-NOTES/);
  await first.check();
  await button('Cancel').click();
  assert.equal(await button('Edit reservation').count(), 0);
  await read(batch);
  await first.check();
  await button('Review selection').click();
  assert.match(await dialog.innerText(), /47\.50/);
  const submit = button('Save selected reservations');
  assert.ok(await submit.isDisabled());
  const verified = page.getByRole('checkbox', { name: /I verified the date/ });
  await verified.check();
  assert.ok(await submit.isEnabled());
  await dialog.getByLabel('Total cost', { exact: true }).first().fill('48.50');
  assert.ok(await submit.isDisabled());
  await button('Review selection').click();
  await verified.check();
  assert.ok((await dialog.evaluate(node => node.scrollWidth <= node.clientWidth)));
  await submit.click();
  await dialog.waitFor({ state: 'hidden' });
  await page.reload();
  if (await button('Summit').isVisible()) await button('Summit').click();
  await open();
  await button('Edit reservation').waitFor();
  assert.equal(await button('Edit reservation').count(), 1);
  assert.match(await page.locator('body').innerText(), /48\.50/);
  await read(batch);
  await dialog.getByText(/Already reserved/).waitFor();
  assert.ok(await first.isDisabled());
  assert.ok(await second.isEnabled());
  assert.equal(await second.isChecked(), false);
  await button('Cancel').click();
  assert.deepEqual(errors, []);
});
