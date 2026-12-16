import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { buildClient } from '../../scripts/build.mjs';
import { workspace } from '../client-fixture.mjs';
import { setCommitment } from '../../src/domain/forecast.mjs';
import { configureRoute } from '../../src/domain/routes.mjs';
import { addExpense, addVisit, createTrip, toBackup } from '../../src/domain/trips.mjs';

test('review pasted fields offline, opt out of reminders and distinguish intent from a verified cancellation', async t => {
  const { root, dist } = workspace(t);
  await buildClient(root);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ offline: true, viewport: { width: 360, height: 812 }, hasTouch: true });
  page.setDefaultTimeout(4000);
  const errors = [];
  page.on('request', req => { if (!req.url().startsWith('file:')) errors.push('External request'); });
  page.on('pageerror', err => errors.push(err.name));
  const date = '2037-11-02';
  let trip = createTrip({ title: 'Autumn trip', startDate: date, endDate: date, currency: 'EUR', participants: ['Kai', 'Lee'] });
  trip = addVisit(trip, trip.days[0].dayId, { name: 'Dinner', time: '19:00', timeZone: 'Europe/Paris' });
  await page.goto(pathToFileURL(join(dist, 'index.html')).href);
  await page.locator('#restore-file').setInputFiles({
    name: 'plan.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(toBackup(trip))),
  });
  const tap = name => page.getByRole('button', { name, exact: true }).tap();
  const label = name => page.getByLabel(name, { exact: true });
  const open = () => page.getByText('Reservations', { exact: true }).tap();
  const backup = async () => {
    const pending = page.waitForEvent('download');
    await tap('Download backup');
    return JSON.parse(readFileSync(await (await pending).path(), 'utf8')).trip;
  };
  const reopen = async () => {
    await page.reload();
    await tap(trip.title);
    await open();
  };
  const details = [
    'Date: 2037-11-02', 'Time: 19:00', 'Time zone: Europe/Paris', 'Attendees: Kai, Lee',
    'Total: EUR 75.50', 'Deposit: EUR 20', 'Potential penalty: EUR 15',
    'Cancellation deadline: 2037-10-30 14:00', 'Reference: LIMITED', '<img src="https://invalid.example/private">',
  ].join('\n');
  const review = page.getByRole('dialog', { name: 'Review confirmation' });
  const submit = page.getByRole('button', { name: 'Save reservation' });
  const paste = async () => {
    await tap('Paste confirmation');
    const input = label('Confirmation text');
    await input.fill(details);
    const source = await input.elementHandle();
    await tap('Read details');
    await review.waitFor();
    // The source value must already be cleared. Removal of the old dialog
    // runs on a separate close event and may finish after review appears.
    assert.equal(await source.evaluate(area => area.value === ''), true);
    await source.dispose();
    await page.locator('textarea').waitFor({ state: 'detached' });
  };
  await open();
  await paste();
  assert.ok(await submit.isDisabled());
  assert.equal(await page.locator('textarea').count(), 0);
  assert.doesNotMatch(await review.innerText(), /LIMITED|invalid.example/);
  assert.equal(await label('Confirmed date').inputValue(), date);
  assert.equal(await label('Time zone').inputValue(), 'Europe/Paris');
  assert.ok(await label('Lee').isChecked());
  assert.equal(await label('Total cost').inputValue(), '75.50');
  await tap('Cancel');
  assert.equal((await backup()).reservations, undefined);

  await paste();
  await label('Lee').uncheck();
  await label('Remind me about this deadline').check();
  const consent = label('I verified the date, time zone, attendees and charges with the provider');
  await consent.check();
  await label('Potential penalty').fill('25');
  assert.equal(await consent.isChecked(), false);
  assert.ok(await submit.isDisabled());
  assert.match(await review.innerText(), /25\.00/);
  assert.ok(await review.evaluate(node => node.scrollWidth <= node.clientWidth));
  await consent.check();
  await tap('Save reservation');
  await review.waitFor({ state: 'detached' });
  const reminder = page.getByText(/Reminder · Kai · 2037-10-30 14:00 Europe\/Paris/);
  await reminder.waitFor();
  const saved = await backup();
  assert.deepEqual(saved.expenses, []);
  assert.equal(saved.reservations[0].penaltyMinor, 2500);
  assert.deepEqual(saved.reservations[0].attendeeIds, [trip.participants[0].id]);
  assert.doesNotMatch(JSON.stringify(saved), /LIMITED|invalid.example/);

  await open();
  await tap('Turn off deadline reminder');
  await reminder.waitFor({ state: 'detached' });
  await open();
  await tap('Enable deadline reminder');
  await reminder.waitFor();
  await open();
  await tap('Turn off all reservation reminders');
  await reminder.waitFor({ state: 'detached' });
  await open();
  await tap('Plan to cancel');
  await tap('Save cancellation intention');
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  await reopen();
  assert.equal(await reminder.count(), 0);
  await page.getByText('Dinner · Confirmed', { exact: true }).waitFor();
  await page.getByText(/Cancellation planned locally/).waitFor();
  const planned = await backup();
  assert.equal(planned.reservations[0].status, 'confirmed');
  assert.equal(planned.reservations[0].cancellationPlanned, undefined);
  await tap('Edit reservation');
  await page.getByRole('combobox', { name: 'Provider status' }).selectOption('canceled');
  await tap('Save reservation');
  assert.equal(await page.getByRole('dialog').count(), 1);
  await label('I verified this status with the provider').check();
  await tap('Save reservation');
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  await reopen();
  await page.getByText('Dinner · Canceled', { exact: true }).waitFor();
  assert.equal(await page.getByText(/Cancellation planned locally/).count(), 0);
  assert.equal(await reminder.count(), 0);
  assert.deepEqual(errors, []);
});

