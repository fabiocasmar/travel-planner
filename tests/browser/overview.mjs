import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { buildClient } from '../../scripts/build.mjs';
import { addVisit, createTrip, toBackup } from '../../src/domain/trips.mjs';
import { saveTask } from '../../src/domain/checklist.mjs';
import { saveReservation } from '../../src/domain/reservations.mjs';
import { workspace } from '../client-fixture.mjs';

async function open(t, trip) {
  const { root, dist } = workspace(t);
  await buildClient(root);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 740 }, hasTouch: true,
    timezoneId: 'Pacific/Honolulu', offline: true });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => { if (!request.url().startsWith('file:')) errors.push('External request'); });
  page.setDefaultTimeout(4000);
  await page.clock.install({ time: new Date('2030-02-28T23:59:00Z') });
  await page.goto(pathToFileURL(join(dist, 'index.html')).href);
  await page.locator('#restore-file').setInputFiles({
    name: 'trip.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(toBackup(trip))),
  });
  await page.getByRole('heading', { name: trip.title, level: 1 }).waitFor();
  const panel = page.getByRole('region', { name: 'Trip overview' });
  const click = name => page.getByRole('button', { name, exact: true }).tap();
  const fill = (name, value) => page.getByLabel(name, { exact: true }).fill(value);
  const fits = async () => assert.ok(await page.evaluate(() =>
    [document.documentElement, ...document.querySelectorAll('dialog[open]')].every(n => n.scrollWidth <= n.clientWidth + 1)));
  t.after(() => assert.deepEqual(errors, []));
  return { page, panel, click, fill, fits };
}

test('the overview opens the right editors across days and refreshes money and deadlines after saving and reopening', async t => {
  let trip = createTrip({ title: 'Spring', startDate: '2030-03-01', endDate: '2030-03-02', currency: 'EUR', budgetMinor: 10000 });
  const day = trip.days[1];
  trip = addVisit(trip, day.dayId, { name: 'Café ' + 'A'.repeat(165), time: '11:00', timeZone: 'Europe/Paris' });
  trip = saveReservation(trip, {
    visitId: trip.days[1].visits[0].visitId, dayId: day.dayId, date: day.date, time: '11:00', timeZone: 'Europe/Paris',
    attendeeIds: [trip.participants[0].id], status: 'confirmed', deadline: '2030-03-01T15:00',
    amountMinor: 2000, depositMinor: 0, penaltyMinor: 0, feeMinor: 0, providerReference: '', paymentIds: [],
  });
  trip = saveTask(trip, { title: 'Private task', daysBefore: 1, time: '13:00', zone: 'UTC' });
  const { page, panel, click, fill, fits } = await open(t, trip);
  assert.equal(await panel.count(), 1);
  assert.ok((await panel.boundingBox()).height < 480, 'long names must not dominate the phone view');
  assert.match(await panel.innerText(), /Day 2 · Café/);
  assert.match(await panel.innerText(), /1 overdue/);
  assert.match(await panel.innerText(), /2030-03-01 15:00 Europe\/Paris/);
  assert.doesNotMatch(await panel.innerText(), /Private task/);
  await fits();
  await panel.getByRole('button', { name: 'Review task' }).focus();
  await page.keyboard.press('Enter');
  assert.equal(await page.getByLabel('Task', { exact: true }).inputValue(), 'Private task');
  await page.getByLabel('Task status').selectOption('done');
  await click('Save task');
  await panel.getByText('No overdue tasks').waitFor();
  await click('Review booking');
  assert.equal(await page.getByLabel('Confirmed date').inputValue(), '2030-03-02');
  await fill('Cancellation deadline', '2030-03-01T16:30');
  await page.getByLabel('I verified this status with the provider').check();
  await click('Save reservation');
  await panel.locator('#overview-deadline-note').filter({ hasText: '2030-03-01 16:30 Europe/Paris' }).waitFor();
  await click('Open stop');
  await fill('Activity name', 'Market');
  await click('Save activity');
  await panel.getByText(/Day 2 · Market/).first().waitFor();
  assert.equal(await page.getByLabel('Trip day').inputValue(), '1');
  await click('Edit budget');
  assert.equal(await page.locator('[name=budget]').evaluate(input => input === document.activeElement), true);
  await fill('Budget', '120');
  await click('Save changes');
  await panel.getByText(/EUR\s*120\.00/).waitFor();
  assert.equal(await page.getByLabel('Trip day').inputValue(), '1');
  await click('Add expense');
  await fill('Description', 'Fare');
  await fill('Amount', '12.34');
  await click('Save expense');
  await panel.getByText(/EUR\s*107\.66/).waitFor();
  await page.reload();
  await click('Spring');
  await panel.getByText(/EUR\s*107\.66/).waitFor();
  assert.match(await panel.innerText(), /Paid · EUR\s*12\.34/);
  assert.match(await panel.innerText(), /Projected left · EUR\s*87\.66/);
  assert.match(await panel.innerText(), /2030-03-01 16:30/);
  await fits();
});

