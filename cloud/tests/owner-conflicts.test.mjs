import assert from 'node:assert/strict';
import test from 'node:test';
import { addExpense, addVisit, correctExpense, createTrip, updateTrip } from '../../src/domain/trips.mjs';
import { editVisit, moveVisit } from '../../src/domain/visits.mjs';
import { setup } from './helpers/owner-page.mjs';

const foreground = page => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
const comparison = page => page.getByRole('table', { name: 'Review changes' });

test('returning to an open trip detects another save and lets the owner explicitly reload', async t => {
  const { page, db, trip, url, click, writes } = await setup(t);
  await page.goto(url);
  await page.getByRole('heading', { level: 1, name: trip.title }).waitFor();
  await db.saveTrip(updateTrip(trip, { title: 'New name' }), trip.revision);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await click('Reload trip');
  await page.getByRole('heading', { level: 1, name: 'New name' }).waitFor();
  assert.equal(writes().length, 0);
});

test('foreground review preserves same-field edits, retains cloud-only fields and rechecks every base', async t => {
  const { page, db, trip, url, click, field, saved, storage, writes, errors, clear } = await setup(t);
  await page.goto(url);
  await click('Edit trip');
  const mine = 'My title <img src=x>';
  await field('Trip name').fill(mine);
  await field('Notes').fill('Local notes');
  await saved();
  const first = await db.saveTrip(updateTrip(trip, { title: 'Other title', budgetMinor: 8500 }), trip.revision);
  await foreground(page);
  const table = comparison(page);
  await table.getByText(mine, { exact: true }).waitFor();
  await table.getByText('Other title').waitFor();
  await table.getByText('85.00').waitFor();
  assert.equal(await table.locator('img').count(), 0);
  assert.equal(await table.getByText('Currency').count(), 0);
  assert.equal(await table.evaluate(n => n.scrollWidth <= n.clientWidth), true);
  assert.equal((await storage()).includes(mine), false);
  assert.equal(writes().length, 0);
  await field('Use mine for Trip name').check();
  const second = await db.saveTrip(updateTrip(first, { title: 'Third title' }), first.revision);
  await click('Reapply reviewed changes');
  await table.getByText('Third title').waitFor();
  assert.equal(await field('Use mine for Trip name').isChecked(), false);
  await field('Use mine for Trip name').check();
  await click('Reapply reviewed changes');
  await table.waitFor({ state: 'hidden' });
  await page.getByText(/Review your changes before saving/).waitFor();
  assert.equal(await field('Budget').inputValue(), '85.00');
  assert.equal(await field('Notes').inputValue(), 'Local notes');
  assert.equal(await field('Trip name').inputValue(), mine);
  assert.equal(writes().length, 0);
  const third = await db.saveTrip(updateTrip(second, { title: 'Final title' }), second.revision);
  await click('Save changes');
  await table.getByText('Final title').waitFor();
  assert.equal(writes()[0].expectedRevision, second.revision);
  assert.deepEqual(await db.loadTrip(trip.tripId), third);
  // Keep the other title this time.
  await click('Reapply reviewed changes');
  await table.waitFor({ state: 'hidden' });
  await page.getByText(/Review your changes before saving/).waitFor();
  assert.equal(await field('Trip name').inputValue(), 'Final title');
  await click('Save changes');
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  const current = await db.loadTrip(trip.tripId);
  assert.equal(current.planning.notes, 'Local notes');
  assert.equal(current.title, 'Final title');
  assert.equal(current.budgetMinor, 8500);
  assert.deepEqual(writes().map(item => item.expectedRevision), [second.revision, third.revision]);
  await clear();
  assert.deepEqual(errors, []);
});

test('a moved activity cannot be recreated by a stale edit, and reload discards only by choice', async t => {
  const { page, db, trip, url, click, field, button, clear, writes } = await setup(t);
  const original = await db.saveTrip(addVisit(trip, trip.days[0].dayId, { name: 'Square' }), trip.revision);
  await page.goto(url);
  await click('Edit activity');
  await field('Activity name').fill('Old square');
  const moved = await db.saveTrip(moveVisit(original, original.days[0].visits[0].visitId, trip.days[1].dayId), original.revision);
  await click('Save activity');
  await page.getByText(/moved, removed or completed/).waitFor();
  await page.getByText('Old square', { exact: true }).waitFor();
  assert.equal(await button('Reapply reviewed changes').count(), 0);
  await click('Discard draft and reload');
  await page.getByText('This day is open.').waitFor();
  await clear();
  assert.deepEqual(await db.loadTrip(trip.tripId), moved);
  assert.equal(writes().length, 1);
});

