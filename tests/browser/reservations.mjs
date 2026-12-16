import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { createTrip, addExpense, addVisit } from '../../src/domain/trips.mjs';

test('mobile reservation review preserves private data locally and keeps charges and refunds distinct', async t => {
  const bundle = await build({
    entryPoints: ['src/ui/reservations.mjs'], bundle: true, write: false, format: 'iife', globalName: 'reservations',
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ offline: true, viewport: { width: 360, height: 820 }, hasTouch: true });
  page.setDefaultTimeout(2500);
  await page.route('https://planner.invalid/', route => route.fulfill({
    contentType: 'text/html', body: '<!doctype html><main class="wrap"></main>',
  }));
  await page.goto('https://planner.invalid/');
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', () => errors.push('Network request'));
  await page.addStyleTag({ path: 'src/ui/styles.css' });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  let trip = createTrip({ title: 'Week off', currency: 'EUR', startDate: '2035-05-01', endDate: '2035-05-03' });
  const dayId = trip.days[0].dayId;
  trip = addVisit(trip, dayId, { name: 'Dinner', time: '20:00', timeZone: 'Europe/Paris' });
  trip = addExpense(trip, dayId, { description: 'Advance', amountMinor: 4000, isDeposit: true });
  await page.evaluate(initial => {
    function show(next) {
      window.currentTrip = next;
      document.querySelector('main').replaceChildren(reservations.renderReservations(next, next.days[0], show));
    }
    show(initial);
  }, trip);
  const click = name => page.getByRole('button', { name, exact: true }).click();
  const fill = (name, value) => page.getByLabel(name, { exact: true }).fill(value);
  const panel = page.locator('main');
  const toggle = () => page.getByText('Reservations', { exact: true }).click();
  const consent = () => page.getByLabel('I verified this status with the provider').check();
  await toggle();
  await click('Add reservation');
  await fill('Provider confirmation', 'Private reference');
  await fill('Total cost', '100');
  await fill('Deposit', '40');
  await fill('Cancellation deadline', '2035-05-01T12:00');
  await page.getByLabel(/Advance/).check();
  await consent();
  assert.ok(await page.evaluate(() => document.querySelector('dialog').scrollWidth <= innerWidth));
  await click('Save reservation');
  await toggle();
  assert.match(await panel.innerText(), /Part paid/);
  assert.doesNotMatch(await panel.innerText(), /Private reference/);
  await click('Edit reservation');
  assert.equal(await page.getByLabel('Provider confirmation').inputValue(), 'Private reference');
  await page.getByRole('combobox', { name: 'Provider status' }).selectOption('canceled');
  await consent();
  await click('Save reservation');
  await toggle();
  await click('Record refund');
  await fill('Refund amount', '40');
  await fill('Refund date', '2035-05-02');
  await click('Save refund');
  await toggle();
  assert.match(await panel.innerText(), /Refunded/);
  const latest = await page.evaluate(() => window.currentTrip);
  assert.deepEqual(latest.expenses, trip.expenses);
  assert.equal(latest.reservations[0].refunds[0].amountMinor, 4000);
  assert.equal(latest.reservations[0].status, 'canceled');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.deepEqual(errors, []);
});