test('clock boundaries refresh an open overview while missing prices keep the projection unknown', async t => {
  let trip = createTrip({ title: 'Midnight', startDate: '2030-03-01', endDate: '2030-03-01',
    currency: 'EUR', budgetMinor: 1000 });
  trip = addVisit(trip, trip.days[0].dayId, { name: 'Early', time: '00:00', timeZone: 'UTC' });
  trip = saveTask(trip, { title: 'Prepare', daysBefore: 0, time: '00:00', zone: 'UTC' });
  const { page, panel } = await open(t, trip);
  await panel.getByText(/Day 1 · Early/).waitFor();
  assert.match(await panel.innerText(), /Missing prices/);
  assert.doesNotMatch(await panel.innerText(), /Projected left · EUR/);
  await panel.getByRole('button', { name: 'Open stop' }).focus();
  await page.clock.fastForward(125000);
  await panel.getByText('No upcoming stops').waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.id), 'overview-stop');
  assert.match(await panel.innerText(), /1 overdue/);
  assert.equal(await page.locator('dialog[open]').count(), 0);
});

test('the full task and booking shortcuts open their lists without changing the plan', async t => {
  let trip = createTrip({ title: 'Two stops', startDate: '2030-03-01', endDate: '2030-03-01', currency: 'JPY' });
  const { dayId, date } = trip.days[0];
  for (const time of ['09:00', '15:00']) {
    trip = addVisit(trip, dayId, { name: 'Gallery', time, timeZone: 'UTC' });
    trip = saveReservation(trip, {
      visitId: trip.days[0].visits.at(-1).visitId, dayId, date, time, timeZone: 'UTC',
      attendeeIds: [trip.participants[0].id], status: 'confirmed', deadline: '2030-02-28T' + time,
      amountMinor: 200, depositMinor: 0, penaltyMinor: 0, feeMinor: 0, providerReference: '', paymentIds: [],
    });
  }
  const { page, panel, fits } = await open(t, trip);
  assert.match(await panel.innerText(), /2 overdue/);
  assert.match(await panel.innerText(), /Deadline passed/);
  for (const [name, summary] of [['All tasks · 2', 'Prepare for departure'], ['All bookings · 2', 'Reservations']]) {
    await panel.getByRole('button', { name }).tap();
    assert.equal(await page.evaluate(() => document.activeElement.innerText), summary);
    assert.ok(await page.evaluate(() => document.activeElement.closest('details').open));
    await fits();
  }
});

