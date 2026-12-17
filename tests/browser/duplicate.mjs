import assert from 'node:assert/strict';
import test from 'node:test';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { buildClient } from '../../scripts/build.mjs';
import { workspace } from '../client-fixture.mjs';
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
  const plan = saveTask(addVisit(trip, trip.days[1].dayId, { name: 'Garden' }),
    { title: 'Pack', time: '08:00', zone: 'UTC', daysBefore: 2, remind: true, status: 'done' });
  const button = (name, tab = page) => tab.getByRole('button', { name, exact: true });
  const [file] = await Promise.all([page.waitForEvent('filechooser'), button('Restore backup').click()]);
  await file.setFiles({ name: 'idea.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(toBackup(plan))) });
  await button('Duplicate trip').click();
  const preview = page.getByRole('dialog');
  assert.match(await preview.innerText(), /Day 2 · Garden/);
  assert.doesNotMatch(await preview.innerText(), /510|Pack/);
  await preview.getByLabel('New start date').fill('2032-02-29');
  await preview.getByRole('checkbox', { name: /preparation/ }).check();
  await preview.getByRole('checkbox', { name: /budget/ }).check();
  assert.match(await preview.innerText(), /2032-03-01 · Garden/);
  assert.match(await preview.innerText(), /Pack · 2032-02-27T08:00/);
  assert.match(await preview.innerText(), /510/);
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

test('Spanish private copy previews a safe title, dates, prices and tasks at 320px without translating user text', async t => {
  const { planner } = await import('../../src/i18n/planner.mjs');
  const { root, dist } = workspace(t);
  await buildClient(root);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ offline: true, hasTouch: true, viewport: { width: 320, height: 740 } });
  page.setDefaultTimeout(5000);
  await page.goto(pathToFileURL(join(dist, 'index.html')).href);
  const trip = createTrip({ title: 'Next stop', relativeDays: 2, budgetMinor: 5025, currency: 'EUR' });
  const privateStop = addVisit(trip, trip.days[0].dayId, { name: 'PNR ' + 'SAMPLE' + 7 });
  const plan = saveTask(addVisit(privateStop, trip.days[1].dayId, { name: 'Café' }),
    { title: 'Budget left', time: '08:00', zone: 'UTC', daysBefore: 2, status: 'done' });
  await page.locator('#restore-file').setInputFiles({
    name: 'idea.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(toBackup(plan))),
  });
  await page.locator('.picker select').selectOption('1');
  await page.locator('#language').selectOption('es');
  const click = key => page.getByRole('button', { name: planner[key], exact: true }).tap();
  await click('Duplicate trip');
  const dialog = page.getByRole('dialog');
  const copyName = planner['Copy of '] + trip.title;
  assert.equal(await dialog.locator('[name=title]').inputValue(), copyName);
  await dialog.locator('[name=startDate]').fill('2032-02-29');
  await dialog.locator('[name=tasks]').check();
  await dialog.locator('[name=estimates]').check();
  const text = await dialog.innerText();
  assert.match(text, /01\/03\/2032 · Café/);
  assert.match(text, /Budget left · 27\/02\/2032 08:00/);
  assert.match(text, /50,25/);
  assert.match(text, /Unnamed activity/);
  assert.doesNotMatch(text, /SAMPLE/);
  assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth));
  await click('Create private copy');
  await page.getByRole('heading', { name: copyName, level: 1 }).waitFor();
  await page.getByText('Unnamed activity', { exact: true }).first().waitFor();
  await page.locator('#language').selectOption('en');
  assert.equal(await page.locator('h1').innerText(), copyName);
  await page.getByRole('button', { name: 'My trips' }).click();
  await page.getByRole('button', { name: trip.title, exact: true }).waitFor();
  assert.equal(await page.locator('#trips li').count(), 2);
});