test('a recovered split payment keeps the latest amount, avoids stale defaults and retains its ID', async t => {
  const { page, db, trip, url, click, field, saved, writes } = await setup(t);
  const original = await db.saveTrip(addExpense(trip, trip.days[0].dayId, {
    description: 'Ride', amountMinor: 1200,
  }), trip.revision);
  const id = original.expenses[0].expenseId;
  await page.goto(url);
  await click('Edit expense');
  await field('Description').fill('Boat ride');
  await field('Split').selectOption('exact');
  await field('Share for One').fill('5');
  await field('Share for Two').fill('10');
  await saved();
  const other = await db.saveTrip(correctExpense(original, id, { amountMinor: 1500 }), original.revision);
  await page.reload();
  await click('Compare changes');
  await comparison(page).getByText('15.00').waitFor();
  await click('Reapply reviewed changes');
  assert.equal(await field('Share for One').inputValue(), '5');
  assert.equal(await field('Share for Two').inputValue(), '10');
  assert.equal(await field('Amount').inputValue(), '15.00');
  assert.equal(writes().length, 0);
  await click('Save expense');
  await page.getByText('Boat ride', { exact: true }).first().waitFor();
  const current = await db.loadTrip(trip.tripId);
  assert.deepEqual(current.expenses.map(e => [e.expenseId, e.amountMinor]), [[id, 1500]]);
  assert.deepEqual(current.expenses[0].allocations.map(a => a.amountMinor), [500, 1000]);
  assert.equal(writes()[0].expectedRevision, other.revision);
});

for (const kind of ['expense', 'activity']) {
  test('a lost ' + kind + ' creation response never offers another insertion', async t => {
    const { page, db, trip, url, click, field, button, control, writes } = await setup(t);
    await page.goto(url);
    await click('Add ' + kind);
    await field(kind === 'activity' ? 'Activity name' : 'Description').fill('Train');
    if (kind === 'expense') await field('Amount').fill('8');
    control.lostAck = true;
    await click('Save ' + kind);
    await page.getByRole('alert').filter({ hasText: /No response/ }).waitFor();
    await page.getByText(/already saved/).waitFor();
    assert.equal(await button('Reapply reviewed changes').count(), 0);
    await page.reload();
    await click('Compare changes');
    await page.getByText(/already saved/).waitFor();
    assert.equal(await button('Reapply reviewed changes').count(), 0);
    await click('Discard draft and reload');
    await page.getByText('Train', { exact: true }).first().waitFor();
    const current = await db.loadTrip(trip.tripId);
    assert.equal(current.revision, trip.revision + 1);
    assert.equal(writes().length, 1);
  });
}

test('interrupted reads and authorization or trip mismatch never reapply a preview', async t => {
  const { page, db, trip, url, click, field, button, control, writes, storage, requests } = await setup(t);
  await page.goto(url);
  await click('Edit trip');
  await field('Notes').fill('Confidential');
  await db.saveTrip(updateTrip(trip, { title: 'New title' }), trip.revision);
  await foreground(page);
  await comparison(page).waitFor();
  control.interrupt = true;
  await click('Reapply reviewed changes');
  await page.getByText(/Could not check the latest trip/).waitFor();
  control.interrupt = false;
  control.denied = true;
  await click('Check again');
  await page.getByText(/Access denied/).waitFor();
  assert.equal(await button('Reapply reviewed changes').count(), 0);
  control.denied = false;
  control.other = await db.saveTrip(createTrip({ title: 'Foreign' }));
  await click('Check again');
  await page.getByText(/Trip unavailable/).waitFor();
  assert.equal(await button('Reapply reviewed changes').count(), 0);
  assert.equal(await page.getByText('Foreign').count(), 0);
  assert.equal(writes().length, 0);
  assert.equal(JSON.stringify(requests).includes('Confidential'), false);
  assert.equal((await storage()).includes('Confidential'), false);
});

test('a changed activity must earn a new warning confirmation on reapply', async t => {
  const { page, db, trip, url, click, field, writes } = await setup(t);
  const original = await db.saveTrip(addVisit(trip, trip.days[0].dayId, {
    name: 'Tour', fixed: true, time: '08:00', durationMinutes: 20,
  }), trip.revision);
  await page.goto(url);
  await click('Edit activity');
  await field('Local time').fill('09:00');
  await field('Confirm change').check();
  const revised = editVisit(original, original.days[0].visits[0].visitId, { name: 'New tour' });
  await db.saveTrip(revised, original.revision);
  await click('Save activity');
  await comparison(page).getByText('New tour').waitFor();
  await click('Reapply reviewed changes');
  await comparison(page).waitFor({ state: 'hidden' });
  assert.equal(await field('Activity name').inputValue(), 'New tour');
  assert.equal(await field('Local time').inputValue(), '09:00');
  assert.equal(await field('Confirm change').isChecked(), false);
  assert.equal(writes().length, 1);
});