test('a completed trip keeps actual overspending and hides future stop suggestions', async t => {
  const { setPlanning } = await import('../../src/domain/ideas.mjs');
  const { addExpense } = await import('../../src/domain/trips.mjs');
  let trip = createTrip({ title: 'Archive', startDate: '2030-03-01', endDate: '2030-03-01',
    currency: 'JPY', budgetMinor: 100 });
  const { dayId } = trip.days[0];
  trip = addVisit(trip, dayId, { name: 'Skipped', time: '13:30', timeZone: 'UTC' });
  trip = saveReservation(trip, {
    visitId: trip.days[0].visits[0].visitId, dayId, date: trip.days[0].date, time: '13:30', timeZone: 'UTC',
    attendeeIds: [trip.participants[0].id], status: 'confirmed', deadline: '2030-02-28T11:00',
    amountMinor: 175, depositMinor: 0, penaltyMinor: 0, feeMinor: 0, providerReference: '', paymentIds: [],
  });
  trip = addExpense(trip, dayId, { amountMinor: 175, description: 'Admission' });
  const { panel } = await open(t, setPlanning(trip, { stage: 'Completed' }));
  assert.match(await panel.innerText(), /Trip complete/);
  assert.match(await panel.innerText(), /-JPY\s*75/);
  assert.match(await panel.innerText(), /Paid · JPY\s*175/);
  assert.doesNotMatch(await panel.innerText(), /Projected left|Skipped|overdue|Deadline passed|Review task|Review booking/);
  assert.equal(await panel.getByRole('button', { name: 'Open stop' }).count(), 0);
});

test('desktop departures stay outside the mobile overview media query', async t => {
  const trip = createTrip({ title: 'Spring', startDate: '2030-03-01', endDate: '2030-03-02' });
  const { page } = await open(t, trip);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByRole('button', { name: 'My trips', exact: true }).click();
  const panel = page.getByRole('region', { name: 'Upcoming departures' });
  await panel.waitFor();
  assert.equal(await panel.evaluate(node => getComputedStyle(node).display), 'grid');
});

test('Spanish calendar, departures and overview retain the day, user text and exact money across switches', async t => {
  const { planner } = await import('../../src/i18n/planner.mjs');
  let trip = createTrip({ title: 'Trip overview', startDate: '2030-03-01', endDate: '2030-03-02',
    currency: 'EUR', budgetMinor: 10766 });
  trip = addVisit(trip, trip.days[1].dayId, { name: 'Café · Next stop', time: '13:15', timeZone: 'Europe/Paris' });
  trip = saveTask(trip, { title: 'Calendar', daysBefore: 1, time: '13:00', zone: 'UTC' });
  const { page, click, fits } = await open(t, trip);
  const menu = page.locator('#language');
  await page.locator('.picker select').selectOption('1');
  await menu.selectOption('es');
  assert.equal(await page.locator('#overview-heading').innerText(), planner['Trip overview']);
  assert.equal(await page.locator('h1').innerText(), trip.title);
  assert.match(await page.locator('#overview-stop').innerText(), /Café · Next stop/);
  assert.match(await page.locator('#overview-stop-note').innerText(), /02\/03\/2030/);
  assert.match(await page.locator('#overview-budget').innerText(), /107,66/);
  assert.equal(await page.locator('#overview-tasks').innerText(), planner['{0} overdue'].replace('{0}', '1'));
  await click(planner['Export calendar']);
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('group', { name: '02/03/2030' }).waitFor();
  await click(planner['Download .ics']);
  assert.equal(await dialog.getByRole('alert').innerText(), planner['Choose at least one activity.']);
  await click(planner['Select all']);
  const pending = page.waitForEvent('download');
  await click(planner['Download .ics']);
  const { readFileSync } = await import('node:fs');
  const calendar = readFileSync(await (await pending).path(), 'utf8');
  assert.match(calendar, /SUMMARY:Café · Next stop/);
  assert.match(calendar, /DTSTART:20300302T121500Z/);
  await menu.selectOption('en');
  assert.equal(await page.locator('.picker select').inputValue(), '1');
  await click('My trips');
  await page.locator('#departures button').waitFor();
  await menu.selectOption('es');
  assert.equal(await page.locator('#trip-filter option[value=past]').innerText(), planner.Past);
  assert.equal(await page.locator('#departures').getAttribute('aria-label'), planner['Upcoming departures']);
  assert.ok((await page.locator('#departures').innerText()).includes(planner.Tomorrow));
  assert.equal(await page.locator('#departures button').innerText(), planner['1 open task']);
  await fits();
  await page.locator('#departures button').tap();
  await page.locator('[data-preparation][open]').waitFor();
  assert.equal(await page.locator(':focus').innerText(), planner['Edit task']);
});

