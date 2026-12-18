import assert from 'node:assert/strict';
import test from 'node:test';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { buildClient } from '../../scripts/build.mjs';
import { workspace } from '../client-fixture.mjs';
import { configureRoute } from '../../src/domain/routes.mjs';
import { saveTask } from '../../src/domain/checklist.mjs';
import { addVisit, createTrip, toBackup } from '../../src/domain/trips.mjs';

test('optional tasks and prices change the preview but a concurrent edit blocks duplication', async t => {
  const { root, dist } = workspace(t);
  await buildClient(root);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ offline: true });
  context.setDefaultTimeout(7000);
  const page = await context.newPage(), sibling = await context.newPage();
  const url = pathToFileURL(join(dist, 'index.html')).href;
  await page.goto(url);
  const trip = createTrip({ title: 'Research', relativeDays: 3, budgetMinor: 51000, currency: 'EUR' });
  let plan = saveTask(addVisit(trip, trip.days[1].dayId, { name: 'Garden', time: '09:45', timeZone: 'UTC',
    location: 'North dock', city: 'Bay', estimateMinor: 1200 }),
    { title: 'Pack', time: '08:00', zone: 'UTC', daysBefore: 2, remind: true, status: 'done' });
  const { dayId, visits: [{ visitId }] } = plan.days[1];
  plan = configureRoute(plan, {
    days: [{ dayId, origin: 'East port', returnTo: 'West quay', startTime: '08:00' }],
    stops: [{ visitId, latitude: 0, longitude: 10 }],
    legs: [{ dayId, fromId: null, toId: visitId, mode: 'walking', minutes: 15, estimateMinor: 700 }],
  });
  const button = (name, tab = page) => tab.getByRole('button', { name, exact: true });
  const [file] = await Promise.all([page.waitForEvent('filechooser'), button('Restore backup').click()]);
  await file.setFiles({ name: 'idea.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(toBackup(plan))) });
  await button('Duplicate trip').click();
  const preview = page.getByRole('dialog');
  assert.match(await preview.innerText(), /Day 2 · Garden/);
  const initial = await preview.innerText();
  assert.match(initial, /09:45 UTC/);
  assert.match(initial, /Bay/);
  assert.doesNotMatch(initial, /510|Pack|East port|West quay|North dock|Map pin|12\.00|7\.00/);
  await preview.getByRole('checkbox', { name: /addresses/ }).check();
  const located = await preview.innerText();
  for (const part of ['East port', 'West quay', '08:00', 'North dock', 'Map pin']) assert.ok(located.includes(part), part);
  assert.doesNotMatch(located, /12\.00|7\.00/);
  await preview.getByLabel('New start date').fill('2032-02-29');
  await preview.getByRole('checkbox', { name: /preparation/ }).check();
  await preview.getByRole('checkbox', { name: /budget/ }).check();
  assert.match(await preview.innerText(), /2032-03-01 · Garden/);
  assert.match(await preview.innerText(), /Pack · 2032-02-27T08:00/);
  assert.match(await preview.innerText(), /510/);
  assert.match(await preview.innerText(), /12\.00/);
  assert.match(await preview.innerText(), /7\.00/);
  await preview.getByRole('checkbox', { name: /addresses/ }).uncheck();
  assert.doesNotMatch(await preview.innerText(), /East port|West quay|North dock|Map pin|7\.00/);
  await sibling.goto(url);
  await button('Research', sibling).click();
  await button('Edit trip', sibling).click();
  await sibling.getByLabel('Trip name', { exact: true }).fill('Edited elsewhere');
  await button('Save changes', sibling).click();
  await sibling.getByRole('heading', { level: 1, name: 'Edited elsewhere' }).waitFor();
  await button('Create private copy').click();
  await preview.getByRole('alert').filter({ hasText: /changed elsewhere/ }).waitFor();
  await button('Cancel').click();
  await button('My trips').click();
  await button('Edited elsewhere').waitFor();
  assert.equal(await page.locator('#trips > li').count(), 1);
});

test('the preview explains exclusions without revealing their contents or hiding ordinary tasks', async t => {
  const { root, dist } = workspace(t);
  await buildClient(root);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ offline: true });
  page.setDefaultTimeout(6000);
  await page.goto(pathToFileURL(join(dist, 'index.html')).href);
  const sample = 'SAMPLE' + '8'.repeat(3);
  const source = createTrip({ title: 'Reservation desk tour', relativeDays: 2 });
  let plan = addVisit(source, source.days[0].dayId,
    { name: 'Dinner (reservation required)', location: 'Booking ref ' + sample });
  plan = addVisit(plan, source.days[1].dayId, { name: 'PNR ' + sample });
  for (const title of ['Print booking confirmation', 'Record locator ' + sample, 'Confirmation #' + sample]) {
    plan = saveTask(plan, { title, time: '08:00', zone: 'UTC', daysBefore: 1 });
  }
  const button = name => page.getByRole('button', { name, exact: true });
  const [file] = await Promise.all([page.waitForEvent('filechooser'), button('Restore backup').click()]);
  await file.setFiles({ name: 'planned.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(toBackup(plan))) });
  await button('Duplicate trip').click();
  const preview = page.getByRole('dialog');
  assert.equal(await preview.getByLabel('Copy name').inputValue(), 'Copy of Reservation desk tour');
  assert.match(await preview.innerText(), /1 label excluded/);
  assert.doesNotMatch(await preview.innerText(), /tasks excluded/);
  await preview.getByRole('checkbox', { name: /preparation/ }).check();
  await preview.getByRole('checkbox', { name: /addresses/ }).check();
  const text = await preview.innerText();
  assert.match(text, /2 labels and 2 tasks excluded/);
  assert.match(text, /contact or booking details/);
  assert.match(text, /Dinner \(reservation required\)/);
  assert.match(text, /Print booking confirmation/);
  assert.match(text, /Unnamed activity/);
  assert.ok(!text.includes(sample));
  await preview.getByRole('checkbox', { name: /preparation/ }).uncheck();
  assert.match(await preview.innerText(), /2 labels excluded/);
  await button('Cancel').click();
});