test('concurrent edits during date confirmation require fresh impact and approval', async t => {
  const { page, db, trip, url, click, field, writes } = await setup(t);
  await page.goto(url);
  await click('Edit trip');
  await field('Start date').fill('2030-09-08');
  await click('Save changes');
  const other = await db.saveTrip(updateTrip(trip, { title: 'Revised' }), trip.revision);
  await click('Apply dates');
  await comparison(page).getByText('Revised').waitFor();
  await click('Reapply reviewed changes');
  await comparison(page).waitFor({ state: 'hidden' });
  assert.equal(await field('Start date').inputValue(), '2030-09-08');
  assert.equal(await field('Trip name').inputValue(), 'Revised');
  await click('Save changes');
  await page.getByRole('heading', { name: 'Review date changes' }).waitFor();
  assert.deepEqual(await db.loadTrip(trip.tripId), other);
  await click('Apply dates');
  await page.getByText('Saved to cloud').waitFor();
  assert.deepEqual(writes().map(body => body.expectedRevision), [trip.revision, other.revision]);
});

test('a temporary foreground check failure leaves the original inputs available', async t => {
  const { page, url, click, field, control, writes } = await setup(t);
  await page.goto(url);
  await click('Edit trip');
  await field('Notes').fill('Still here');
  control.interrupt = true;
  await foreground(page);
  await page.getByText(/Could not check the latest trip/).waitFor();
  assert.ok(await field('Notes').isVisible());
  assert.equal(await field('Notes').inputValue(), 'Still here');
  control.interrupt = false;
  await click('Check again');
  await page.getByText(/Could not check the latest trip/).waitFor({ state: 'hidden' });
  await click('Save changes');
  await page.getByText('Saved to cloud').waitFor();
  assert.equal(writes().length, 1);
});

test('a foreground check preserves reviewed choices until the saved version changes', async t => {
  const { page, url, db, trip, click, field, writes } = await setup(t);
  await page.goto(url);
  await click('Edit trip');
  await field('Trip name').fill('Mine');
  await db.saveTrip(updateTrip(trip, { title: 'Changed' }), trip.revision);
  await foreground(page);
  await field('Use mine for Trip name').check();
  const read = page.waitForResponse(r => r.request().postDataJSON()?.action === 'load');
  await foreground(page);
  await (await read).finished();
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  assert.ok(await field('Use mine for Trip name').isChecked());
  assert.equal(writes().length, 0);
});

test('a removed payment choice blocks a stale selection without dropping the local input', async t => {
  const { page, url, db, trip, click, field, button, writes } = await setup(t);
  await page.goto(url);
  await click('Add expense');
  await field('Description').fill('Fuel');
  await field('Amount').fill('20');
  await field('Paid by').selectOption({ label: 'Two' });
  await db.saveTrip(updateTrip(trip, { participants: ['One'] }), trip.revision);
  await click('Save expense');
  await comparison(page).getByText('Two', { exact: true }).waitFor();
  await click('Reapply reviewed changes');
  await page.getByText(/no longer available/).waitFor();
  await comparison(page).getByText('Fuel').waitFor();
  assert.equal(await button('Save expense').count(), 0);
  assert.equal(writes().length, 1);
});

test('editing a draft after recovery does not let another open review overwrite it', async t => {
  const { page, url, db, trip, click, field, button, saved, writes } = await setup(t);
  await page.goto(url);
  await click('Edit trip');
  await field('Notes').fill('Private notes');
  await saved();
  await db.saveTrip(updateTrip(trip, { title: 'Revised' }), trip.revision);
  await page.reload();
  await click('Compare changes');
  await comparison(page).waitFor();
  assert.equal(await button('Compare changes').count(), 0);
  await click('Add activity');
  await field('Activity name').fill('Another edit');
  await click('Cancel');
  await click('Compare changes');
  await comparison(page).getByText('Private notes').waitFor();
  await click('Discard draft');
  assert.equal(await comparison(page).count(), 0);
  await foreground(page);
  assert.equal(writes().length, 0);
});

