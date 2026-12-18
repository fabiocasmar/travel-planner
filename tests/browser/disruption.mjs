import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { chromium, webkit } from 'playwright-core';
import { buildClient } from '../../scripts/build.mjs';
import { configureRoute } from '../../src/domain/routes.mjs';
import { addExpense, addVisit, toBackup } from '../../src/domain/trips.mjs';
import { editVisit, postponeVisit } from '../../src/domain/visits.mjs';
import { gallery, now } from '../delay-fixture.mjs';
import { workspace } from '../client-fixture.mjs';

async function openDay(t, engine, substitute = false) {
  const { root, dist } = workspace(t);
  await buildClient(root);
  const { trip, book, dayId, lookout, dinner, leg } = gallery();
  let plan = configureRoute(editVisit(trip, book, { time: '18:15' }), {
    stops: [{ visitId: book, latitude: 1, longitude: 2 }],
  });
  plan = addExpense(plan, dayId, { description: 'Water', amountMinor: 215 });
  if (substitute) {
    plan = addVisit(plan, dayId, { name: 'Workshop', durationMinutes: 10, timeZone: 'UTC', mode: 'walking', estimateMinor: 500 });
    const id = plan.days[0].visits.at(-1).visitId;
    plan = configureRoute(postponeVisit(plan, id), { stops: [{ visitId: id, alwaysOpen: true }],
      legs: [leg(lookout, id, 5), leg(id, dinner, 5)] });
  }
  const browser = await engine.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ offline: engine === chromium, hasTouch: true, viewport: { width: 320, height: 730 } });
  await page.route('**/*', route => route.request().url().startsWith('file:') ? route.continue() : route.abort());
  const errors = [];
  page.on('request', request => { if (!request.url().startsWith('file:')) errors.push('network'); });
  page.on('pageerror', error => errors.push(error.name));
  page.setDefaultTimeout(4900);
  await page.clock.install({ time: new Date(now) });
  await page.goto(pathToFileURL(join(dist, 'index.html')).href);
  await page.locator('#restore-file').setInputFiles({
    name: 'trip.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(toBackup(plan))),
  });
  const tap = name => page.getByRole('button', { name, exact: true }).tap();
  const saved = async () => {
    const download = page.waitForEvent('download');
    await tap('Download backup');
    return JSON.parse(readFileSync(await (await download).path(), 'utf8')).trip;
  };
  const dialog = page.getByRole('dialog', { name: 'Replan this day' });
  const review = page.getByRole('dialog', { name: 'Review changes' });
  await page.locator('select[name=day]').waitFor();
  return { page, book, dialog, review, tap, saved, errors };
}

for (const engine of [chromium, webkit]) test(engine.name() + ' offline day replanning compares all causes, declines safely and approves and undoes one route', async t => {
  const { page, book, dialog, review, tap, saved, errors } = await openDay(t, engine);
  const initial = await saved();
  await tap('Replan this day');
  const cause = dialog.getByRole('combobox', { name: 'Disruption', exact: true });
  const minutes = dialog.getByLabel('Extra time (min)');
  assert.equal(await dialog.getByLabel('I see rain at this stop').isVisible(), false);
  assert.equal(await dialog.getByLabel('Affected stop').isVisible(), false);
  await minutes.fill('140');
  await tap('Compare options');
  await dialog.getByText(/No verified alternative/).waitFor();
  assert.equal(await dialog.getByRole('button', { name: /^Review option/ }).count(), 0);
  await minutes.fill('50');
  await tap('Compare options');
  await dialog.getByText(/Start at 18:10/).first().waitFor();
  assert.match(await dialog.innerText(), /Booking · Dinner/);
  assert.doesNotMatch(await dialog.innerText(), /Private table/);
  await cause.selectOption('fatigue');
  assert.equal(await dialog.getByRole('button', { name: /^Review option/ }).count(), 0);
  await tap('Compare options');
  await dialog.getByText(/Less walking/).first().waitFor();
  await cause.selectOption('cancel');
  const affected = dialog.getByLabel('Affected stop');
  assert.doesNotMatch(await affected.innerText(), /Gallery|Dinner/);
  await affected.selectOption(book);
  await tap('Compare options');
  assert.match(await dialog.innerText(), /No reservation is canceled/);
  await tap('Review option 1');
  assert.match(await review.innerText(), /Pending · Bookshop/);
  assert.match(await review.innerText(), /Booking · Dinner/);
  await tap('Decline');
  await review.waitFor({ state: 'detached' });
  await tap('Close');
  assert.deepEqual(await saved(), initial);
  await tap('Replan this day');
  await cause.selectOption('rain');
  await affected.selectOption(book);
  await tap('Compare options');
  await dialog.getByText(/Use a fresh rain forecast/).waitFor();
  await dialog.getByLabel('I see rain at this stop').check();
  await tap('Compare options');
  await dialog.getByText('Observed rain', { exact: true }).waitFor();
  assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth));
  await tap('Review option 1');
  assert.ok(await review.evaluate(node => node.scrollWidth <= node.clientWidth));
  await tap('Approve changes');
  await dialog.waitFor({ state: 'detached' });
  const approved = await saved();
  assert.ok(approved.pendingVisits.some(row => row.visitId === book));
  assert.deepEqual(approved.expenses, initial.expenses);
  assert.deepEqual(approved.reservations, initial.reservations);
  await tap('Undo approved change');
  await tap('Undo approval');
  await page.getByRole('button', { name: 'Undo approval' }).waitFor({ state: 'detached' });
  const restored = await saved();
  assert.deepEqual(restored.days, initial.days);
  assert.deepEqual(restored.expenses, initial.expenses);
  assert.deepEqual(restored.visitFacts, initial.visitFacts);
  await page.locator('#language').selectOption('es');
  await tap('Replanificar el día');
  await page.getByLabel('Imprevisto').selectOption('fatigue');
  await tap('Comparar opciones');
  await page.getByRole('button', { name: 'Revisar opción 1' }).waitFor();
  assert.deepEqual(errors, []);
});

