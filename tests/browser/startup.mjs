import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { planner } from '../../src/i18n/planner.mjs';
import { buildClient } from '../../scripts/build.mjs';
import { createTrip, toBackup } from '../../src/domain/trips.mjs';
import { sample, workspace } from '../client-fixture.mjs';

let browser;
before(async () => { browser = await chromium.launch(); });
after(async () => { await browser?.close(); });

async function open(t, dist, width = 1280) {
  const page = await browser.newPage({ offline: true, timezoneId: 'America/Los_Angeles', viewport: { width, height: 820 } });
  t.after(() => page.close());
  page.setDefaultTimeout(3000);
  const requests = [];
  const errors = [];
  page.on('request', request => requests.push(request.url()));
  page.on('pageerror', error => errors.push(error.name));
  await page.goto(pathToFileURL(join(dist, 'index.html')).href);
  await page.locator('#library:visible, #error:visible').first().waitFor();
  t.after(() => {
    assert.deepEqual(errors, []);
    assert.ok(requests.every(url => url.startsWith('file:')));
  });
  return { page, requests };
}

for (const width of [360, 1280]) {
  test(`empty My trips at ${width}px from disk, without templates or network`, async t => {
    const { root, dist } = workspace(t);
    await buildClient(root);
    const { page } = await open(t, dist, width);
    assert.equal(await page.locator('h1').innerText(), 'My trips');
    assert.ok(await page.getByText('No trips yet', { exact: true }).isVisible());
    assert.equal(await page.getByRole('button', { name: /example/i }).count(), 0);
    assert.equal(await page.getByRole('button', { name: /cloud usage/i }).count(), 0);
    assert.equal(await page.locator('#trips > *').count(), 0);
    assert.equal(await page.getByRole('searchbox').count(), 0);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.ok(await page.evaluate(() => [...document.images].every(img => img.naturalWidth)));
    const input = page.locator('#template');
    await input.setInputFiles({ name: 'invalid.json', mimeType: 'application/json', buffer: Buffer.from('{}') });
    await page.getByRole('alert').waitFor();
    const template = structuredClone(sample);
    template.title = '<i>Local preview</i>';
    template.currency = 'USD';
    template.days[0].stops[0].estimateMinor = 9007199254740991;
    await input.setInputFiles({ name: 'valid.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(template)) });
    const preview = page.getByRole('dialog');
    await preview.waitFor();
    assert.ok(await preview.getByText(template.title, { exact: true }).isVisible());
    assert.match(await preview.innerText(), /USD\s*90,071,992,547,409\.91/);
    assert.ok(await page.evaluate(() => document.querySelector('dialog').scrollWidth <= innerWidth));
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#trips > *').count(), 0);
  });
}

test('only a request loads the optional preview and returning creates no trip', async t => {
  const { root, dist, putExample } = workspace(t);
  putExample(sample);
  await buildClient(root, { withExample: true });
  const { page, requests } = await open(t, dist);
  const exampleRequests = () => requests.filter(url => url.endsWith('/example.js')).length;
  assert.equal(exampleRequests(), 0);
  await page.getByRole('button', { name: /example/i }).click();
  await page.getByRole('dialog').waitFor();
  assert.equal(exampleRequests(), 1);
  assert.match(await page.getByRole('dialog').innerText(), /Waterfront/);
  assert.match(await page.getByRole('dialog').innerText(), /JPY\s*50/);
  await page.getByRole('button', { name: /close/i }).click();
  assert.ok(await page.getByText('No trips yet', { exact: true }).isVisible());
  assert.equal(await page.locator('#trips > *').count(), 0);
});

test('removing the optional resource leaves the empty screen usable and reports a failed request', async t => {
  const { root, dist, putExample } = workspace(t);
  putExample(sample);
  await buildClient(root, { withExample: true });
  rmSync(join(dist, 'example.js'));
  const { page } = await open(t, dist);
  assert.equal(await page.getByRole('alert').count(), 0);
  await page.getByRole('button', { name: /example/i }).click();
  await page.getByRole('alert').waitFor();
  assert.ok(await page.getByText('No trips yet', { exact: true }).isVisible());
  assert.ok(await page.getByRole('button', { name: /example/i }).isEnabled());
});

for (const attribute of ['data-storage="remote"', 'data-unexpected="hidden"']) {
  test(`unsupported configuration is visible and blocks startup (${attribute})`, async t => {
    const { root, dist } = workspace(t);
    await buildClient(root);
    const file = join(dist, 'index.html');
    writeFileSync(file, readFileSync(file, 'utf8').replace('data-storage="local"', attribute));
    const { page } = await open(t, dist);
    assert.match(await page.getByRole('alert').innerText(), /unsupported configuration/i);
    assert.equal(await page.getByRole('button').count(), 0);
    assert.doesNotMatch(await page.locator('body').innerText(), /remote|hidden/);
  });
}

test('keyboard creation, search, filtering, archive and recovery keep the correct trip open', async t => {
  const { root, dist } = workspace(t);
  await buildClient(root);
  const { page } = await open(t, dist);
  // The local departure date is still the 28th.
  await page.clock.setFixedTime('2032-02-29T01:00:00Z');
  const button = name => page.getByRole('button', { name, exact: true });
  const tabTo = async control => {
    for (let steps = 0; steps < 32; steps++) {
      if (await control.evaluate(node => node === document.activeElement)) return;
      await page.keyboard.press('Tab');
    }
    assert.fail('Could not reach the control with Tab');
  };
  const activate = async name => {
    await tabTo(button(name));
    await page.keyboard.press('Enter');
  };
  const fill = (name, value) => page.getByLabel(name, { exact: true }).fill(value);
  const back = async () => {
    await page.locator('#workspace').waitFor();
    await activate('My trips');
    await page.locator('#library').waitFor();
  };
  await activate('Save an idea');
  await fill('Trip name', 'Harbor weekend');
  await fill('Time window', 'Late spring');
  await activate('Save idea');
  await back();
  await activate('Create my trip');
  await fill('Trip name', 'Harbor weekend');
  await fill('Destinations', 'Bay, Île Verte');
  await fill('Start date', '2032-02-28');
  await fill('End date', '2032-03-01');
  await activate('Create trip');
  await back();
  const cards = page.locator('#trips > li');
  assert.equal(await cards.count(), 2);
  assert.match(await cards.first().innerText(), /Late spring/);
  assert.match(await cards.last().innerText(), /Bay.*Île Verte/);
  assert.match(await cards.last().innerText(), /Feb 28.*Mar 1.*2032/);
  const departures = page.getByRole('region', { name: 'Upcoming departures' });
  assert.match(await departures.innerText(), /Next departure.*|NEXT DEPARTURE/);
  assert.match(await departures.innerText(), /Today · Feb 28/);
  await page.clock.setFixedTime('2032-02-29T18:00:00Z');
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  assert.equal(await departures.count(), 0);
  await page.clock.setFixedTime('2032-02-29T01:00:00Z');
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  assert.equal(await departures.count(), 1);
  const search = page.getByRole('searchbox', { name: 'Search trips' });
  await tabTo(search);
  await page.keyboard.type('ile VERTE');
  assert.equal(await cards.count(), 1);
  await page.keyboard.press('Tab');
  const filter = page.getByRole('combobox', { name: 'Filter trips' });
  assert.ok(await filter.evaluate(node => node === document.activeElement));
  await page.keyboard.press('u');
  assert.equal(await filter.inputValue(), 'upcoming');
  await page.clock.setFixedTime('2032-03-01T18:00:00Z');
  await filter.selectOption('all');
  await filter.selectOption('upcoming');
  assert.equal(await cards.count(), 1);
  await page.clock.setFixedTime('2032-03-02T18:00:00Z');
  await filter.selectOption('past');
  assert.equal(await cards.count(), 1);
  await activate('Harbor weekend');
  await page.locator('.summary').filter({ hasText: 'Île Verte' }).waitFor();
  await activate('Archive');
  await button('Unarchive').waitFor();
  await back();
  await page.getByRole('heading', { name: 'No matching trips' }).waitFor();
  assert.equal(await cards.count(), 0);
  assert.equal(await page.getByText('No trips yet').isVisible(), false);
  await activate('Clear filters');
  assert.ok(await search.evaluate(node => node === document.activeElement));
  assert.equal(await search.inputValue(), '');
  assert.equal(await cards.count(), 2);
  await filter.selectOption('archived');
  assert.equal(await cards.count(), 1);
  assert.match(await cards.first().innerText(), /Archived.*Planning/);
  await filter.selectOption('undated');
  await tabTo(search);
  await page.keyboard.type('harbor');
  assert.equal(await cards.count(), 1);
  await activate('Harbor weekend');
  await button('Add dates').waitFor();
});

test('identical long titles retain separate identities, local artwork and a usable card at 320px', async t => {
  const { root, dist } = workspace(t);
  await buildClient(root);
  const { page } = await open(t, dist, 320);
  const title = '<b>' + 'X'.repeat(197);
  for (const notes of ['First notebook', 'Second notebook']) {
    const trip = createTrip({ title, destinations: ['Y'.repeat(150)],
      planning: { stage: 'Dreaming', timeWindow: '', archived: false, notes } });
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'),
      page.getByRole('button', { name: 'Restore backup' }).click()]);
    await chooser.setFiles({
      name: 'saved.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(toBackup(trip))),
    });
    await page.getByRole('button', { name: 'My trips' }).click();
    await page.locator('#library').waitFor();
  }
  const cards = page.locator('#trips > li');
  const buttons = page.getByRole('button', { name: title, exact: true });
  assert.equal(await buttons.count(), 2);
  assert.equal(await cards.locator('b').count(), 0);
  const descriptions = await buttons.evaluateAll(nodes => nodes.map(node =>
    node.getAttribute('aria-describedby')?.split(' ').map(id => document.getElementById(id).textContent).join(' ')));
  assert.equal(new Set(descriptions).size, 2);
  const opened = [];
  for (const [index, width] of [320, 1280].entries()) {
    await page.setViewportSize({ width, height: 800 });
    const [one, two] = await cards.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect()));
    assert.equal(one.y === two.y, width > 320);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const artwork = cards.locator('.trip-art');
    assert.equal(await artwork.count(), 2);
    assert.ok(await artwork.evaluateAll(nodes => nodes.every(node => node.getBBox().width > 0)));
    for (const box of await artwork.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect()))) {
      assert.ok(box.width >= 240 && box.width <= 480 && box.height >= 90 && box.height <= 180);
    }
    await buttons.nth(index).click();
    await page.locator('.notes').waitFor();
    opened.push(await page.locator('.notes').innerText());
    await page.getByRole('button', { name: 'My trips' }).click();
    await page.locator('#library').waitFor();
  }
  assert.deepEqual(opened.sort(), ['First notebook', 'Second notebook']);
});