test('the cancellation card does not count the displayed unknown deadline twice', async t => {
  let trip = createTrip({ title: 'Different deadlines', startDate: '2030-03-01', endDate: '2030-03-01', currency: 'JPY' });
  const { dayId, date } = trip.days[0];
  for (const [name, time, deadline] of [['Gallery', '09:00', ''], ['Park', '15:00', '2030-02-28T15:00']]) {
    trip = addVisit(trip, dayId, { name, time, timeZone: 'UTC' });
    trip = saveReservation(trip, {
      visitId: trip.days[0].visits.at(-1).visitId, dayId, date, time, timeZone: 'UTC', deadline,
      attendeeIds: [trip.participants[0].id], status: 'confirmed',
      amountMinor: 100, depositMinor: 0, penaltyMinor: 0, feeMinor: 0, providerReference: '', paymentIds: [],
    });
  }
  const { panel, fits } = await open(t, trip);
  assert.match(await panel.innerText(), /Check deadline · Gallery/);
  assert.equal(await panel.locator('#overview-deadline-note').innerText(), 'Deadline unknown');
  assert.ok(await panel.getByRole('button', { name: 'All bookings · 2' }).isVisible());
  await fits();
});

test('Check deadlines opens the task with an invalid local time', async t => {
  let trip = createTrip({ title: 'March', startDate: '2030-03-10', endDate: '2030-03-10' });
  trip = saveTask(trip, { title: 'Known', daysBefore: 5, time: '09:00', zone: 'UTC' });
  trip = saveTask(trip, { title: 'Skipped hour', daysBefore: 0, time: '02:30', zone: 'America/New_York' });
  const { page, panel } = await open(t, trip);
  assert.match(await panel.innerText(), /Check deadlines/);
  await panel.getByRole('button', { name: 'Review task' }).click();
  assert.equal(await page.getByLabel('Task', { exact: true }).inputValue(), 'Skipped hour');
});

test('three undated tasks show the selected unknown deadline and two further unknowns', async t => {
  let trip = createTrip({ title: 'Undated', relativeDays: 2 });
  for (const title of ['One', 'Two', 'Three']) trip = saveTask(trip, { title, daysBefore: 1, time: '08:00', zone: 'UTC' });
  const { panel } = await open(t, trip);
  const note = await panel.locator('#overview-tasks-note').innerText();
  assert.match(note, /Deadline unknown\s+Unknown · 2/);
});

test('the all-clear note follows the language when every preparation task is done or waived', async t => {
  const { planner } = await import('../../src/i18n/planner.mjs');
  let trip = createTrip({ title: 'All clear', startDate: '2030-03-01', endDate: '2030-03-01' });
  for (const status of ['done', 'waived']) {
    trip = saveTask(trip, { title: status, status, daysBefore: 1, time: '12:00', zone: 'UTC' });
  }
  const { page, fits } = await open(t, trip);
  const note = page.locator('#overview-tasks-note');
  await page.locator('#language').selectOption('es');
  assert.equal(await note.innerText(), planner['All clear']);
  assert.equal(await page.locator('h1').innerText(), trip.title);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  assert.equal(await note.innerText(), planner['All clear']);
  await fits();
  await page.locator('#language').selectOption('en');
  assert.equal(await note.innerText(), 'All clear');
});
