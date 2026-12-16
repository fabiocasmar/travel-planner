import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { buildClient } from '../../scripts/build.mjs';
import { copyTemplate } from '../../src/domain/copy-template.mjs';
import { stopRules } from '../../src/domain/routes.mjs';
import { validateTemplate } from '../../src/domain/template.mjs';
import { fromBackup } from '../../src/domain/trips.mjs';
import { upcomingVisits } from '../../src/domain/visits.mjs';
import { workspace } from '../client-fixture.mjs';

// Only this optional suite reads destination content. Product tests supply their own fixtures.
const example = new URL('../../examples/new-york/template.json', import.meta.url);
const template = JSON.parse(readFileSync(example, 'utf8'));

function checkCopy(trip) {
  assert.equal(trip.currency, 'USD');
  assert.equal(trip.endDate, '2031-01-02');
  assert.deepEqual(trip.expenses, []);
  assert.deepEqual(trip.days.map(day => day.visits.reduce((sum, visit) => sum + visit.estimateMinor, 0)),
    [9200, 3800, 5200]);
  for (const day of trip.days) {
    const upcoming = upcomingVisits(trip, day);
    assert.deepEqual(upcoming.map(v => v.name), template.days[day.offset].stops.map(s => s.name));
    assert.equal(upcoming.filter(visit => stopRules(trip, visit.visitId).meal).length, 1);
  }
}

test('the optional example matches the published three-day itinerary and fictional estimates', () => {
  assert.deepEqual(validateTemplate(template).days.map(d => d.stops.length), [4, 3, 3]);
  checkCopy(copyTemplate(template, { startDate: '2030-12-31' }));
});

test('the example is loaded only on request and copied as an independent trip', async t => {
  const { root, dist, putExample } = workspace(t);
  putExample(template);
  assert.equal(await buildClient(root, { withExample: true }), true);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ offline: true, viewport: { width: 375, height: 812 } });
  const requests = [];
  page.on('request', req => requests.push(new URL(req.url())));
  page.setDefaultTimeout(5000);
  await page.goto(pathToFileURL(join(dist, 'index.html')).href);
  const click = name => page.getByRole('button', { name, exact: true }).click();
  await page.getByText('No trips yet', { exact: true }).waitFor();
  assert.ok(!requests.some(url => url.pathname.endsWith('/example.js')));
  await click('Save an idea');
  await page.getByLabel('Trip name').fill('Existing plan');
  await click('Save idea');
  const snapshot = async () => {
    const pending = page.waitForEvent('download');
    await click('Download backup');
    return JSON.parse(readFileSync(await (await pending).path(), 'utf8'));
  };
  const original = await snapshot();
  await click('My trips');
  await click('View New York example');
  await click('Use this template');
  const form = page.getByRole('dialog', { name: 'Copy itinerary' });
  await form.getByLabel('Start date').fill('2030-12-31');
  await click('Create trip');
  const download = page.waitForEvent('download');
  await click('Download backup');
  const saved = JSON.parse(readFileSync(await (await download).path(), 'utf8'));
  checkCopy(fromBackup(saved));
  assert.notEqual(original.trip.tripId, saved.trip.tripId);
  await click('Delete trip');
  await click('Confirm deletion');
  await page.locator('#library').waitFor();
  assert.equal(await page.locator('#trips > li').count(), 1);
  await click('Existing plan');
  assert.deepEqual(await snapshot(), original);
  assert.equal(requests.filter(url => url.pathname.endsWith('/example.js')).length, 1);
  assert.ok(requests.every(url => url.protocol === 'file:'));
});
