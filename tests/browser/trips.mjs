import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readFileSync } from 'node:fs';
import { buildClient } from '../../scripts/build.mjs';
import { workspace } from '../client-fixture.mjs';

let browser;
before(async () => { browser = await chromium.launch(); });
after(() => browser?.close());

async function open(t, width = 1280) {
  const { root, dist } = workspace(t);
  await buildClient(root);
  const context = await browser.newContext({ offline: true, viewport: { width, height: 800 }, hasTouch: width < 500 });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.name));
  page.on('request', r => { if (!r.url().startsWith('file:')) errors.push('Unexpected network request'); });
  page.setDefaultTimeout(3000);
  await page.goto(pathToFileURL(join(dist, 'index.html')).href);
  const click = name => page.getByRole('button', { name, exact: true }).click();
  const fill = (name, value) => page.getByLabel(name, { exact: true }).fill(value);
  const visible = text => page.getByText(text, { exact: true }).first().waitFor();
  const fits = async () => assert.ok(await page.evaluate(() =>
    document.documentElement.scrollWidth <= innerWidth && (!document.querySelector('dialog[open]') ||
      document.querySelector('dialog[open]').scrollWidth <= innerWidth)));
  t.after(async () => { await context.close(); assert.deepEqual(errors, []); });
  return { page, click, fill, visible, fits };
}