test('an imported paid reservation counts each selected ledger entry once through approval and reload', async t => {
  const { root, dist } = workspace(t);
  await buildClient(root);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ offline: true, viewport: { width: 360, height: 812 }, hasTouch: true });
  page.setDefaultTimeout(4000);
  const errors = [];
  page.on('pageerror', err => errors.push(err.name));
  page.on('request', req => { if (!req.url().startsWith('file:')) errors.push('External request'); });
  const date = '2037-11-02';
  let trip = createTrip({ title: 'Museum day', startDate: date, endDate: date,
    currency: 'EUR', budgetMinor: 10000, participants: ['Kai'] });
  const { dayId } = trip.days[0];
  trip = addVisit(trip, dayId, { name: 'Gallery', time: '10:00', timeZone: 'UTC', estimateMinor: 10000 });
  trip = addVisit(trip, dayId, { name: 'Gardens', estimateMinor: 500 });
  const [gallery, gardens] = trip.days[0].visits.map(v => v.visitId);
  trip = configureRoute(trip, { legs: [
    { dayId, fromId: gallery, toId: gardens, mode: 'walking', minutes: 5, estimateMinor: 0 },
  ] });
  trip = addExpense(trip, dayId, { expenseId: 'advance', description: 'Advance', amountMinor: 2000 });
  trip = addExpense(trip, dayId, {
    expenseId: 'deposit', description: 'Second deposit', amountMinor: 1050, isDeposit: true,
  });
  trip = addExpense(trip, dayId, {
    expenseId: 'final-charge', description: 'Final charge', amountMinor: 3100, depositId: 'deposit',
  });
  trip = addExpense(trip, dayId, { expenseId: 'guide', description: 'Guide fee', amountMinor: 1400 });
  trip = addExpense(trip, dayId, { description: 'Garden ticket', amountMinor: 500, plannedItemId: gardens });
  trip = setCommitment(trip, { dayId, kind: 'visit', itemId: gallery, label: 'Gallery',
    remainingMinor: 5550, released: false, paymentIds: ['advance'] });

  await page.goto(pathToFileURL(join(dist, 'index.html')).href);
  await page.locator('#restore-file').setInputFiles({
    name: 'trip.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(toBackup(trip))),
  });
  const tap = name => page.getByRole('button', { name, exact: true }).tap();
  const open = () => page.getByText('Reservations', { exact: true }).tap();
  const review = page.getByRole('dialog', { name: 'Review confirmation' });
  const submit = review.getByRole('button', { name: 'Save reservation' });
  const consent = review.getByLabel(/I verified/);
  const activity = review.getByRole('combobox', { name: 'Activity' });
  const payment = review.getByLabel(/Second deposit.*Final charge/);
  const guide = review.getByLabel(/Guide fee/);
  await open();
  await tap('Paste confirmation');
  await page.getByLabel('Confirmation text').fill([
    'Date: 2037-11-02', 'Time: 10:00', 'Time zone: UTC', 'Attendees: Kai', 'Currency: EUR',
    'Total: 75.50', 'Deposit: 30.50', 'Penalty: 0', 'Payment ID: final-charge', 'paymentIds: final-charge',
  ].join('\n'));
  await tap('Read details');
  await review.waitFor();
  assert.match(await review.innerText(), /Already linked · Advance/);
  assert.doesNotMatch(await review.innerText(), /Garden ticket|final-charge/);
  assert.equal(await payment.isChecked(), false);
  assert.equal(await guide.isChecked(), false);
  assert.match(await review.innerText(), /Paid EUR\s*20\.00 · Due EUR\s*55\.50/);
  await consent.check();
  await payment.check();
  assert.equal(await consent.isChecked(), false);
  assert.ok(await submit.isDisabled());
  assert.match(await review.innerText(), /Paid EUR\s*61\.50 · Due EUR\s*14\.00/);
  await guide.check();
  assert.match(await review.innerText(), /Paid EUR\s*75\.50 · Due EUR\s*0\.00/);
  await consent.check();
  await activity.selectOption(gardens);
  assert.equal(await payment.isChecked(), false);
  assert.equal(await guide.isChecked(), false);
  assert.ok(await submit.isDisabled());
  assert.match(await review.innerText(), /Already linked · Garden ticket/);
  assert.doesNotMatch(await review.innerText(), /Advance/);
  await activity.selectOption(gallery);
  assert.equal(await payment.isChecked(), false);
  await payment.check();
  await guide.check();
  await review.getByLabel('Total cost').fill('74.50');
  assert.match(await review.innerText(), /Linked payments exceed the total/);
  await review.getByLabel('Total cost').fill('75.50');
  assert.doesNotMatch(await review.innerText(), /Linked payments exceed the total/);
  assert.ok(await review.evaluate(node => node.scrollWidth <= node.clientWidth));
  await consent.check();
  await submit.tap();
  await review.waitFor({ state: 'detached' });

  await page.reload();
  await tap(trip.title);
  await open();
  await page.getByText('Gallery · Confirmed', { exact: true }).waitFor();
  await page.getByText(/Paid EUR\s*75\.50 · Refunds EUR\s*0\.00 · Due EUR\s*0\.00/).waitFor();
  const line = label => page.locator('li').filter({
    has: page.getByText(label, { exact: true }),
  }).locator('strong').innerText();
  assert.match(await line('Unpaid commitments'), /EUR\s*0\.00/);
  assert.match(await line('Remaining estimates'), /EUR\s*0\.00/);
  assert.match(await line('Forecast'), /EUR\s*80\.50/);
  assert.match(await line('Projected balance after buffer'), /EUR\s*19\.50/);
  await tap('Edit reservation');
  const edit = page.getByRole('dialog', { name: 'Edit reservation' });
  assert.ok(await edit.getByLabel(/Second deposit.*Final charge/).isChecked());
  assert.ok(await edit.getByLabel(/Guide fee/).isChecked());
  assert.match(await edit.innerText(), /Already linked · Advance/);
  await edit.getByLabel('I verified this status with the provider').check();
  await tap('Save reservation');
  await edit.waitFor({ state: 'detached' });
  const pending = page.waitForEvent('download');
  await tap('Download backup');
  const saved = JSON.parse(readFileSync(await (await pending).path(), 'utf8')).trip;
  assert.equal(saved.reservations[0].visitId, gallery);
  assert.deepEqual(saved.reservations[0].paymentIds, ['deposit', 'final-charge', 'guide']);
  assert.deepEqual(saved.forecastSettings, trip.forecastSettings);
  assert.deepEqual(saved.expenses, trip.expenses);
  assert.deepEqual(errors, []);
});