async function overlappingDepartures(t) {
  const { root, dist } = workspace(t);
  await buildClient(root);
  const { page } = await open(t, dist, 320);
  const setDate = async date => {
    await page.clock.setFixedTime(date + 'T18:00:00Z');
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  };
  await setDate('2032-02-28');
  // Stage order reverses the ID tie-breaker for these two departures.
  for (const [tripId, title, stage, startDate] of [
    ['first', 'Weekend', 'Preparing', '2032-02-29'],
    ['second', 'Weekend', 'Planning', '2032-02-29'],
    ['today', 'Today only', 'Planning', '2032-02-28'],
  ]) {
    const trip = createTrip({ title, destinations: [tripId], startDate, endDate: startDate,
      planning: { stage, timeWindow: '', archived: false, notes: '' } });
    trip.tripId = tripId;
    await page.locator('#restore-file').setInputFiles({
      name: 'saved.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(toBackup(trip))),
    });
    await page.getByRole('button', { name: 'My trips' }).click();
    await page.locator('#library').waitFor();
  }
  const shortcuts = page.locator('#departures button');
  const cards = page.locator('#trips li');
  return { page, setDate, shortcuts, cards };
}

test('tied departures use the trip list duplicate numbers visually and in descriptions at 320px', async t => {
  const { page, shortcuts, cards } = await overlappingDepartures(t);
  for (const [index, destination, number] of [[1, 'first', '2 of 2'], [2, 'second', '1 of 2']]) {
    const card = cards.filter({ has: page.getByText(destination, { exact: true }) });
    assert.equal(await card.locator('.trip-next small').innerText(), number);
    const shortcut = shortcuts.nth(index);
    assert.ok((await shortcut.locator('..').innerText()).includes('Weekend · ' + number));
    const description = await shortcut.evaluate(node => node.getAttribute('aria-describedby')
      .split(' ').map(id => document.getElementById(id).textContent).join(' '));
    assert.ok(description.includes('Weekend · ' + number));
    assert.ok((await shortcut.boundingBox()).height >= 44);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await shortcut.press('Enter');
    await page.locator('#workspace').waitFor();
    assert.ok((await page.locator('.summary').innerText()).includes(destination));
    await page.getByRole('button', { name: 'My trips' }).click();
    await page.locator('#library').waitFor();
  }
});

