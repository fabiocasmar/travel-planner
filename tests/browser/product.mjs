import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { buildClient } from '../../scripts/build.mjs';
import { addExpense, addVisit, createTrip, toBackup } from '../../src/domain/trips.mjs';
import { makeProposal } from '../../src/domain/proposals.mjs';
import { searchRecovery } from '../../src/domain/recovery.mjs';
import { configureRoute } from '../../src/domain/routes.mjs';
import { bookshop, now } from '../recovery-fixture.mjs';
import { workspace } from '../client-fixture.mjs';

async function open(t) {
  const { root, dist } = workspace(t);
  await buildClient(root);
  const browser = await chromium.launch();
  const page = await browser.newPage({ offline: true, viewport: { width: 375, height: 810 }, hasTouch: true });
  const errors = [];
  page.on('request', req => { if (!req.url().startsWith('file:')) errors.push('External request'); });
  page.on('pageerror', error => errors.push(error.name));
  t.after(async () => { await browser.close(); assert.deepEqual(errors, []); });
  page.setDefaultTimeout(5000);
  await page.clock.setFixedTime(now);
  await page.goto(pathToFileURL(join(dist, 'index.html')).href);
  await page.locator('#library').waitFor();

  const click = name => page.getByRole('button', { name, exact: true }).click();
  const upload = (selector, data) => page.locator(selector).setInputFiles({
    name: 'input.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data)),
  });
  const restore = async trip => {
    await upload('#restore-file', toBackup(trip));
    await page.locator('select[name=day]').waitFor();
  };
  const download = async name => {
    const pending = page.waitForEvent('download');
    await click(name);
    return JSON.parse(readFileSync(await (await pending).path(), 'utf8'));
  };
  const route = async (offset, ids) => {
    await page.locator('select[name=day]').selectOption(String(offset));
    for (const selector of ['svg g[data-visit-id]', 'li[data-visit-id]']) {
      const actual = await page.locator('#workspace ' + selector).evaluateAll(nodes => nodes.map(node => node.dataset.visitId));
      assert.deepEqual(actual, ids);
    }
  };
  return { page, click, upload, restore, download, route };
}

function paidTrip(title, date, currency, travelers, budgetMinor, paidMinor) {
  let trip = createTrip({
    title, startDate: date, endDate: date, currency, budgetMinor, participants: Array(travelers).fill(''),
  });
  const dayId = trip.days[0].dayId;
  for (const name of ['Market', 'Lunch']) {
    trip = addVisit(trip, dayId, { name, estimateMinor: 0, mode: 'walking', durationMinutes: 15 });
  }
  const [a, b] = trip.days[0].visits;
  trip = configureRoute(trip, {
    legs: [{ dayId, fromId: a.visitId, toId: b.visitId, mode: 'walking', minutes: 5, estimateMinor: 0 }],
  });
  return addExpense(trip, dayId, { description: 'Lunch', amountMinor: paidMinor });
}

test('the same two stop names keep independent dates, map identities and balances across trips', async t => {
  const { page, click, restore, download, route } = await open(t);
  const solo = paidTrip('Solo', '2035-02-02', 'EUR', 1, 10000, 1234);
  const group = paidTrip('Group', '2036-08-15', 'JPY', 4, 20000, 2800);
  await restore(solo);
  await click('My trips');
  await page.locator('#library').waitFor();
  await restore(group);
  await page.reload();
  for (const [trip, remaining, displayed] of [[solo, 8766, /EUR\s*87\.66/], [group, 17200, /JPY\s*17,200/]]) {
    await click(trip.title);
    await route(0, trip.days[0].visits.map(v => v.visitId));
    const summary = await page.locator('.summary').innerText();
    assert.ok(summary.includes(trip.startDate));
    assert.ok(summary.includes(trip.participants.length + ' traveler'));
    assert.match(await page.locator('li').filter({ hasText: 'Current balance' }).innerText(), displayed);
    const totals = await download('Export forecast');
    assert.equal(totals.currency, trip.currency);
    assert.equal(totals.remainingMinor, remaining);
    await click('My trips');
    await page.locator('#library').waitFor();
  }
});

