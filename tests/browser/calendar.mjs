import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import ICAL from 'ical.js';
import { chromium } from 'playwright-core';
import { buildClient } from '../../scripts/build.mjs';
import { workspace } from '../client-fixture.mjs';

test('choose, correct and download local activities offline, then repeat after reload', async t => {
  const { root, dist } = workspace(t);
  await buildClient(root);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 360, height: 800 }, offline: true, timezoneId: 'Pacific/Honolulu',
  });
  page.setDefaultTimeout(5000);
  const errors = [], downloads = [];
  page.on('pageerror', error => errors.push(error.name));
  page.on('request', request => { if (!request.url().startsWith('file:')) errors.push('Unexpected request'); });
  page.on('download', file => downloads.push(file));
  await page.goto(pathToFileURL(join(dist, 'index.html')).href);
  const click = name => page.getByRole('button', { name, exact: true }).click();
  const fill = (name, value) => page.getByLabel(name, { exact: true }).fill(value);
  const dialog = page.getByRole('dialog');
  const activity = name => dialog.getByRole('checkbox', { name });
  async function download() {
    const [file] = await Promise.all([page.waitForEvent('download'), click('Download .ics')]);
    assert.equal(file.suggestedFilename(), 'itinerary.ics');
    const text = readFileSync(await file.path(), 'utf8');
    assert.doesNotMatch(text, /Private|Hidden/);
    const calendar = new ICAL.Component(ICAL.parse(text));
    return calendar.getAllSubcomponents('vevent').map(item => new ICAL.Event(item));
  }
  await click('Create my trip');
  await fill('Trip name', 'Private weekend');
  await fill('Start date', '2030-03-10');
  await fill('End date', '2030-03-11');
  await click('Create trip');
  await click('Export calendar');
  await dialog.getByText(/Add an activity/).waitFor();
  await click('Cancel');

  await click('Add activity');
  await fill('Activity name', 'Café & museum');
  await fill('Local time', '02:30');
  await fill('Time zone', 'America/New_York');
  await fill('Note', 'Private detail');
  await click('Save activity');
  await click('Export calendar');
  assert.ok(await activity(/Café/).isDisabled());
  await dialog.getByText(/missing or repeated/i).waitFor();
  await click('Cancel');
  await click('Edit activity');
  await fill('Local time', '03:30');
  await click('Save activity');
  await dialog.waitFor({ state: 'detached' });
  await page.getByLabel('Trip day').selectOption('1');
  for (const name of ['Picnic', 'Hidden stop']) {
    await click('Add activity');
    await fill('Activity name', name);
    await click('Save activity');
  }

  await click('Export calendar');
  assert.equal(await dialog.getByRole('checkbox', { checked: true }).count(), 0);
  await click('Download .ics');
  await dialog.getByRole('alert').filter({ hasText: /Choose at least one/ }).waitFor();
  await click('Select all');
  assert.equal(await dialog.getByRole('checkbox', { checked: true }).count(), 3);
  await click('Clear selection');
  assert.equal(await dialog.getByRole('checkbox', { checked: true }).count(), 0);
  assert.deepEqual(downloads, []);
  await activity(/Café.*03:30.*America\/New_York/).check();
  await dialog.getByRole('group', { name: '2030-03-11' }).getByRole('checkbox', { name: /Picnic.*All day/ }).check();
  assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth));
  // A failed browser file allocation must leave the review intact for retry.
  await page.evaluate(() => {
    const create = URL.createObjectURL;
    URL.createObjectURL = () => {
      URL.createObjectURL = create;
      throw new Error('Private browser detail');
    };
  });
  await click('Download .ics');
  await dialog.getByRole('alert').filter({ hasText: /Could not create/ }).waitFor();
  assert.doesNotMatch(await dialog.innerText(), /Private/);
  assert.deepEqual(downloads, []);
  const first = await download();
  assert.deepEqual(first.map(item => item.summary), ['Café & museum', 'Picnic']);
  assert.equal(first[0].startDate.toString(), '2030-03-10T07:30:00Z');
  assert.equal(first[1].startDate.toString(), '2030-03-11');

  await page.reload();
  await click('Private weekend');
  await click('Export calendar');
  await activity(/Picnic/).check();
  const second = await download();
  assert.deepEqual(second.map(item => item.uid), [first[1].uid]);
  assert.equal(downloads.length, 2);
  assert.deepEqual(errors, []);
});