test('local midnight follows a focused departure as it moves, then falls back to the heading', async t => {
  const { page, setDate, shortcuts } = await overlappingDepartures(t);
  await shortcuts.nth(2).focus();
  await setDate('2032-02-29');
  assert.equal(await shortcuts.count(), 2);
  assert.ok(await shortcuts.nth(1).evaluate(node => node === document.activeElement));
  await setDate('2032-03-01');
  assert.equal(await shortcuts.count(), 0);
  assert.ok(await page.locator('h1').evaluate(node => node === document.activeElement));
});

test('local midnight retains a focused trip in filtered results without taking focus from search', async t => {
  const { page, cards, setDate } = await overlappingDepartures(t);
  await page.locator('#trip-filter').selectOption('upcoming');
  const link = cards.filter({ hasText: 'second' }).getByRole('button');
  await link.focus();
  await setDate('2032-02-29');
  assert.equal(await cards.count(), 2);
  assert.ok(await link.evaluate(node => node === document.activeElement));
  await setDate('2032-03-01');
  assert.equal(await cards.count(), 0);
  assert.ok(await page.locator('h1').evaluate(node => node === document.activeElement));
  const search = page.getByRole('searchbox');
  await search.focus();
  await setDate('2032-03-02');
  assert.ok(await search.evaluate(node => node === document.activeElement));
});

