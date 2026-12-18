import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { chromium, webkit } from 'playwright-core';
import { buildClient } from '../../scripts/build.mjs';
import { addVisit, createTrip, toBackup } from '../../src/domain/trips.mjs';
import { planner } from '../../src/i18n/planner.mjs';
import { workspace } from '../client-fixture.mjs';

const upload = input => ({ name: 'local.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(input)) });
const approval = 'I checked the title, credit and every included stop for personal details.';
const original = () => {
  let trip = createTrip({ title: 'Private name', participants: ['Private traveler'], relativeDays: 2 });
  trip = addVisit(trip, trip.days[0].dayId, { name: 'Café', location: 'Private building', note: 'Private note', city: 'Hill' });
  trip = addVisit(trip, trip.days[1].dayId, { name: 'Meet Private traveler' });
  return addVisit(trip, trip.days[1].dayId, { name: 'Skip me' });
};

for (const engine of [chromium, webkit]) {
  test('offline public template review and private import in separate sessions · ' + engine.name(), async t => {
    const { root, dist } = workspace(t);
    await buildClient(root, { withExample: true });
    const browser = await engine.launch();
    t.after(() => browser.close());
    const errors = [];
    async function open() {
      const page = await browser.newPage({ viewport: { width: 320, height: 740 }, hasTouch: true, isMobile: true });
      page.setDefaultTimeout(4500);
      page.on('pageerror', error => errors.push(error.name));
      await page.route('**/*', route => {
        if (route.request().url().startsWith('file:')) return route.continue();
        errors.push('Unexpected network request');
        return route.abort();
      });
      await page.goto(pathToFileURL(join(dist, 'index.html')).href);
      await page.locator('#library').waitFor();
      return page;
    }
    const tap = (page, name) => page.getByRole('button', { name, exact: true }).tap();
    const label = (page, name) => page.getByLabel(name, { exact: true });
    const fits = async page => assert.ok(await page.evaluate(() =>
      [document.documentElement, ...document.querySelectorAll('dialog[open]')].every(el => el.scrollWidth <= el.clientWidth + 1)));
    const page = await open();
    const source = original();
    await page.locator('#restore-file').setInputFiles(upload(toBackup(source)));
    await tap(page, 'Export template');
    const review = page.getByRole('dialog', { name: 'Export template' });
    await fits(page);
    assert.ok(!JSON.stringify(await review.locator('input').evaluateAll(inputs => inputs.map(input => input.value))).includes('Private'));
    assert.equal(await label(page, 'Public title').inputValue(), 'Saved itinerary');
    assert.equal(await label(page, 'Public credit').inputValue(), 'Anonymous');
    assert.equal(await label(page, 'Day 2 · Stop 1 · Name').inputValue(), '');
    await label(page, 'Public title').fill('Public walk');
    await label(page, 'Public credit').fill('Coast group');
    await label(page, 'Day 2 · Stop 1 · Name').fill('Clifftop');
    await label(page, 'Include day 2 · Stop 1').check();
    await label(page, 'Include day 2 · Stop 2').uncheck();
    const consent = label(page, approval);
    await consent.check();
    await label(page, 'Day 1 · Stop 1 · City').fill('Island');
    assert.equal(await consent.isChecked(), false);
    const summary = review.getByRole('region', { name: 'Included in the file' });
    assert.match(await summary.innerText(), /Island/);
    assert.doesNotMatch(await summary.innerText(), /Skip me|Private|Hill/);
    await consent.check();
    const download = page.waitForEvent('download');
    await tap(page, 'Download template');
    const bytes = readFileSync(await (await download).path());
    const exported = JSON.parse(bytes);
    assert.equal(exported.schemaVersion, 3);
    assert.equal(exported.attribution, 'Coast group');
    assert.doesNotMatch(bytes.toString(), /Private|Skip me|tripId|visitId|dayId|estimate|expense|note/);
    assert.deepEqual(exported.days.map(day => day.stops.map(item => item.name)), [['Café'], ['Clifftop']]);
    const recipient = await open();
    await recipient.locator('#language').selectOption('es');
    const file = input => recipient.locator('#template').setInputFiles(upload(input));
    const preview = recipient.locator('#preview');
    await file({ ...exported, grants: { access: true } });
    await recipient.getByRole('alert').waitFor();
    assert.ok(!await preview.isVisible());
    const literal = '<b>Coast group</b>';
    await file({ ...exported, attribution: literal });
    await preview.waitFor();
    await fits(recipient);
    assert.match(await preview.innerText(), /<b>Coast group<\/b>/);
    assert.equal(await preview.locator('b, a, img, script').count(), 0);
    await recipient.keyboard.press('Escape');
    assert.equal(await recipient.locator('#trips > *').count(), 0);
    await file(exported);
    await preview.getByText(/Coast group/).waitFor();
    await preview.getByText(planner['Only the title, day order, places, cities and meal labels are copied. Credit stays in the template.']).waitFor();
    await tap(recipient, planner['Use this template']);
    await label(recipient, planner['Start date']).fill('2032-02-28');
    await tap(recipient, planner['Create trip']);
    await recipient.getByRole('heading', { level: 1, name: 'Public walk' }).waitFor();
    await tap(recipient, planner['Edit trip']);
    await label(recipient, planner['Trip name']).fill('Edited copy');
    await tap(recipient, planner['Save changes']);
    await recipient.getByRole('heading', { level: 1, name: 'Edited copy' }).waitFor();
    const backup = async (target, label) => {
      const event = target.waitForEvent('download');
      await tap(target, label);
      return JSON.parse(readFileSync(await (await event).path())).trip;
    };
    const edited = await backup(recipient, planner['Download backup']);
    assert.notEqual(edited.tripId, source.tripId);
    assert.equal(edited.endDate, '2032-02-29');
    assert.doesNotMatch(JSON.stringify(edited), /Coast group|Private|Skip me/);
    const unchanged = await backup(page, 'Download backup');
    assert.equal(unchanged.title, source.title);
    assert.deepEqual(unchanged.days, source.days);
    assert.deepEqual(errors, []);
  });
}