test('a payer switch cannot silently turn off repayments just enabled by the other owner', async t => {
  const { page, url, db, trip, click, field, writes } = await setup(t);
  const original = await db.saveTrip(addExpense(trip, trip.days[0].dayId, {
    description: 'Fare', amountMinor: 1200, budgetOwnerId: trip.participants[1].id,
  }), trip.revision);
  await page.goto(url);
  await click('Edit expense');
  await field('Paid by').selectOption({ label: 'Shared fund' });
  const other = await db.saveTrip(correctExpense(original, original.expenses[0].expenseId, {
    reimburse: true,
  }), original.revision);
  await click('Save expense');
  await comparison(page).getByText('Yes', { exact: true }).waitFor();
  await click('Reapply reviewed changes');
  await page.getByText(/no longer available/).waitFor();
  assert.deepEqual(await db.loadTrip(trip.tripId), other);
  await field('Use mine for Track repayments to the payer').check();
  await click('Reapply reviewed changes');
  await comparison(page).waitFor({ state: 'hidden' });
  assert.equal(await field('Track repayments to the payer').isEnabled(), false);
  assert.equal(writes().length, 1);
});

test('a payment with an uncertain outcome cannot retry during the confirmation read', async t => {
  const { page, url, click, field, button, control, writes } = await setup(t);
  await page.goto(url);
  await click('Add expense');
  await field('Description').fill('Fuel');
  await field('Amount').fill('20');
  control.lostAck = true;
  const held = Promise.withResolvers(), waiting = Promise.withResolvers();
  await page.route('**/planner/api', async route => {
    if (route.request().postDataJSON().action === 'load') {
      waiting.resolve();
      await held.promise;
    }
    return route.fallback();
  });
  try {
    await click('Save expense');
    await waiting.promise;
    assert.equal(await button('Save expense').isEnabled(), false);
  } finally { held.resolve(); }
  await page.getByText(/already saved/).waitFor();
  assert.equal(writes().length, 1);
});

test('a denied save never fetches a replacement or reveals a stale comparison', async t => {
  const { page, url, click, field, db, trip, requests } = await setup(t);
  await page.goto(url);
  await click('Edit trip');
  await field('Trip name').fill('Mine');
  await db.saveTrip(updateTrip(trip, { title: 'Other' }), trip.revision);
  await page.route('**/planner/api', route => route.request().postDataJSON().action === 'save'
    ? route.fulfill({ status: 403 }) : route.fallback());
  await click('Save changes');
  await page.getByRole('alert').filter({ hasText: /Access denied/ }).waitFor();
  await page.getByRole('button', { name: 'Check again' }).waitFor();
  assert.equal(requests.filter(r => r.action === 'load').length, 1);
  assert.equal(await comparison(page).count(), 0);
});

test('linked conflict controls name every changed field they can replace', async t => {
  const { page, url, db, trip, click, field, writes } = await setup(t);
  await page.goto(url);
  await click('Edit trip');
  await field('Currency').fill('USD');
  await db.saveTrip(updateTrip(trip, { budgetMinor: 90000 }), trip.revision);
  await click('Save changes');
  await comparison(page).getByText('900.00').waitFor();
  await page.getByRole('checkbox', { name: /Use mine.*Currency.*Budget/ }).check();
  await click('Reapply reviewed changes');
  await comparison(page).waitFor({ state: 'hidden' });
  assert.equal(await field('Currency').inputValue(), 'USD');
  assert.equal(await field('Budget').inputValue(), '');
  assert.equal(writes().length, 1);
});

test('new form values survive a stale save when encrypted tab storage is unavailable', async t => {
  const { page, url, db, trip, click, field, writes } = await setup(t);
  await page.addInitScript(() => {
    Storage.prototype.setItem = () => { throw new DOMException('Denied'); };
  });
  await page.goto(url);
  await click('Add expense');
  await field('Description').fill('Dinner');
  await field('Amount').fill('35');
  await db.saveTrip(updateTrip(trip, { title: 'Revised name' }), trip.revision);
  await click('Save expense');
  await comparison(page).getByText('Dinner').waitFor();
  await click('Reapply reviewed changes');
  await comparison(page).waitFor({ state: 'hidden' });
  assert.equal(await field('Amount').inputValue(), '35');
  await click('Save expense');
  await page.getByText('Saved to cloud').waitFor();
  const saved = await db.loadTrip(trip.tripId);
  assert.equal(saved.title, 'Revised name');
  assert.equal(saved.expenses.length, 1);
  assert.equal(saved.expenses[0].expenseId, writes()[0].trip.expenses[0].expenseId);
});