test('local midnight returns focus to My trips only when Clear filters disappears', async t => {
  const { page, cards, setDate } = await overlappingDepartures(t);
  await setDate('2032-02-27');
  const filter = page.getByRole('combobox', { name: 'Filter trips' });
  await filter.selectOption('past');
  const clear = page.getByRole('button', { name: 'Clear filters' });
  await clear.focus();
  await setDate('2032-02-28');
  assert.equal(await cards.count(), 0);
  assert.ok(await clear.evaluate(button => button === document.activeElement));
  await setDate('2032-02-29');
  assert.equal(await filter.inputValue(), 'past');
  assert.equal(await cards.count(), 1);
  assert.equal(await cards.getByRole('button', { name: 'Today only' }).count(), 1);
  assert.ok(await clear.isHidden());
  const heading = page.getByRole('heading', { level: 1, name: 'My trips' });
  assert.ok(await heading.evaluate(node => node === document.activeElement));
});

test('Spanish midnight focus follows a disappearing Clear filters action at 320 px', async t => {
  const { page, cards, setDate } = await overlappingDepartures(t);
  await setDate('2032-02-27');
  await page.locator('#language').selectOption('es');
  const filter = page.getByRole('combobox', { name: planner['Filter trips'] });
  await filter.selectOption('past');
  const clear = page.getByRole('button', { name: planner['Clear filters'] });
  await clear.focus();
  await setDate('2032-02-28');
  assert.ok(await clear.evaluate(node => node === document.activeElement));
  await setDate('2032-02-29');
  assert.equal(await filter.inputValue(), 'past');
  assert.equal(await cards.count(), 1);
  assert.ok(await clear.isHidden());
  const heading = page.getByRole('heading', { level: 1, name: planner['My trips'] });
  assert.ok(await heading.evaluate(node => node === document.activeElement));
});