for (const width of [360, 1280]) {
  test(`a multi-city trip survives a day 16 expense, reload, failed restores and recovery at ${width}px`, async t => {
    const { page, click, fill, visible, fits } = await open(t, width);
    await click('Create my trip');
    await fill('Trip name', 'Across the coast');
    await fill('Destinations', 'Harbor, Bay');
    await fill('Start date', '2030-08-01');
    await fill('End date', '2030-08-21');
    await fill('Currency', 'EUR');
    await fill('Budget', '1250.50');
    await fill('Travelers', 'One, Two');
    await fits();
    await click('Create trip');
    await page.getByLabel('Trip day').selectOption('15');
    await click('Add activity');
    await fill('Activity name', 'Pier');
    await fill('Location', 'North Pier');
    await fill('Time zone', 'Europe/Paris');
    await click('Save activity');
    await visible('Pier');
    await click('Add expense');
    await fill('Description', 'Lunch');
    await fill('Amount', '12.34');
    await page.getByLabel('Paid by').selectOption({ label: 'Two' });
    await click('Save expense');
    await visible('Lunch');
    await fits();
    await click('Edit trip');
    await fill('End date', '2030-08-02');
    await click('Save changes');
    await page.getByRole('dialog').getByRole('alert').waitFor();
    await fill('End date', '2030-08-21');
    await fill('Trip name', 'Summer');
    await click('Save changes');
    await page.getByRole('heading', { name: 'Summer' }).waitFor();
    await page.reload();
    await click('Summer');
    await page.getByLabel('Trip day').selectOption('15');
    await visible('Pier');
    await visible('Lunch');
    const download = page.waitForEvent('download');
    await click('Download backup');
    const json = JSON.parse(readFileSync(await (await download).path(), 'utf8'));
    assert.equal(json.trip.expenses[0].amountMinor, 1234);
    assert.equal(json.trip.expenses[0].payerId, json.trip.participants[1].id);
    assert.equal(json.trip.expenses[0].budgetOwnerId, json.trip.participants[0].id);
    assert.equal(json.trip.days[15].visits[0].name, 'Pier');
    assert.equal(json.trip.days[15].visits[0].timeZone, 'Europe/Paris');
    await click('My trips');
    await click('Save an idea');
    await fill('Trip name', 'Later');
    await click('Save idea');
    await page.getByRole('heading', { name: 'Later' }).waitFor();
    assert.equal(await page.getByLabel('Trip day').count(), 0);
    await click('My trips');
    const restore = data => page.locator('#restore-file').setInputFiles({
      name: 'trip.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data)),
    });
    await page.getByRole('heading', { name: 'My trips' }).waitFor();
    await restore(json);
    await page.getByRole('alert').waitFor();
    await click('Summer');
    await click('Delete trip');
    await click('Confirm deletion');
    await page.getByRole('heading', { name: 'My trips' }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Summer' }).count(), 0);
    await restore({ ...json, schemaVersion: 99 });
    await page.getByRole('alert').waitFor();
    assert.equal(await page.locator('#trips > li').count(), 1);
    await restore(json);
    await page.getByRole('heading', { name: 'Summer' }).waitFor();
    await page.getByLabel('Trip day').selectOption('15');
    await visible('Lunch');
    await visible('Pier');
    await click('My trips');
    await click('Later');
    await page.getByRole('heading', { name: 'Later' }).waitFor();
  });
}

test('one and three day trips keep independent dates, travelers and currencies', async t => {
  const { page, click, fill } = await open(t);
  for (const [name, days] of [['Solo', 1], ['Group', 3]]) {
    await click('Create my trip');
    await fill('Trip name', name);
    await fill('Start date', '2031-04-01');
    await fill('End date', '2031-04-0' + days);
    if (days === 3) {
      await fill('Travelers', 'First, Second');
      await fill('Currency', 'JPY');
    }
    await click('Create trip');
    await click('My trips');
  }
  await page.locator('#library').waitFor();
  await page.reload();
  for (const [name, days] of [['Group', 3], ['Solo', 1]]) {
    await click(name);
    await page.getByLabel('Trip day').waitFor();
    assert.equal(await page.locator('select[name=day] option').count(), days);
    assert.equal(await page.getByRole('button', { name: 'Add expense' }).count(), days === 1 ? 0 : 1);
    assert.match(await page.locator('.summary').innerText(), days === 1 ? /1 traveler$/ : /2 travelers.*JPY/);
    await click('Edit trip');
    await fill('Trip name', name + ' edited');
    await click('Save changes');
    await page.getByRole('heading', { name: name + ' edited' }).waitFor();
    await click('Delete trip');
    await click('Confirm deletion');
    await page.locator('#library').waitFor();
  }
  assert.equal(await page.locator('#trips li').count(), 0);
});
test('only selected preferences reach the draft and a backup cannot disclose the profile', async t => {
  const { page, click, fill, fits } = await open(t, 375);
  await click('Traveler profile');
  await fill('Pace', 'Slow');
  await fill('Interests', 'Garden walks');
  await fits();
  await click('Save profile');
  await click('Save an idea');
  await fill('Trip name', 'A weekend');
  await page.getByText('Choose profile fields', { exact: true }).click();
  await page.getByRole('checkbox', { name: /Pace/ }).check();
  await click('Save idea');
  await click('Trip preferences');
  assert.equal(await page.getByLabel('Pace', { exact: true }).inputValue(), 'Slow');
  assert.equal(await page.getByLabel('Interests', { exact: true }).inputValue(), '');
  await fill('Pace', 'Fast');
  await click('Save preferences');
  const download = page.waitForEvent('download');
  await click('Download backup');
  assert.doesNotMatch(readFileSync(await (await download).path(), 'utf8'), /Slow|Fast|Garden walks/);
  await click('My trips');
  await page.reload();
  await click('Traveler profile');
  assert.equal(await page.getByLabel('Pace', { exact: true }).inputValue(), 'Slow');
  await page.keyboard.press('Escape');
  await click('A weekend');
  await click('Trip preferences');
  assert.equal(await page.getByLabel('Pace', { exact: true }).inputValue(), 'Fast');
});

test('restoring an imported driving leg normalizes it and allows local corrections', async t => {
  const { createTrip, addVisit, toBackup } = await import('../../src/domain/trips.mjs');
  const { page, click, fits } = await open(t, 360);
  let trip = createTrip({ title: 'Day out', startDate: '2032-08-01', endDate: '2032-08-01' });
  for (const name of ['Harbor', 'Market', 'Park']) {
    trip = addVisit(trip, trip.days[0].dayId, { name, location: name, city: 'Bay' });
  }
  const data = toBackup(trip);
  data.trip.days[0].visits[1].mode = 'driving';
  data.trip.days[0].visits[2].mode = 'unrecognized';
  await page.locator('#library').waitFor();
  await page.locator('#restore-file').setInputFiles({
    name: 'plan.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data)),
  });
  const link = page.getByRole('link', { name: 'Vehicle directions' });
  await link.waitFor();
  assert.equal(new URL(await link.getAttribute('href')).searchParams.get('travelmode'), 'driving');
  const mode = page.getByLabel('Travel mode to Park');
  assert.equal(await mode.inputValue(), 'unrecognized');
  await mode.selectOption('walking');
  await page.getByRole('link', { name: 'Walking directions' }).waitFor();
  await fits();
  const download = page.waitForEvent('download');
  await click('Download backup');
  const backup = JSON.parse(readFileSync(await (await download).path(), 'utf8'));
  assert.deepEqual(backup.trip.days[0].visits.map(v => v.mode), ['', 'vehicle', 'walking']);
  assert.equal(backup.trip.routeRevision, trip.routeRevision + 1);
  await click('Undo last change');
  await click('Undo change');
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  assert.equal(await mode.inputValue(), 'unrecognized');
});

test('moving, completing early and undoing preserve actuals on disk', async t => {
  const { page, click, fill, visible, fits } = await open(t, 375);
  await click('Create my trip');
  await fill('Trip name', 'Art tour');
  await fill('Start date', '2032-05-01');
  await fill('End date', '2032-05-03');
  await click('Create trip');
  await click('Add activity');
  await fill('Activity name', 'Gallery');
  await fill('Note', 'See sketches');
  await click('Save activity');
  await click('Move');
  await page.getByLabel('Move to day').selectOption({ index: 2 });
  await click('Move activity');
  await page.locator('select[name=day] option:checked', { hasText: 'Day 3' }).waitFor({ state: 'attached' });
  await click('Done today');
  await fill('Actual date', '2032-05-02');
  await fill('Visit note', 'Favorite room');
  await click('Confirm visit');
  await click('Undo last change');
  await click('Undo change');
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  await fits();
  await page.reload();
  await click('Art tour');
  await page.getByText(/Favorite room/).first().waitFor({ state: 'attached' });
  assert.equal(await page.getByRole('button', { name: 'Done today' }).count(), 0);
  const download = page.waitForEvent('download');
  await click('Download backup');
  const backup = JSON.parse(readFileSync(await (await download).path(), 'utf8'));
  assert.equal(backup.trip.days[0].visits[0].note, 'See sketches');
  assert.equal(backup.trip.visitFacts[0].actualDate, '2032-05-02');
  assert.equal(backup.trip.factsRevision, 1);
});

test('a shared payment splits exactly once and corrections survive a reload', async t => {
  const { page, click, fill, visible, fits } = await open(t, 375);
  await click('Create my trip');
  await fill('Trip name', 'Market weekend');
  await fill('Travelers', 'First, Second');
  await fill('Currency', 'EUR');
  await fill('Start date', '2032-05-01');
  await fill('End date', '2032-05-03');
  await click('Create trip');
  await click('Add expense');
  await fill('Description', 'Fruit');
  await fill('Amount', '85.30');
  await page.getByLabel('Paid by').selectOption({ label: 'Shared fund' });
  await page.getByRole('combobox', { name: 'Split', exact: true }).selectOption({ label: 'Equal shares' });
  await fits();
  await click('Save expense');
  await visible('Fruit');
  await click('Edit expense');
  await fill('Amount', '85.32');
  await click('Save expense');
  await page.getByRole('dialog').getByRole('alert').waitFor();
  await page.getByRole('combobox', { name: 'Split', exact: true }).selectOption({ label: 'Equal shares' });
  await click('Save expense');
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  await page.reload();
  await click('Market weekend');
  await visible('Fruit');
  const download = page.waitForEvent('download');
  await click('Download backup');
  const { trip } = JSON.parse(readFileSync(await (await download).path(), 'utf8'));
  assert.equal(trip.expenses.length, 1);
  assert.equal(trip.expenses[0].payerId, 'shared-fund');
  assert.deepEqual(trip.expenses[0].allocations.map(a => a.amountMinor), [4266, 4266]);
  await fits();
});

test('a deposit and its balance keep the correct payer and forecast after a roster edit', async t => {
  const { createTrip, addVisit, addExpense, toBackup } = await import('../../src/domain/trips.mjs');
  let trip = createTrip({
    title: 'Outing', participants: ['First', 'Second'], currency: 'EUR', startDate: '2031-05-01', endDate: '2031-05-01',
  });
  const dayId = trip.days[0].dayId;
  trip = addVisit(trip, dayId, { name: 'Park', estimateMinor: 10000 });
  trip = addExpense(trip, dayId, { description: 'Advance', amountMinor: 4000, isDeposit: true });
  const { page, click, fill, fits } = await open(t, 375);
  await page.locator('#library').waitFor();
  await page.locator('#restore-file').setInputFiles({
    name: 'plan.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(toBackup(trip))),
  });
  await click('Add expense');
  await fill('Description', 'Balance');
  await fill('Amount', '60');
  await page.getByRole('combobox', { name: 'Planned item' }).selectOption({ index: 1 });
  await page.getByRole('combobox', { name: 'Apply deposit' }).selectOption({ index: 1 });
  await click('Save expense');
  await click('Edit trip');
  await fill('Travelers', 'Second');
  await click('Save changes');
  assert.match(await page.getByRole('dialog').getByRole('alert').innerText(), /payments/);
  await fill('Travelers', 'Second, First');
  await click('Save changes');
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  await page.reload();
  await click('Outing');
  await page.getByText('Advance', { exact: true }).waitFor();
  assert.equal(await page.getByText(/Paid by First/).count(), 2);
  await click('Add commitment');
  assert.equal(await page.getByText('Link payments already recorded').count(), 0);
  await click('Cancel');
  const download = page.waitForEvent('download');
  await click('Export forecast');
  const report = JSON.parse(readFileSync(await (await download).path(), 'utf8'));
  assert.equal(report.forecastMinor, 10000);
  assert.equal(report.paidMinor, 10000);
  await fits();
});

test('a payment, released estimate and outstanding commitment reconcile after reload', async t => {
  const { createTrip, addVisit, addExpense, toBackup } = await import('../../src/domain/trips.mjs');
  let trip = createTrip({ title: 'Lakeshore', currency: 'EUR', startDate: '2031-05-01', endDate: '2031-05-01' });
  const dayId = trip.days[0].dayId;
  trip = addVisit(trip, dayId, { name: 'Boat ride', estimateMinor: 10000 });
  trip = addExpense(trip, dayId, {
    description: 'First payment', amountMinor: 4000, plannedItemId: trip.days[0].visits[0].visitId,
  });
  const { page, click, fill, fits } = await open(t, 375);
  await page.locator('#library').waitFor();
  await page.locator('#restore-file').setInputFiles({
    name: 'plan.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(toBackup(trip))),
  });
  await click('Add commitment');
  await page.getByRole('combobox', { name: 'Planned item' }).selectOption({ index: 1 });
  await fill('Amount still committed', '20');
  await page.getByLabel('Release unused estimate').check();
  await fits();
  await click('Save commitment');
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  await page.reload();
  await click('Lakeshore');
  const download = page.waitForEvent('download');
  await click('Export forecast');
  const report = JSON.parse(readFileSync(await (await download).path(), 'utf8'));
  assert.equal(report.forecastMinor, 6000);
  assert.equal(report.paidMinor, 4000);
  assert.doesNotMatch(JSON.stringify(report), /Boat ride|First payment/);
  await fits();
});

test('a saved place can seed an undated idea without sharing its private note', async t => {
  const { page, click, fill, visible, fits } = await open(t, 375);
  await click('Save an idea');
  await fill('Trip name', 'Slow travel');
  await click('Save idea');
  await click('My trips');
  await click('Wishlist');
  await click('Add place');
  await fill('Place name', 'Gardens');
  await fill('City', 'Port');
  await fill('Public link', 'https://public.example.invalid/path?utm_source=demo');
  await fill('Private note', 'Private reminder');
  await click('Save place');
  await page.locator('summary').filter({ hasText: 'Gardens' }).click();
  await fits();
  await click('Add to trip');
  await page.getByRole('combobox', { name: 'Trip', exact: true }).selectOption({ label: 'Slow travel · Idea' });
  await click('Add activity');
  await page.getByRole('heading', { name: 'Slow travel' }).waitFor();
  await visible('Gardens');
  const download = page.waitForEvent('download');
  await click('Download backup');
  const backup = readFileSync(await (await download).path(), 'utf8');
  assert.doesNotMatch(backup, /Private reminder|utm_source/);
  await click('My trips');
  await click('Wishlist');
  await page.locator('summary').filter({ hasText: 'Gardens' }).click();
  await click('Remove');
  await click('Remove place');
  await page.keyboard.press('Escape');
  await click('Slow travel');
  await visible('Gardens');
});

test('the route, operator link and forecast use the same two stops and fare', async t => {
  const { createTrip, addVisit, toBackup } = await import('../../src/domain/trips.mjs');
  const { configureRoute } = await import('../../src/domain/routes.mjs');
  let trip = createTrip({ title: 'Across the river', startDate: '2031-03-15', endDate: '2031-03-15', currency: 'EUR' });
  const dayId = trip.days[0].dayId;
  for (const name of ['Market', 'Gallery']) {
    trip = addVisit(trip, dayId, { name, location: name, city: 'Bay', estimateMinor: 100, mode: 'ferry', durationMinutes: 15 });
  }
  const [first, last] = trip.days[0].visits;
  trip = configureRoute(trip, {
    days: [{ dayId, startTime: '09:00', timeZone: 'Europe/Paris' }],
    stops: [first, last].map(({ visitId }) => ({ visitId, alwaysOpen: true })),
    legs: [{ dayId, fromId: first.visitId, toId: last.visitId, mode: 'ferry', minutes: 10, walkingMinutes: 0, estimateMinor: 250 }],
  });
  const { page, click, fill, fits } = await open(t, 375);
  await page.locator('#library').waitFor();
  await page.locator('#restore-file').setInputFiles({
    name: 'plan.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(toBackup(trip))),
  });
  await page.getByRole('heading', { name: 'Route & meals' }).waitFor();
  assert.equal(await page.locator('svg g[data-visit-id]').count(), 2);
  await page.locator('summary').filter({ hasText: 'Ferry operator' }).click();
  await fill('Operator URL for Bay', 'https://bay.example.invalid/ferry');
  await click('Save link');
  await page.locator('a[data-leg-id]').waitFor();
  assert.equal(await page.locator('a[data-leg-id]').getAttribute('href'), 'https://bay.example.invalid/ferry');
  const download = page.waitForEvent('download');
  await click('Export forecast');
  const report = JSON.parse(readFileSync(await (await download).path(), 'utf8'));
  assert.equal(report.forecastMinor, 450);
  await fits();
});

test('phone section shortcuts follow the selected day without losing the active trip', async t => {
  const { page, click, fill, fits } = await open(t, 360);
  await click('Create my trip');
  await fill('Trip name', 'City walks');
  await fill('Start date', '2030-04-01');
  await fill('End date', '2030-04-02');
  await fill('Currency', 'EUR');
  await click('Create trip');
  await page.getByLabel('Trip day').selectOption('1');
  const navigation = page.getByRole('navigation', { name: 'Trip sections' });
  for (const [label, heading] of [['Forecast', 'Spending forecast'], ['Route', 'Route & meals'],
    ['Costs', 'Expenses'], ['Plan', 'Itinerary']]) {
    await navigation.getByRole('button', { name: label, exact: true }).click();
    const target = page.getByRole('heading', { name: heading, exact: true });
    assert.ok(await target.evaluate(el => document.activeElement === el));
    const rect = await target.boundingBox();
    assert.ok(rect.y > 0 && rect.y + rect.height < 820);
    assert.equal(await page.getByLabel('Trip day').inputValue(), '1');
    await fits();
  }
  await click('My trips');
  await page.locator('#library').waitFor();
  assert.equal(await navigation.count(), 0);
  assert.equal(await page.evaluate(() => scrollY), 0);
});

test('manual weather stays separate from the plan and expires without changing the route', async t => {
  const { createTrip, addVisit, toBackup } = await import('../../src/domain/trips.mjs');
  const { configureRoute } = await import('../../src/domain/routes.mjs');
  const date = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
  let trip = createTrip({ title: 'Outdoor day', startDate: date, endDate: date });
  trip = addVisit(trip, trip.days[0].dayId, { name: 'Promenade', time: '10:00', timeZone: 'Europe/Paris' });
  const visitId = trip.days[0].visits[0].visitId;
  trip = configureRoute(trip, { stops: [{ visitId, latitude: 10.5, longitude: -27.2 }] });
  const { page, click, fill, fits } = await open(t, 375);
  await page.locator('#library').waitFor();
  await page.locator('#restore-file').setInputFiles({
    name: 'plan.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(toBackup(trip))),
  });
  await page.getByText('Weather & clothing', { exact: true }).click();
  await click('Add weather');
  await fill('Feels like (°C)', '7');
  await fill('Wind (km/h)', '35');
  await fill('Rain chance (%)', '80');
  await fill('Forecast age (hours)', '1');
  await page.getByLabel('Warm layer').check();
  await click('Save weather');
  await page.getByText(/Fresh manual entry/).first().waitFor();
  await fits();
  await click('Update weather');
  await fill('Forecast age (hours)', '8');
  await click('Save weather');
  await page.getByText(/Last saved weather/).first().waitFor();
  const download = page.waitForEvent('download');
  await click('Download backup');
  const backup = JSON.parse(readFileSync(await (await download).path(), 'utf8'));
  assert.equal(backup.trip.routeRevision, trip.routeRevision);
  assert.doesNotMatch(JSON.stringify(backup), /Warm layer|feelsLike/);
});

test('backup and report exports read committed payments from another tab', async t => {
  const { page, click, fill } = await open(t);
  await click('Create my trip');
  await fill('Trip name', 'River tour');
  await fill('Start date', '2030-02-02');
  await fill('End date', '2030-02-02');
  await fill('Currency', 'EUR');
  await click('Create trip');
  await page.getByRole('heading', { name: 'River tour' }).waitFor();
  const other = await page.context().newPage();
  other.setDefaultTimeout(3500);
  await other.goto(page.url());
  await other.getByRole('button', { name: 'River tour' }).click();
  await other.getByRole('button', { name: 'Add expense' }).click();
  await other.getByLabel('Description', { exact: true }).fill('Fare');
  await other.getByLabel('Amount', { exact: true }).fill('4.50');
  await other.getByRole('button', { name: 'Save expense' }).click();
  await other.getByText('Fare', { exact: true }).first().waitFor();
  await other.close();
  const download = async label => {
    const pending = page.waitForEvent('download');
    await click(label);
    return JSON.parse(readFileSync(await (await pending).path(), 'utf8'));
  };
  assert.equal((await download('Export forecast')).paidMinor, 450);
  const { trip } = await download('Download backup');
  assert.equal(trip.expenses.length, 1);
  assert.equal(trip.expenses[0].amountMinor, 450);
});

test('expense proposals require an additional decision and identical retries never charge twice', async t => {
  const { createTrip, toBackup } = await import('../../src/domain/trips.mjs');
  const trip = createTrip({ title: 'Visit', currency: 'EUR', startDate: '2031-01-01', endDate: '2031-01-01' });
  const { page, click, fits } = await open(t, 375);
  const upload = (selector, value) => page.locator(selector).setInputFiles({
    name: 'sample.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(value)),
  });
  await page.locator('#library').waitFor();
  await upload('#restore-file', toBackup(trip));
  const id = trip.participants[0].id;
  const proposal = {
    schemaVersion: 1, tripId: trip.tripId, parentVersionId: trip.currentVersionId,
    routeRevision: trip.routeRevision, factsRevision: trip.factsRevision, idempotencyKey: 'local-purchase',
    operations: [{ type: 'recordExpense', dayId: trip.days[0].dayId, description: 'Postcards',
      amountMinor: 450, payerId: id, budgetOwnerId: id, date: trip.startDate }],
  };
  await upload('#proposal-file', { ...proposal, tripId: 'wrong' });
  await page.getByRole('alert').first().waitFor();
  await upload('#proposal-file', proposal);
  const confirm = page.getByRole('button', { name: 'Record expense', exact: true });
  await confirm.waitFor();
  assert.ok(await confirm.isDisabled());
  await fits();
  await click('Decline');
  await page.locator('dialog[aria-label="Review purchase"]').waitFor({ state: 'detached' });
  const declined = page.waitForEvent('download');
  await click('Download backup');
  const unchanged = JSON.parse(readFileSync(await (await declined).path(), 'utf8')).trip;
  assert.equal(unchanged.expenses.length, 0);
  await upload('#proposal-file', proposal);
  await page.getByRole('checkbox', { name: /confirm this payment/i }).check();
  await confirm.click();
  await page.getByText('Postcards', { exact: true }).waitFor();
  await upload('#proposal-file', proposal);
  await page.getByText(/already applied/i).first().waitFor();
  await page.keyboard.press('Escape');
  const download = page.waitForEvent('download');
  await click('Download backup');
  const restored = JSON.parse(readFileSync(await (await download).path(), 'utf8')).trip;
  assert.equal(restored.expenses.length, 1);
  assert.equal(restored.expenses[0].amountMinor, 450);
});

test('proposal review displays city, mode, cost and protected rest before approval', async t => {
  const { createTrip, toBackup } = await import('../../src/domain/trips.mjs');
  const { makeProposal } = await import('../../src/domain/proposals.mjs');
  const { page, fits } = await open(t, 360);
  const trip = createTrip({ title: 'Sketch', currency: 'EUR', relativeDays: 1 });
  const proposal = makeProposal(trip, [{ type: 'addVisit', offset: 0, visit: {
    name: 'Gallery', city: 'Bay', estimateMinor: 750, mode: 'cycling', breakMinutes: 15,
  } }], 'review-details');
  for (const [id, value] of [['restore-file', toBackup(trip)], ['proposal-file', proposal]]) {
    await page.locator('#' + id).setInputFiles({
      name: 'input.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(value)),
    });
  }
  const comparison = await page.getByRole('dialog', { name: 'Review changes' }).locator('.comparison').last().innerText();
  for (const expected of [/Bay/, /cycling/i, /7\.50/, /15 min rest/]) assert.match(comparison, expected);
  await fits();
});

test('a local reservation retains its status on backup but keeps the provider code off the file', async t => {
  const { createTrip, addVisit, toBackup } = await import('../../src/domain/trips.mjs');
  let trip = createTrip({ title: 'Gallery trip', startDate: '2031-04-02', endDate: '2031-04-03', currency: 'EUR' });
  trip = addVisit(trip, trip.days[0].dayId, { name: 'Gallery', timeZone: 'UTC', time: '10:00', durationMinutes: 30 });
  const { page, click, fill, fits } = await open(t, 375);
  await page.locator('#library').waitFor();
  await page.locator('#restore-file').setInputFiles({
    name: 'plan.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(toBackup(trip))),
  });
  await page.getByText('Reservations', { exact: true }).click();
  await click('Add reservation');
  await fill('Provider confirmation', 'Local reference');
  await fill('Total cost', '55');
  await page.getByLabel('I verified this status with the provider').check();
  await fits();
  await click('Save reservation');
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  await page.reload();
  await click('Gallery trip');
  await page.getByText('Reservations', { exact: true }).click();
  await click('Edit reservation');
  assert.equal(await page.getByLabel('Provider confirmation').inputValue(), 'Local reference');
  await page.keyboard.press('Escape');
  const download = page.waitForEvent('download');
  await click('Download backup');
  const json = readFileSync(await (await download).path(), 'utf8');
  assert.doesNotMatch(json, /Local reference/);
  assert.equal(JSON.parse(json).trip.reservations[0].status, 'confirmed');
});

test('preparation tasks follow the traveler into a dated copy with private in-app reminders', async t => {
  const { page, click, fill, visible, fits } = await open(t, 360);
  await click('Save an idea');
  await fill('Trip name', 'Spring trip');
  await fill('Travelers', 'One, Two');
  await fill('Approximate days', '3');
  await click('Save idea');
  const panel = page.locator('details').filter({ has: page.getByText('Prepare for departure', { exact: true }) });
  await panel.locator('summary').click();
  await click('Add task');
  await fill('Task', 'Review documents');
  await fill('Days before departure', '2');
  await fill('Deadline time zone', 'Europe/Paris');
  await page.getByLabel('Responsible traveler').selectOption({ label: 'Two' });
  await page.getByLabel('Show an in-app reminder').check();
  await fits();
  await click('Save task');
  await visible('Review documents');
  assert.equal(await page.getByText(/Reminder ·/).count(), 0);
  await click('Add dates');
  await fill('Start date', '2030-04-05');
  await click('Create dated trip');
  await page.getByRole('dialog', { name: 'Review date changes' }).getByText(/2030-04-03 09:00 Europe\/Paris/).waitFor();
  await click('Apply dates');
  await visible('Reminder · Two · 2030-04-03 09:00 Europe/Paris');
  await click('Edit trip');
  await fill('Start date', '2030-04-06');
  await fill('End date', '2030-04-08');
  await click('Save changes');
  await page.getByRole('dialog', { name: 'Review date changes' }).getByText(/2030-04-04 09:00 Europe\/Paris/).waitFor();
  await click('Apply dates');
  await visible('Reminder · Two · 2030-04-04 09:00 Europe/Paris');
  if (!await panel.evaluate(element => element.open)) await panel.locator('summary').click();
  await click('Edit task');
  await page.getByLabel('Task status').selectOption('done');
  await click('Save task');
  await visible('Done · Two · 2030-04-04 09:00 Europe/Paris');
  assert.equal(await page.getByText(/Reminder ·/).count(), 0);
  await fits();
});

test('a completed trip can be restored in a clean browser, updated and reused without its private ledger', async t => {
  const { addExpense, addVisit, createTrip, toBackup } = await import('../../src/domain/trips.mjs');
  const { confirmVisit } = await import('../../src/domain/visits.mjs');
  const { setPlanning } = await import('../../src/domain/ideas.mjs');
  const { saveReservation } = await import('../../src/domain/reservations.mjs');
  let trip = createTrip({ title: 'Museum week', startDate: '2033-06-01', endDate: '2033-06-02',
    currency: 'EUR', participants: ['Companion'] });
  const { dayId, date } = trip.days[0];
  trip = addVisit(trip, dayId, { name: 'Art', estimateMinor: 900 });
  trip = addVisit(trip, dayId, { name: 'Pier', city: 'Bay', note: 'Private note' });
  const { visitId } = trip.days[0].visits[0];
  trip = confirmVisit(trip, visitId, { actualDate: date });
  trip = addExpense(trip, dayId, { description: 'Admission', amountMinor: 900, plannedItemId: visitId });
  trip = saveReservation(trip, {
    visitId, dayId, date, time: '12:00', timeZone: 'UTC', attendeeIds: [trip.participants[0].id],
    status: 'confirmed', deadline: '', amountMinor: 900, depositMinor: 0, penaltyMinor: 0,
    feeMinor: 0, providerReference: 'Private reference', paymentIds: [],
  });
  trip = setPlanning(trip, { stage: 'Completed', notes: 'Private trip notes' });
  async function restore(page, buffer) {
    await page.locator('#library').waitFor();
    await page.locator('#restore-file').setInputFiles({ name: 'file.json', mimeType: 'application/json', buffer });
    await page.getByRole('heading', { name: 'Museum week', exact: true }).waitFor();
  }
  const first = await open(t, 375);
  await restore(first.page, Buffer.from(JSON.stringify(toBackup(trip))));
  await first.click('Trip summary');
  await first.fill('Private reflection', 'Repeat in spring');
  await first.click('Save reflection');
  const event = first.page.waitForEvent('download');
  await first.click('Download backup');
  const backup = readFileSync(await (await event).path());
  const { page, click, visible, fits, fill } = await open(t, 375);
  await restore(page, backup);
  await visible('Private trip notes');
  await page.getByText('Reservations', { exact: true }).click();
  await visible('Art · Confirmed');
  await click('Add expense');
  await fill('Description', 'Late fare');
  await fill('Amount', '5');
  await page.getByLabel('Expense category').selectOption('Transport');
  await click('Save expense');
  await click('Trip summary');
  assert.equal(await page.getByLabel('Private reflection').inputValue(), 'Repeat in spring');
  await page.getByText(/Actual total · EUR\s*14.00/).waitFor();
  await fits();
  const downloaded = page.waitForEvent('download');
  await click('Download places');
  await click('Save template');
  const places = readFileSync(await (await downloaded).path(), 'utf8');
  assert.doesNotMatch(places, /Private|Companion|Repeat|Late fare|2033/);
  await page.keyboard.press('Escape');
  await click('Next adventure');
  await fill('Trip name', 'Trip two');
  await page.getByLabel('Bring Pier').check();
  await click('Save idea');
  await page.getByRole('heading', { name: 'Trip two', exact: true }).waitFor();
  await visible('Pier');
  assert.equal(await page.getByText('Art', { exact: true }).count(), 0);
  await click('My trips');
  await page.locator('#template').setInputFiles({ name: 'places.json', mimeType: 'application/json', buffer: Buffer.from(places) });
  await click('Use this template');
  await fill('Start date', '2035-06-01');
  await click('Create trip');
  await page.getByRole('heading', { name: 'Saved itinerary', exact: true, level: 1 }).waitFor();
  await visible('Art');
  await visible('Pier');
  await fits();
});

test('the dashboard opens the first outstanding preparation task at phone width', async t => {
  const { page, click, fill, visible, fits } = await open(t, 320);
  await click('Create my trip');
  await fill('Trip name', 'August getaway');
  await fill('Start date', '2041-08-02');
  await fill('End date', '2041-08-05');
  await click('Create trip');
  await page.getByText('Prepare for departure', { exact: true }).click();
  await click('Add task');
  await fill('Task', 'Pack luggage');
  await fill('Days before departure', '1');
  await fill('Deadline time zone', 'Europe/Paris');
  await click('Save task');
  await visible('Pack luggage');
  await click('My trips');
  await visible('1 open task');
  await fits();
  await click('1 open task · Prepare for departure 1');
  await visible('Pack luggage');
  assert.equal(await page.locator(':focus').innerText(), 'Edit task');
  assert.match(await page.locator('li:has(:focus)').innerText(), /Pack luggage/);
  await click('My trips');
  await page.reload();
  await visible('1 open task');
  await fits();
});