test('an expired manual weather reading blocks approval even when the original route remains valid', async t => {
  const { page, book, dialog, review, tap, saved, errors } = await openDay(t, chromium);
  const initial = await saved();
  await page.getByText('Weather & clothing', { exact: true }).click();
  await tap('Add weather');
  for (const [name, value] of [['age', '5.98'], ['temperature', '11'], ['wind', '20'], ['rain', '80']]) {
    await page.locator('dialog input[name=' + name + ']').fill(value);
  }
  await tap('Save weather');
  await page.getByText('Fresh manual entry', { exact: true }).waitFor();
  await tap('Replan this day');
  await dialog.getByRole('combobox', { name: 'Disruption', exact: true }).selectOption('rain');
  await dialog.getByLabel('Affected stop').selectOption(book);
  await dialog.getByLabel('Extra time (min)').fill('30');
  await tap('Compare options');
  await dialog.getByText(/Manual weather · 80%/).waitFor();
  await tap('Review option 1');
  await review.waitFor();
  await page.clock.fastForward(2 * 60000);
  await tap('Approve changes');
  await review.getByText(/fresh rain forecast/).waitFor();
  await tap('Decline');
  await tap('Close');
  assert.deepEqual(await saved(), initial);
  assert.deepEqual(errors, []);
});

test('a replacement from Pending shows the day cost and remains reversible without moving finished stops', async t => {
  const { page, book, dialog, review, tap, saved, errors } = await openDay(t, chromium, true);
  const before = await saved();
  await tap('Replan this day');
  await dialog.getByRole('combobox', { name: 'Disruption', exact: true }).selectOption('cancel');
  await dialog.getByLabel('Affected stop').selectOption(book);
  await dialog.getByLabel('Replacement from Pending').selectOption({ label: 'Workshop' });
  await tap('Compare options');
  assert.match(await dialog.innerText(), /From Pending · Workshop/);
  assert.match(await dialog.innerText(), /Day forecast.*→/);
  await tap('Review option 1');
  await review.getByText('From Pending · Workshop', { exact: true }).waitFor();
  await tap('Approve changes');
  await dialog.waitFor({ state: 'detached' });
  const after = await saved();
  assert.deepEqual(after.days[0].visits.map(row => row.name), ['Gallery', 'Lookout', 'Workshop', 'Dinner']);
  assert.deepEqual(after.days[1], before.days[1]);
  assert.deepEqual(after.expenses, before.expenses);
  assert.deepEqual(after.visitFacts, before.visitFacts);
  await tap('Undo approved change');
  await tap('Undo approval');
  await page.getByRole('button', { name: 'Undo approval' }).waitFor({ state: 'detached' });
  const rollback = await saved();
  assert.deepEqual(rollback.days, before.days);
  assert.deepEqual(rollback.pendingVisits, before.pendingVisits);
  assert.deepEqual(errors, []);
});
