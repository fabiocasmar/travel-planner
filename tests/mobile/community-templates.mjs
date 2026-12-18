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
import { focused, treeNode } from '../accessibility.mjs';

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

for (const [engine, locale] of [[chromium, 'en'], [webkit, 'es']]) {
  test('keyboard export repairs private and blank fields in a long itinerary · ' + engine.name() + ' · ' + locale, async t => {
    const { root, dist } = workspace(t);
    await buildClient(root);
    const browser = await engine.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 320, height: 680 } });
    await page.route('**/*', route => route.request().url().startsWith('file:') ? route.continue() : route.abort());
    page.setDefaultTimeout(4800);
    const errors = [], downloads = [];
    page.on('pageerror', error => errors.push(error.name));
    page.on('request', request => { if (!request.url().startsWith('file:')) errors.push(request.method()); });
    page.on('download', download => downloads.push(download));
    await page.goto(pathToFileURL(join(dist, 'index.html')).href);
    let trip = createTrip({ title: 'Private schedule', participants: ['Traveler One'], relativeDays: 12 });
    for (const day of trip.days) trip = addVisit(trip, day.dayId, { name: 'Lookout', city: 'Bay' });
    trip = addVisit(trip, trip.days[11].dayId, { name: 'Harbor', city: 'Hill' });
    await page.locator('#library').waitFor();
    await page.locator('#restore-file').setInputFiles(upload(toBackup(trip)));
    const text = key => locale === 'en' ? key : planner[key];
    await page.locator('#language').selectOption(locale);
    const opener = page.getByRole('button', { name: text('Export template'), exact: true });
    await opener.press('Enter');
    const dialog = page.getByRole('dialog', { name: text('Export template') });
    const title = text('Public title'), credit = text('Public credit');
    const stop = key => text(key).replace('{0}', '12').replace('{1}', '2');
    const name = stop('Day {0} · Stop {1} · Name'), city = stop('Day {0} · Stop {1} · City');
    const consent = dialog.getByLabel(text(approval), { exact: true });
    const download = dialog.getByRole('button', { name: text('Download template') });
    const submit = async () => {
      if (!await consent.isChecked()) await consent.press('Space');
      await download.press('Enter');
    };
    const blank = 'Enter a public label with visible text.';
    const privacy = 'Remove contact, link or booking details before exporting.';
    const personal = 'Remove personal names or private text before exporting.';
    for (const [label, value, reason, correction] of [
      [title, '   ', blank, ' Coastal walk '], [credit, '   ', blank, ' Walking club '],
      [name, '', blank, 'Light'],
      [name, '   ', blank, 'Pier'], [name, 'Room #4', privacy, ' Pier '],
      [city, 'Traveler One', personal, '   '], [credit, 'example.invalid', privacy, 'Local club'],
      [title, 'Meet Traveler One', personal, 'Coastal walk'],
    ]) {
      const input = dialog.getByLabel(label, { exact: true });
      await input.fill(value);
      await submit();
      const alert = dialog.getByRole('alert');
      await alert.waitFor();
      const message = await alert.innerText();
      assert.ok(message.includes(label) && message.includes(text(reason)), 'Export feedback must identify the field and correction');
      assert.doesNotMatch(message, /copying|copiarla|Room|Traveler One|example[.]invalid/);
      await focused(input);
      assert.equal(await input.getAttribute('aria-invalid'), 'true');
      if (label !== city) assert.equal(await input.getAttribute('aria-required'), 'true');
      assert.equal(await input.getAttribute('aria-describedby'), await alert.getAttribute('id'));
      if (engine === chromium) assert.equal((await treeNode(page, 'textbox', label)).description, message);
      for (const node of [input, alert]) {
        assert.ok(await node.evaluate(el => {
          const bounds = el.getBoundingClientRect(), viewport = el.closest('dialog').getBoundingClientRect();
          return bounds.top >= viewport.top && bounds.bottom <= viewport.bottom;
        }), 'The field and correction must be visible together');
      }
      assert.equal(downloads.length, 0);
      await input.fill(correction);
      assert.ok(!await consent.isChecked());
      assert.equal(await input.getAttribute('aria-invalid'), null);
      assert.equal(await input.getAttribute('aria-describedby'), null);
      assert.equal(await dialog.getByRole('alert').count(), 0);
      assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
    }
    await dialog.getByLabel(name).fill('Room #4');
    await submit();
    await focused(dialog.getByLabel(name));
    await dialog.getByLabel(stop('Include day {0} · Stop {1}')).press('Space');
    assert.equal(await dialog.getByRole('alert').count(), 0);
    assert.ok(!await consent.isChecked());
    const result = page.waitForEvent('download');
    await submit();
    const bytes = readFileSync(await (await result).path(), 'utf8');
    const data = JSON.parse(bytes);
    assert.equal(downloads.length, 1);
    assert.equal(data.title, 'Coastal walk');
    assert.equal(data.attribution, 'Local club');
    assert.deepEqual(data.days[11].stops, [{ kind: 'visit', name: 'Lookout', city: 'Bay' }]);
    assert.doesNotMatch(bytes, /Private|Room|Traveler One|example[.]invalid|tripId|visitId/);
    await focused(opener);
    assert.deepEqual(errors, []);
  });
}
