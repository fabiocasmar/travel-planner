import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium, webkit } from 'playwright-core';
import { addVisit, createTrip } from '../../src/domain/trips.mjs';
import { domain } from '../../src/i18n/domain.mjs';
import { setup } from './helpers/owner-page.mjs';

async function holdVisit(t, engine) {
  const fixture = await setup(t, { engine, hasTouch: true });
  const { page, db, trip } = fixture;
  let plan = trip;
  for (const name of ['Tower', 'Garden']) {
    plan = addVisit(plan, trip.days[0].dayId, { name, time: '09:00', timeZone: 'UTC' });
  }
  const saved = await db.saveTrip(plan, trip.revision);
  const neighbor = createTrip({ title: 'River', startDate: trip.startDate, endDate: trip.endDate });
  await db.saveTrip(addVisit(neighbor, neighbor.days[0].dayId, { name: 'Bridge', timeZone: 'UTC' }));
  await page.clock.setFixedTime(new Date(trip.startDate + 'T08:30Z'));
  await page.goto(fixture.url);
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  const submissions = [];
  await page.route('**/planner/api', async route => {
    const input = route.request().postDataJSON();
    if (input.action !== 'save') return route.fallback();
    submissions.push(input.expectedRevision);
    started.resolve();
    await release.promise;
    return route.fallback();
  });
  const card = page.locator('#mobile-today');
  const mark = card.locator('#today-done');
  await card.getByRole('heading', { name: 'Tower' }).waitFor();
  await mark.tap();
  await started.promise;
  assert.ok(await mark.isDisabled());
  return { ...fixture, card, mark, release, saved, submissions,
    day: page.locator('select[name=day]'), language: page.locator('#language') };
}

test('Today keeps the selected day when the owner changes it during a delayed save', async t => {
  const { card, mark, release, day, submissions, saved, errors } = await holdVisit(t, chromium);
  await day.selectOption('1');
  const locked = await mark.isDisabled();
  release.resolve();
  await card.getByRole('heading', { name: 'Garden' }).waitFor();
  assert.equal(await day.inputValue(), '1');
  assert.ok(locked);
  assert.ok(await mark.isEnabled());
  assert.deepEqual(submissions, [saved.revision]);
  assert.deepEqual(errors, []);
});

for (const lostAck of [true, false]) test('Today retains a translated failure across redraws after ' +
  (lostAck ? 'a lost save reply' : 'an interrupted request'), async t => {
  const { card, mark, release, day, language, submissions, saved, db, control, errors } =
    await holdVisit(t, lostAck ? webkit : chromium);
  control.lostAck = lostAck;
  control.offline = !lostAck;
  await language.selectOption('es');
  const locked = await mark.isDisabled();
  await day.selectOption('1');
  release.resolve();
  const message = 'Visit not confirmed. Reopen the trip to check before trying again.';
  const alert = card.getByRole('alert');
  await alert.waitFor();
  assert.equal(await alert.innerText(), domain[message]);
  assert.ok(locked);
  assert.ok(await mark.isDisabled());
  assert.equal(await day.inputValue(), '1');
  await day.selectOption('0');
  await language.selectOption('en');
  assert.equal(await alert.innerText(), message);
  assert.ok(await mark.isDisabled());
  await mark.evaluate(button => button.click());
  assert.deepEqual(submissions, [saved.revision]);
  assert.equal((await db.loadTrip(saved.tripId)).visitFacts?.length ?? 0, lostAck ? 1 : 0);
  control.offline = control.lostAck = false;
  await card.getByRole('button', { name: 'Reload trip' }).tap();
  await alert.waitFor({ state: 'hidden' });
  await card.getByRole('heading', { name: lostAck ? 'Garden' : 'Tower' }).waitFor();
  assert.ok(await mark.isEnabled());
  assert.deepEqual(submissions, [saved.revision]);
  assert.deepEqual(errors, []);
});

test('Today scopes a pending save to the original trip when leaving and reopening it', async t => {
  const { card, mark, release, click, errors, saved, submissions } = await holdVisit(t, chromium);
  await click('My trips');
  await click('River');
  await card.getByRole('heading', { name: 'Bridge' }).waitFor();
  assert.ok(await mark.isEnabled());
  await click('My trips');
  await click(saved.title);
  await card.getByRole('heading', { name: 'Tower' }).waitFor();
  const locked = await mark.isDisabled();
  release.resolve();
  await card.getByRole('heading', { name: 'Garden' }).waitFor();
  assert.ok(locked);
  assert.ok(await mark.isEnabled());
  assert.deepEqual(submissions, [saved.revision]);
  assert.deepEqual(errors, []);
});

test('Today keeps a late failure out of a different trip and reads the saved stop on return', async t => {
  const { page, card, mark, release, click, control, errors, saved, submissions } = await holdVisit(t, chromium);
  control.lostAck = true;
  await click('My trips');
  await click('River');
  await card.getByRole('heading', { name: 'Bridge' }).waitFor();
  release.resolve();
  await page.locator('#earlier-save').waitFor();
  assert.equal(await card.getByRole('alert').count(), 0);
  assert.equal(await card.locator('#today-stop').innerText(), 'Bridge');
  assert.ok(await mark.isEnabled());
  await click('My trips');
  await click(saved.title);
  await card.getByRole('heading', { name: 'Garden' }).waitFor();
  assert.equal(await card.getByRole('alert').count(), 0);
  assert.ok(await mark.isEnabled());
  assert.deepEqual(submissions, [saved.revision]);
  assert.deepEqual(errors, []);
});