test('aborted recovery stays pending, retry commits once and undo after reload keeps newer facts and expenses', async t => {
  const { page, click, upload, restore, download, route } = await open(t);
  const { trip, second, hall, book, museum } = bookshop();
  await restore(trip);
  const [candidate] = searchRecovery(trip, book, { now }).verified;
  const proposal = makeProposal(trip, [{ type: 'recoverVisit', candidate }], 'find-slot');
  const submit = () => upload('#proposal-file', proposal);
  const backup = async () => (await download('Download backup')).trip;
  const totals = async expected => {
    const report = await download('Export forecast');
    assert.deepEqual(report.days.map(day => day.forecastMinor), expected);
    assert.equal(report.forecastMinor, expected.reduce((a, b) => a + b, 0));
  };
  const reopen = async () => {
    await page.reload();
    await click(trip.title);
    await page.locator('select[name=day]').waitFor();
  };

  await submit();
  await click('Decline');
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  assert.deepEqual((await backup()).days, trip.days);
  await submit();
  // Abort one real write after IndexedDB accepts the row but before commit.
  // This runs inside a fresh, offline browser context, never in the client.
  await page.evaluate(() => {
    const original = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      const request = original.apply(this, args);
      if (this.name === 'trips') {
        IDBObjectStore.prototype.put = original;
        request.addEventListener('success', () => this.transaction.abort(), { once: true });
      }
      return request;
    };
  });
  await click('Approve changes');
  await page.getByRole('dialog').getByRole('alert').waitFor();
  await reopen();
  const failed = await backup();
  assert.equal(failed.routeRevision, trip.routeRevision);
  assert.deepEqual(failed.pendingVisits, trip.pendingVisits);
  assert.equal(failed.proposalReceipts, undefined);
  await route(1, [museum]);
  await route(2, [hall]);
  await totals([0, 300, 300]);

  await submit();
  await click('Approve changes');
  await page.getByRole('button', { name: 'Undo approved change' }).waitFor();
  await route(1, [book, museum]);
  await totals([0, 2600, 300]);
  await submit();
  await page.getByRole('dialog', { name: 'Already applied' }).waitFor();
  await page.keyboard.press('Escape');
  const applied = await backup();
  assert.equal(applied.routeRevision, trip.routeRevision + 1);
  assert.equal(applied.proposalReceipts.length, 1);
  assert.deepEqual(applied.pendingVisits, []);

  await click('Add expense');
  await page.getByLabel('Description', { exact: true }).fill('Postcards');
  await page.getByLabel('Amount', { exact: true }).fill('4.25');
  await click('Save expense');
  await page.getByText('Postcards', { exact: true }).first().waitFor();
  await route(2, [hall]);
  await click('Done today');
  await page.getByLabel('Actual date').fill(second.date);
  await page.getByLabel('Visit note').fill('Arrived early');
  await click('Confirm visit');
  await page.getByText(/Arrived early/).first().waitFor();
  await reopen();
  await route(2, []);
  await totals([0, 3025, 0]);
  await click('Undo approved change');
  await click('Undo approval');
  await page.getByRole('button', { name: 'Where else does it fit?' }).waitFor();
  await route(1, [museum]);
  await route(2, []);
  await totals([0, 725, 0]);
  const undone = await backup();
  assert.equal(undone.routeRevision, trip.routeRevision + 2);
  assert.deepEqual(undone.pendingVisits.map(v => v.visitId), [book]);
  assert.deepEqual(undone.visitFacts.map(f => [f.visitId, f.actualDate, f.note]), [[hall, second.date, 'Arrived early']]);
  assert.deepEqual(undone.expenses.map(e => [e.dayId, e.amountMinor]), [[second.dayId, 425]]);
});
