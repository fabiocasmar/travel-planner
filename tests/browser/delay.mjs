import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { buildClient } from '../../scripts/build.mjs';
import { toBackup } from '../../src/domain/trips.mjs';
import { workspace } from '../client-fixture.mjs';
import { gallery, now } from '../delay-fixture.mjs';

test('mobile delay comparison keeps one departure, declines safely and approves two days offline with undo', async t => {
  const { root, dist } = workspace(t);
  await buildClient(root);
  const { trip, dinner, lookout, book, museum } = gallery();
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ offline: true, hasTouch: true, viewport: { width: 360, height: 800 } });
  const errors = [];
  page.on('request', req => { if (!req.url().startsWith('file:')) errors.push('Unexpected network request'); });
  page.on('pageerror', e => errors.push(e.message));
  page.setDefaultTimeout(4000);
  await page.clock.setFixedTime(now);
  await page.goto(pathToFileURL(join(dist, 'index.html')).href);
  await page.locator('#restore-file').setInputFiles({
    name: 'trip.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(toBackup(trip))),
  });
  const tap = name => page.getByRole('button', { name, exact: true }).tap();
  const saved = async () => {
    const download = page.waitForEvent('download');
    await tap('Download backup');
    return JSON.parse(readFileSync(await (await download).path(), 'utf8')).trip;
  };
  await page.locator('select[name=day]').waitFor();
  const initial = await saved();
  const dialog = page.getByRole('dialog', { name: 'Compare after a delay' });
  const review = page.getByRole('dialog', { name: 'Review changes' });
  const open = () => tap('Compare after a delay');
  const compare = async () => {
    await open();
    await dialog.getByText(/Start at 18:10/).waitFor();
    assert.equal(await dialog.getByLabel('Local time').inputValue(), '17:20');
    assert.equal(await dialog.getByLabel('Delay (min)').inputValue(), '50');
  };

  await open();
  await dialog.getByLabel('Delay (min)').fill('50');
  await dialog.getByLabel('Goal').selectOption('walk');
  const text = await dialog.innerText();
  for (const expected of ['Start at 18:10', '70 min available', '85 min', '15 min late',
    '60 min left', '19:10', '10 min left', '18:20', '35 min walking', '25 min visiting', '0 min rest']) {
    assert.ok(text.includes(expected), expected + ' missing');
  }
  assert.doesNotMatch(text, /Private table/);
  assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth));
  await dialog.getByLabel('Goal').selectOption('keep');
  assert.match(await dialog.innerText(), /Start at 18:10/);
  await tap('Close');
  await compare();
  await dialog.getByLabel('Local time').fill('19:05');
  assert.match(await dialog.innerText(), /No verified route/);
  assert.equal(await dialog.getByRole('button', { name: /^Review / }).count(), 0);
  await dialog.getByLabel('Local time').fill('17:20');
  await tap('Review Keep one more stop');
  await review.waitFor();
  await tap('Decline');
  await review.waitFor({ state: 'detached' });
  await tap('Close');
  assert.deepEqual(await saved(), initial);
  await page.locator('select[name=day]').selectOption('1');
  await page.locator('select[name=day]').selectOption('0');

  await compare();
  const reschedule = dialog.getByLabel('Optional move · Walk less');
  assert.match(await reschedule.innerText(), /Bookshop.*Day 2.*09:53/);
  await reschedule.selectOption({ index: 1 });
  await tap('Review Walk less');
  await review.waitFor();
  const summary = await review.innerText();
  assert.match(summary, /18:10/);
  assert.match(summary, /Pending.*Lookout/);
  assert.match(summary, /Day 2/);
  assert.match(summary, /6\.00/);
  assert.doesNotMatch(summary, /Private table/);
  await tap('Approve changes');
  await dialog.waitFor({ state: 'detached' });
  await page.reload();
  await tap(trip.title);
  const applied = await saved();
  assert.deepEqual(applied.days[0].visits.slice(1).map(v => v.visitId), [dinner]);
  assert.deepEqual(applied.days[1].visits.map(v => v.visitId), [book, museum]);
  assert.deepEqual(applied.pendingVisits.map(v => v.visitId), [lookout]);
  assert.equal(applied.routeRevision, initial.routeRevision + 1);
  assert.deepEqual(applied.expenses, initial.expenses);
  assert.deepEqual(applied.reservations, initial.reservations);
  await tap('Undo approved change');
  await tap('Undo approval');
  await page.getByRole('button', { name: 'Undo approval', exact: true }).waitFor({ state: 'detached' });
  const undone = await saved();
  assert.deepEqual(undone.days, initial.days);
  assert.deepEqual(undone.routeData, initial.routeData);
  assert.equal(undone.routeRevision, initial.routeRevision + 2);
  assert.deepEqual(errors, []);
});
