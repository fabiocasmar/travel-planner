import assert from 'node:assert/strict';
import test from 'node:test';
import { webkit } from 'playwright-core';
import { addExpense, addVisit, correctExpense, createTrip, updateTrip } from '../../src/domain/trips.mjs';
import { editVisit, moveVisit, undoRoute } from '../../src/domain/visits.mjs';
import { origin, setup } from './helpers/owner-page.mjs';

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
  assert.equal(await comparison(page).locator('tbody').count(), 1);
  assert.equal(await comparison(page).locator('tbody th').first().innerText().then(text => text.split('Originally')[0].trim()), 'Activity name');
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
  await field('Notes').evaluate(node => node.setSelectionRange(2, 6));
  const selection = () => field('Notes').evaluate(node => [document.activeElement === node, node.selectionStart, node.selectionEnd]);
  assert.deepEqual(await selection(), [true, 2, 6]);
  control.interrupt = true;
  await foreground(page);
  await page.getByText(/Could not check the latest trip/).waitFor();
  assert.ok(await field('Notes').isVisible());
  assert.equal(await field('Notes').inputValue(), 'Still here');
  assert.deepEqual(await selection(), [true, 2, 6]);
  assert.ok(await page.getByRole('button', { name: 'Save changes' }).isVisible());
  const second = page.waitForEvent('requestfailed', req => req.postDataJSON()?.action === 'load');
  await foreground(page);
  await second;
  assert.deepEqual(await selection(), [true, 2, 6]);
  assert.equal(await page.getByText(/Could not check the latest trip/).count(), 1);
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

test('Add dates keeps the reviewed copy when both the insert response and fallback read fail', async t => {
  const { page, url, db, click, field, button, control, writes, errors } = await setup(t);
  const idea = await db.saveTrip(createTrip({ title: 'Weekend idea', relativeDays: 2 }));
  await page.goto(url.split('#')[0] + '#trip=' + idea.tripId);
  await click('Add dates');
  await field('Start date').fill('2032-07-01');
  await click('Create dated trip');
  control.lostAck = control.interrupt = true;
  await click('Apply dates');
  await page.getByRole('alert').filter({ hasText: /No response/ }).waitFor();
  assert.equal(writes().length, 1);
  const inserted = await db.loadTrip(writes()[0].trip.tripId);
  assert.equal(inserted.startDate, '2032-07-01');
  assert.equal(await button('Apply dates').isVisible(), true);
  control.lostAck = control.interrupt = false;
  await click('Apply dates');
  await page.getByRole('dialog').first().waitFor({ state: 'hidden' });
  assert.deepEqual(writes()[1], writes()[0]);
  assert.equal(writes().length, 2);
  assert.deepEqual(await db.loadTrip(idea.tripId), idea);
  assert.deepEqual(await db.loadTrip(inserted.tripId), inserted);
  assert.equal((await db.listTrips()).filter(entry => entry.title === idea.title && entry.startDate).length, 1);
  assert.deepEqual(errors, []);
});

test('returning to the foreground cannot unlock an unconfirmed payment while a read is pending', async t => {
  const { page, url, click, field, control, writes } = await setup(t);
  await page.goto(url);
  await click('Add expense');
  await field('Description').fill('Boat fare');
  await field('Amount').fill('11');
  control.lostAck = true;
  const first = Promise.withResolvers(), later = Promise.withResolvers();
  let reads = 0;
  await page.route('**/planner/api', async route => {
    if (route.request().postDataJSON().action === 'load') {
      await (++reads === 1 ? first.promise : later.promise);
    }
    await route.fallback();
  });
  const isLoad = req => req.postDataJSON()?.action === 'load';
  const pending = page.waitForRequest(isLoad);
  const checked = page.waitForResponse(r => isLoad(r.request()));
  const submit = page.locator('dialog[open] button[type=submit]');
  try {
    await click('Save expense');
    await pending;
    assert.ok(await submit.isDisabled());
    await foreground(page);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    first.resolve();
    await (await checked).finished();
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    assert.ok(await submit.isDisabled() || !await submit.isVisible());
    assert.equal(writes().length, 1);
  } finally {
    first.resolve();
    later.resolve();
  }
  await page.getByText(/already saved/).waitFor();
  assert.equal(writes().length, 1);
});

const copyOfInput = page => page.getByRole('textbox', { name: 'Your unsaved input', exact: true });

test('a denied save leaves only changed input available for manual copy, even if the next check is offline', async t => {
  const { page, url, trip, db, field, click, button, control, storage } = await setup(t);
  const privateTrip = await db.saveTrip(updateTrip(trip, {
    title: 'Stored title', destinations: ['Stored destination'], participants: ['Private traveler'],
  }), trip.revision);
  await page.goto(url);
  await click('Edit trip');
  await field('Notes').fill('Text I typed\n<mark>keep</mark>');
  await field('Budget').fill('55');
  await page.route('**/planner/api', route => route.request().postDataJSON().action === 'save'
    ? route.fulfill({ status: 403 }) : route.fallback());
  await click('Save changes');
  await button('Check again').waitFor();
  const copy = copyOfInput(page);
  assert.ok(await copy.isVisible());
  assert.ok(await copy.evaluate(node => node.readOnly && !node.disabled));
  assert.match(await copy.inputValue(), /Text I typed\n<mark>keep<\/mark>/);
  assert.match(await copy.inputValue(), /55/);
  assert.doesNotMatch(await copy.inputValue(), /Stored|Private traveler/);
  assert.doesNotMatch(await page.locator('body').innerText(), /Stored|Private traveler/);
  assert.equal(await button('Save changes').count(), 0);
  assert.equal(await comparison(page).count(), 0);
  assert.equal((await storage()).includes('Text I typed'), false);
  control.interrupt = true;
  await click('Check again');
  await page.getByText(/Could not check the latest trip/).waitFor();
  assert.ok(await copy.isVisible());
  assert.equal(await field('Travelers').isVisible(), false);
  control.interrupt = false;
  await click('Check again');
  await button('Save changes').waitFor();
  assert.equal(await copy.count(), 0);
  assert.equal(await field('Notes').inputValue(), 'Text I typed\n<mark>keep</mark>');
  await click('Cancel');
  await page.getByRole('heading', { name: privateTrip.title, level: 1 }).waitFor();
});

test('cross-trip and older reads expose no saved values or account-specific labels in the unsaved copy', async t => {
  const { page, url, trip, db, field, click, button, control, writes } = await setup(t);
  const current = await db.saveTrip(updateTrip(trip, { title: 'Private trip', participants: ['Aria', 'Bea'] }), trip.revision);
  await page.goto(url);
  await click('Add expense');
  await field('Description').fill('Train fare');
  await field('Amount').fill('12');
  await field('Paid by').selectOption({ label: 'Bea' });
  await field('Split').selectOption('exact');
  await field('Share for Aria').fill('4.25');
  await field('Share for Bea').fill('7.75');
  control.other = await db.saveTrip(createTrip({ title: 'Other trip' }));
  await foreground(page);
  await page.getByText(/Trip unavailable/).waitFor();
  const copy = copyOfInput(page);
  assert.ok(await copy.isVisible());
  const text = await copy.inputValue();
  assert.match(text, /Train fare/);
  assert.match(text, /4\.25/);
  assert.match(text, /7\.75/);
  assert.doesNotMatch(text, /Aria|Bea|Private trip|Other trip|2030-/);
  assert.doesNotMatch(await page.locator('body').innerText(), /Aria|Bea|Private trip|Other trip|EUR/);
  for (const { id } of current.participants) assert.equal(text.includes(id), false);
  control.other = trip;
  const checked = page.waitForResponse(r => r.request().postDataJSON()?.action === 'load');
  await click('Check again');
  await (await checked).finished();
  assert.equal(await copy.inputValue(), text);
  assert.equal(await button('Save expense').count(), 0);
  assert.equal(await button('Reapply reviewed changes').count(), 0);
  assert.equal(writes().length, 0);
});

test('a denied check on a stored draft hides the previously opened full review', async t => {
  const { page, url, db, trip, click, field, saved, button, control } = await setup(t);
  await page.goto(url);
  await click('Edit trip');
  await field('Notes').fill('Keep just this input');
  await saved();
  await db.saveTrip(updateTrip(trip, { title: 'Shared replacement' }), trip.revision);
  await page.reload();
  await page.getByText('Review draft').click();
  await page.getByText(/Trip name · Harbor/).waitFor();
  control.denied = true;
  await click('Compare changes');
  await button('Check again').waitFor();
  assert.ok(await copyOfInput(page).isVisible());
  assert.match(await copyOfInput(page).inputValue(), /Keep just this input/);
  assert.doesNotMatch(await page.locator('body').innerText(), /Harbor|Shared replacement|One, Two/);
  assert.equal(await comparison(page).count(), 0);
  await click('Discard draft');
  assert.equal(await copyOfInput(page).count(), 0);
  assert.doesNotMatch(await page.locator('body').innerText(), /Harbor|Shared replacement/);
});


test('a response older than the last review cannot reopen or reveal an earlier saved version', async t => {
  const { page, url, trip, db, field, click, control, button, writes } = await setup(t);
  await page.goto(url);
  await click('Edit trip');
  await field('Notes').fill('Typed here');
  const earlier = await db.saveTrip(updateTrip(trip, { title: 'Private earlier' }), trip.revision);
  await db.saveTrip(updateTrip(earlier, { title: 'Private latest' }), earlier.revision);
  await foreground(page);
  await comparison(page).getByText('Private latest').waitFor();
  control.other = earlier;
  await click('Reapply reviewed changes');
  await page.getByText(/Trip unavailable/).waitFor();
  assert.match(await copyOfInput(page).inputValue(), /Typed here/);
  assert.doesNotMatch(await page.locator('body').innerText(), /Private earlier|Private latest/);
  assert.equal(await button('Reapply reviewed changes').count(), 0);
  control.other = undefined;
  await click('Check again');
  await comparison(page).getByText('Private latest').waitFor();
  assert.equal(writes().length, 0);
});

test('renamed payer, moved planned activity and corrected deposit keep their selected IDs after review', async t => {
  const { page, db, trip, url, click, field, writes, errors } = await setup(t);
  const [day, later] = trip.days;
  let plan = addVisit(trip, day.dayId, { name: 'Boat' });
  const { visitId } = plan.days[0].visits[0];
  plan = addExpense(plan, day.dayId, { description: 'Advance', amountMinor: 500, isDeposit: true });
  const depositId = plan.expenses[0].expenseId;
  const original = await db.saveTrip(addExpense(plan, day.dayId, {
    description: 'Balance', amountMinor: 1200,
  }), trip.revision);
  const { expenseId } = original.expenses[1];
  const payerId = original.participants[1].id;
  await page.goto(url);
  await page.getByRole('button', { name: 'Edit expense', exact: true }).nth(1).click();
  assert.equal(await field('Description').inputValue(), 'Balance');
  await field('Paid by').selectOption(payerId);
  const select = name => page.getByRole('combobox', { name, exact: true });
  await select('Planned item').selectOption(visitId);
  await select('Apply deposit').selectOption(depositId);
  let other = updateTrip(original, { participants: ['One', 'Renamed traveler'] });
  other = moveVisit(other, visitId, later.dayId);
  other = correctExpense(other, depositId, { description: 'Corrected advance', amountMinor: 650 });
  const latest = await db.saveTrip(other, original.revision);
  await click('Save expense');
  await comparison(page).getByText('Two', { exact: true }).waitFor();
  await click('Reapply reviewed changes');
  await page.getByText(/Review your changes before saving/).waitFor();
  assert.equal(await field('Paid by').inputValue(), payerId);
  assert.equal(await field('Paid by').locator('option:checked').innerText(), 'Renamed traveler');
  assert.equal(await select('Planned item').inputValue(), visitId);
  assert.match(await select('Planned item').locator('option:checked').innerText(), /Day 2 · Boat/);
  assert.equal(await select('Apply deposit').inputValue(), depositId);
  assert.match(await select('Apply deposit').locator('option:checked').innerText(), /Corrected advance.*6\.50/);
  assert.equal(writes().length, 1);
  await click('Save expense');
  await page.getByText('Saved to cloud').waitFor();
  const current = await db.loadTrip(trip.tripId);
  assert.equal(current.revision, latest.revision + 1);
  assert.equal(current.expenses.length, 2);
  const saved = current.expenses.find(row => row.expenseId === expenseId);
  assert.equal(saved.plannedItemId, visitId);
  assert.equal(saved.payerId, payerId);
  assert.equal(saved.depositId, depositId);
  assert.deepEqual(errors, []);
});

test('a replacement activity with the same name cannot receive a stale planned payment', async t => {
  const { page, db, trip, url, click, field, writes } = await setup(t);
  const original = await db.saveTrip(addVisit(trip, trip.days[0].dayId, { name: 'Boat' }), trip.revision);
  await page.goto(url);
  await click('Add expense');
  await field('Description').fill('Fare');
  await field('Amount').fill('12');
  await page.getByRole('combobox', { name: 'Planned item' }).selectOption(original.days[0].visits[0].visitId);
  const replacement = addVisit(trip, trip.days[0].dayId, { name: 'Boat' });
  await db.saveTrip({ ...replacement, revision: original.revision }, original.revision);
  await foreground(page);
  await click('Reapply reviewed changes');
  await page.getByText(/no longer available/).waitFor();
  assert.equal(writes().length, 0);
  assert.equal(await page.getByRole('button', { name: 'Save expense' }).count(), 0);
});

for (const action of ['Reapply reviewed changes', 'Discard draft and reload', 'Check again', 'Reload trip']) {
  test('foreground events preserve the pending owner action ' + action, async t => {
    const { page, url, db, trip, click, field, button, control, writes, clear } = await setup(t);
    await page.goto(url);
    await field('Trip day').selectOption('1');
    if (action !== 'Reload trip') {
      await click('Edit trip');
      await field('Notes').fill('Keep this edit');
    }
    await db.saveTrip(updateTrip(trip, { title: 'Changed title' }), trip.revision);
    if (action === 'Check again') control.interrupt = true;
    await foreground(page);
    await button(action).waitFor();
    control.interrupt = false;
    const pending = Promise.withResolvers(), release = Promise.withResolvers();
    let loads = 0;
    await page.route('**/planner/api', async route => {
      if (route.request().postDataJSON().action === 'load') {
        loads++;
        pending.resolve();
        await release.promise;
      }
      return route.fallback();
    });
    try {
      await click(action);
      await pending.promise;
      await foreground(page);
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    } finally { release.resolve(); }
    if (action === 'Check again') {
      await comparison(page).getByText('Keep this edit').waitFor();
      assert.equal(loads, 1);
      await click('Discard draft and reload');
    } else if (action === 'Reapply reviewed changes') {
      await page.getByText(/Review your changes before saving/).waitFor();
      assert.equal(await field('Notes').inputValue(), 'Keep this edit');
      assert.equal(loads, 1);
      await click('Cancel');
    } else {
      await page.getByRole('heading', { level: 1, name: 'Changed title' }).waitFor();
      assert.equal(loads, 1);
    }
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
    assert.equal(await field('Trip day').inputValue(), '1');
    await clear();
    assert.equal(writes().length, 0);
  });
}

test('reapplying a trip edit preserves the chosen day after saving and clamps it if the trip shrinks', async t => {
  const { page, url, db, trip, click, field } = await setup(t);
  const original = await db.saveTrip(updateTrip(trip, { endDate: '2030-09-11' }), trip.revision);
  await page.goto(url);
  await field('Trip day').selectOption('2');
  await click('Edit trip');
  await field('Notes').fill('Day three notes');
  await db.saveTrip(updateTrip(original, { title: 'Updated' }), original.revision);
  await click('Save changes');
  await click('Reapply reviewed changes');
  await page.getByText(/Review your changes before saving/).waitFor();
  assert.equal(await page.locator('#workspace .picker select').inputValue(), '2');
  await click('Save changes');
  await page.getByText('Saved to cloud').waitFor();
  assert.equal(await field('Trip day').inputValue(), '2');
  const saved = await db.loadTrip(trip.tripId);
  await db.saveTrip(updateTrip(saved, { endDate: '2030-09-10', title: 'Shorter' }), saved.revision);
  await foreground(page);
  await click('Reload trip');
  await page.getByRole('heading', { name: 'Shorter', level: 1 }).waitFor();
  assert.equal(await field('Trip day').inputValue(), '1');
});

for (const [action, failure] of [['Personal budgets', 'denied'], ['Done today', 'mismatch'], ['Postpone', 'older']]) {
  test(action + ' closes when a foreground read is ' + failure, async t => {
    const { page, db, trip, url, click, button, control, writes, errors } = await setup(t);
    await db.saveTrip(addVisit(trip, trip.days[0].dayId, { name: 'Private place' }), trip.revision);
    await page.goto(url);
    await click(action);
    await page.getByRole('dialog').waitFor();
    if (failure === 'denied') control.denied = true;
    else control.other = failure === 'older' ? trip : createTrip({ title: 'Other trip' });
    await foreground(page);
    await page.locator('main.access-restricted').waitFor();
    assert.equal(await page.locator('dialog[open]').count(), 0);
    assert.doesNotMatch(await page.locator('body').innerText(), /Harbor|Private place|Other trip|Budget for One/);
    assert.ok(await button('Reopen planner').isVisible());
    control.denied = false;
    control.other = undefined;
    await click('Check again');
    await button(action).waitFor();
    assert.equal(writes().length, 0);
    assert.deepEqual(errors, []);
  });
}

test('denial during nested date confirmation hides the comparison and leaves only typed draft values', async t => {
  const { page, trip, db, url, field, click, control, button, writes, errors } = await setup(t);
  await db.saveTrip(addVisit(trip, trip.days[0].dayId, {
    name: 'Private tour', time: '10:00', durationMinutes: 15, fixed: true,
  }), trip.revision);
  await page.goto(url);
  await click('Edit trip');
  await field('Notes').fill('Local plan');
  await field('Start date').fill('2030-09-08');
  await click('Save changes');
  await page.getByRole('dialog', { name: 'Review date changes' }).waitFor();
  assert.equal(await page.locator('dialog[open]').count(), 2);
  control.denied = true;
  await foreground(page);
  await button('Check again').waitFor();
  assert.equal(await page.locator('dialog[open]').count(), 1);
  assert.equal(await button('Apply dates').count(), 0);
  assert.match(await copyOfInput(page).inputValue(), /Local plan/);
  assert.doesNotMatch(await page.locator('body').innerText(), /Private tour|Harbor|One, Two/);
  control.denied = false;
  await click('Check again');
  await button('Save changes').waitFor();
  assert.equal(await field('Notes').inputValue(), 'Local plan');
  await click('Save changes');
  await button('Apply dates').waitFor();
  assert.equal(writes().length, 0);
  assert.deepEqual(errors, []);
});

test('date review stays open at the same revision and yields to a newer foreground version before applying', async t => {
  const { page, db, trip, url, click, field, button, writes, control } = await setup(t);
  await page.goto(url);
  await click('Edit trip');
  await field('Start date').fill('2030-09-08');
  await click('Save changes');
  await button('Apply dates').waitFor();
  control.interrupt = true;
  const failed = page.waitForEvent('requestfailed', req => req.postDataJSON()?.action === 'load');
  await foreground(page);
  await failed;
  await page.locator('[data-date-review] [role=status]').filter({ hasText: 'Could not check' }).waitFor({ timeout: 2000 });
  assert.ok(await button('Apply dates').isVisible());
  assert.equal(writes().length, 0);
  control.interrupt = false;
  const checked = page.waitForResponse(r => r.request().postDataJSON()?.action === 'load');
  await foreground(page);
  await (await checked).finished();
  await page.locator('[data-date-review] [role=status]').filter({ hasText: 'Could not check' }).waitFor({ state: 'hidden' });
  assert.ok(await button('Apply dates').isVisible());
  await db.saveTrip(updateTrip(trip, { title: 'Latest' }), trip.revision);
  await foreground(page);
  await comparison(page).getByText('Latest').waitFor();
  assert.equal(await button('Apply dates').count(), 0);
  await click('Reapply reviewed changes');
  await page.getByText(/Review your changes before saving/).waitFor();
  assert.equal(await field('Start date').inputValue(), '2030-09-08');
  await click('Save changes');
  await button('Apply dates').waitFor();
  assert.equal(writes().length, 0);
});

for (const exit of ['Cancel', 'Escape']) {
  test(exit + ' cannot close an expense during a pending confirmation read after a lost save response', async t => {
    const { page, db, url, trip, click, field, button, control, writes, saved, clear } = await setup(t);
    await page.goto(url);
    await click('Add expense');
    await field('Description').fill('Boat transfer');
    await field('Amount').fill('11');
    await saved();
    control.lostAck = true;
    const waiting = Promise.withResolvers(), release = Promise.withResolvers();
    await page.route('**/planner/api', async route => {
      if (route.request().postDataJSON().action === 'load') {
        waiting.resolve();
        await release.promise;
      }
      return route.fallback();
    });
    try {
      await click('Save expense');
      await waiting.promise;
      if (exit === 'Escape') await page.keyboard.press('Escape');
      else await button('Cancel').evaluate(button => button.click());
      assert.equal(await page.locator('dialog[open]').count(), 1);
      assert.ok(await button('Cancel').isDisabled());
      assert.ok(await button('Save expense').isDisabled());
      assert.ok(await page.evaluate(() => sessionStorage.length > 0));
    } finally { release.resolve(); }
    await page.getByText(/already saved/).waitFor();
    assert.equal(await button('Reapply reviewed changes').count(), 0);
    await click('Discard draft and reload');
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
    await page.locator('#workspace').getByText('Boat transfer', { exact: true }).first().waitFor();
    assert.equal(writes().length, 1);
    const current = await db.loadTrip(trip.tripId);
    assert.deepEqual(current.expenses.map(e => e.amountMinor), [1100]);
    await clear();
  });
}

for (const mode of ['equal', 'exact', 'existing exact']) {
  test('an added traveler is reviewed without being billed on reapply of ' + mode + ' shares', async t => {
    const { page, db, trip, url, click, field, writes, errors } = await setup(t);
    const amounts = amountMinor => trip.participants.map(p => ({ budgetOwnerId: p.id, amountMinor }));
    const existing = mode === 'existing exact';
    const original = await db.saveTrip(addExpense(trip, trip.days[0].dayId, {
      description: 'Taxi', amountMinor: 1200, ...(existing && { allocations: amounts(600) }),
    }), trip.revision);
    const id = original.expenses[0].expenseId;
    await page.goto(url);
    await click('Edit expense');
    if (!existing) await field('Split').selectOption(mode);
    if (mode !== 'equal') {
      await field('Share for One').fill('5');
      await field('Share for Two').fill('7');
    }
    let other = updateTrip(original, { participants: ['One', 'Two', 'Three'] });
    if (existing) other = correctExpense(other, id, {
      allocations: other.participants.map(person => ({ budgetOwnerId: person.id, amountMinor: 400 })),
    });
    const latest = await db.saveTrip(other, original.revision);
    await click('Save expense');
    await comparison(page).waitFor();
    assert.match(await page.locator('.owner-conflict').innerText(), /New travelers have no share in your draft/);
    const share = mode === 'equal' ? 'Share with Three' : 'Share for Three';
    const row = comparison(page).locator('tbody').filter({ hasText: share });
    assert.equal(await row.locator('td').first().innerText(), mode === 'equal' ? 'No' : 'Empty');
    if (existing) {
      assert.equal(await row.locator('td').last().innerText(), '4.00');
      await page.getByRole('checkbox', { name: /Use mine for .*Share for/ }).check();
    }
    await click('Reapply reviewed changes');
    await page.getByText(/Review your changes before saving/).waitFor();
    assert.equal(writes().length, 1);
    assert.deepEqual(await db.loadTrip(trip.tripId), latest);
    if (mode === 'equal') {
      assert.ok(await field('Share with One').isChecked());
      assert.ok(await field('Share with Two').isChecked());
      assert.equal(await field(share).isChecked(), false);
    } else {
      assert.equal(await field('Share for One').inputValue(), '5');
      assert.equal(await field('Share for Two').inputValue(), '7');
      assert.equal(await field(share).inputValue(), '');
    }
    await click('Save expense');
    await page.getByText('Saved to cloud').waitFor();
    const current = await db.loadTrip(trip.tripId);
    assert.equal(current.revision, latest.revision + 1);
    assert.deepEqual(current.expenses.map(e => e.expenseId), [id]);
    const expected = amounts(600);
    if (mode !== 'equal') {
      expected[0].amountMinor = 500;
      expected[1].amountMinor = 700;
    }
    assert.deepEqual(current.expenses[0].allocations, expected);
    assert.deepEqual(errors, []);
  });
}

test('repeated foreground notices preserve keyboard focus, scroll and the existing reload control', async t => {
  const { page, db, trip, url, button, click, control, writes } = await setup(t);
  await page.goto(url);
  await button('Add expense').waitFor();
  const latest = await db.saveTrip(updateTrip(trip, { title: 'Other owner edit' }), trip.revision);
  await foreground(page);
  await button('Reload trip').waitFor();
  const reload = await button('Reload trip').elementHandle();
  const current = await button('Add expense').elementHandle();
  await current.focus();
  const position = await page.evaluate(() => {
    scrollTo(0, document.documentElement.scrollHeight);
    return scrollY;
  });
  assert.ok(position > 0);
  async function refresh(event) {
    const load = page.waitForResponse(r => r.request().postDataJSON()?.action === 'load');
    await page.evaluate(event => {
      (event === 'focus' ? window : document).dispatchEvent(new Event(event));
    }, event);
    await (await load).finished();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  }
  for (const event of ['focus', 'visibilitychange']) {
    await refresh(event);
    assert.ok(await reload.evaluate(node => node.isConnected));
    assert.ok(await current.evaluate(node => node === document.activeElement));
    assert.equal(await page.evaluate(() => scrollY), position);
  }
  control.interrupt = true;
  await foreground(page);
  await button('Check again').waitFor();
  assert.ok(await current.evaluate(node => node === document.activeElement));
  assert.equal(await page.evaluate(() => scrollY), position);
  assert.ok(await reload.evaluate(node => node.isConnected));
  assert.ok(await page.getByRole('status').filter({ hasText: /Could not check the latest trip/ }).isVisible());
  const retry = await button('Check again').elementHandle();
  await retry.focus();
  const failure = page.waitForEvent('requestfailed', tripLoad);
  await foreground(page);
  await failure;
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.ok(await retry.evaluate(node => node === document.activeElement));
  control.interrupt = false;
  await click('Check again');
  await button('Reload trip').waitFor();
  await click('Reload trip');
  await page.getByRole('heading', { level: 1, name: latest.title }).waitFor();
  assert.equal(writes().length, 0);
});

for (const exit of ['Cancel', 'Escape']) {
  test(exit + ' stays locked after a lost payment reply and repeated failed confirmation reads', async t => {
    const { page, db, trip, url, click, button, field, control, writes, clear } = await setup(t);
    await page.goto(url);
    await click('Add expense');
    await field('Description').fill('River crossing');
    await field('Amount').fill('12');
    control.lostAck = control.interrupt = true;
    await click('Save expense');
    await button('Check again').waitFor();
    for (let i = 0; i < 2; i++) {
      if (i) {
        const failure = page.waitForEvent('requestfailed', req => req.postDataJSON()?.action === 'load');
        await click('Check again');
        await failure;
        await page.getByText(/Could not check the latest trip/).waitFor();
      }
      if (exit === 'Escape') {
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        assert.ok(await button('Check again').isVisible());
        // Model a platform dismissal that skipped the cancel event.
        await page.locator('dialog[open]').evaluate(node => node.close());
        await page.locator('dialog[open]').waitFor();
        assert.equal(await field('Description').inputValue(), 'River crossing');
      } else await button('Cancel').evaluate(node => node.click());
      assert.equal(await page.locator('dialog[open]').count(), 1);
      assert.ok(await button('Cancel').isDisabled());
      assert.ok(await button('Reopen planner').isVisible());
      assert.ok(await page.evaluate(() => sessionStorage.length > 0));
      assert.equal(await button('Save expense').count(), 0);
    }
    control.lostAck = control.interrupt = false;
    await click('Check again');
    await page.getByText(/already saved/).waitFor();
    assert.equal(await button('Reapply reviewed changes').count(), 0);
    if (exit === 'Escape') await page.keyboard.press('Escape');
    else await click('Cancel');
    await page.locator('#workspace').getByText('River crossing', { exact: true }).first().waitFor();
    assert.equal(writes().length, 1);
    const latest = await db.loadTrip(trip.tripId);
    assert.deepEqual(latest.expenses.map(e => e.expenseId), [writes()[0].trip.expenses[0].expenseId]);
    await clear();
  });
}

test('reopening after an uncertain payment keeps the same ID and checks the saved result', async t => {
  const { page, db, trip, url, click, button, field, control, writes, clear } = await setup(t);
  await page.goto(url);
  await click('Add expense');
  await field('Description').fill('Trail pass');
  await field('Amount').fill('14');
  control.lostAck = control.interrupt = true;
  await click('Save expense');
  await button('Check again').waitFor();
  assert.ok(await button('Reopen planner').isVisible());
  control.lostAck = control.interrupt = false;
  await click('Reopen planner');
  await click('Compare changes');
  await page.getByText(/already saved/).waitFor();
  assert.equal(await button('Reapply reviewed changes').count(), 0);
  await click('Discard draft and reload');
  await page.getByRole('heading', { name: 'Unfinished expense' }).waitFor({ state: 'hidden' });
  await page.locator('#workspace').getByText('Trail pass', { exact: true }).first().waitFor();
  assert.equal(writes().length, 1);
  assert.equal((await db.loadTrip(trip.tripId)).expenses.length, 1);
  await clear();
});

test('a failed payment check unlocks only after a successful read of the original revision', async t => {
  const { page, db, trip, url, click, button, field, control, writes, clear } = await setup(t);
  await page.goto(url);
  await click('Add expense');
  await field('Description').fill('Bus tickets');
  await field('Amount').fill('6');
  control.offline = control.interrupt = true;
  await click('Save expense');
  await button('Check again').waitFor();
  assert.ok(await button('Cancel').isDisabled());
  control.offline = control.interrupt = false;
  await click('Check again');
  await button('Save expense').waitFor();
  assert.ok(await button('Cancel').isEnabled());
  await click('Save expense');
  await page.locator('#workspace').getByText('Bus tickets', { exact: true }).first().waitFor();
  assert.equal(writes().length, 2);
  const id = writes()[0].trip.expenses[0].expenseId;
  assert.equal(writes()[1].trip.expenses[0].expenseId, id);
  assert.deepEqual((await db.loadTrip(trip.tripId)).expenses.map(e => e.expenseId), [id]);
  await clear();
});

test('a generic reload during a stored comparison keeps the encrypted draft for explicit resolution', async t => {
  const { page, db, trip, url, click, button, field, saved, writes, clear } = await setup(t);
  await page.goto(url);
  await click('Edit trip');
  await field('Notes').fill('Pack a windbreaker');
  await saved();
  const revised = await db.saveTrip(updateTrip(trip, { title: 'Bay' }), trip.revision);
  await page.reload();
  await button('Compare changes').waitFor();
  const latest = await db.saveTrip(updateTrip(revised, { title: 'Estuary' }), revised.revision);
  await foreground(page);
  await button('Reload trip').waitFor();
  await click('Compare changes');
  await comparison(page).getByText('Pack a windbreaker').waitFor();
  await click('Reload trip');
  await page.getByRole('heading', { level: 1, name: latest.title }).waitFor();
  assert.ok(await button('Compare changes').isVisible());
  await page.reload();
  await click('Compare changes');
  await comparison(page).getByText('Pack a windbreaker').waitFor();
  await click('Discard draft and reload');
  await page.getByRole('heading', { name: 'Unfinished trip' }).waitFor({ state: 'hidden' });
  assert.equal(writes().length, 0);
  await clear();
});

test('a lost activity reply followed by remote undo requires fresh consent on every revision and reload', async t => {
  const { page, db, trip, url, click, button, field, control, writes, clear } = await setup(t);
  await page.goto(url);
  await click('Add activity');
  await field('Activity name').fill('Old town walk');
  let removed;
  await page.route('**/planner/api', async route => {
    if (!removed && route.request().postDataJSON().action === 'load' && writes().length) {
      const inserted = await db.loadTrip(trip.tripId);
      removed = await db.saveTrip(undoRoute(inserted), inserted.revision);
    }
    return route.fallback();
  });
  control.lostAck = true;
  await click('Save activity');
  const apply = button('Reapply reviewed changes');
  await apply.waitFor();
  assert.equal(removed.days[0].visits.length, 0);
  assert.ok(await apply.isDisabled());
  const confirm = field('Add this activity again');
  await page.getByText(/may have been saved and then removed/).waitFor();
  await confirm.check();
  await confirm.focus();
  await interruptReview(page, control);
  assert.ok(await confirm.isChecked());
  assert.ok(await confirm.evaluate(node => document.activeElement === node));
  assert.ok(await apply.isEnabled());
  assert.match(await page.locator('.owner-conflict [role=status]').innerText(), /Could not check/);
  await page.reload();
  await click('Compare changes');
  await confirm.waitFor();
  assert.ok(!await confirm.isChecked());
  assert.ok(await apply.isDisabled());
  await confirm.check();
  const latest = await db.saveTrip(updateTrip(removed, { title: 'Hill' }), removed.revision);
  await click('Reapply reviewed changes');
  await page.getByText('Trip changed · revision ' + trip.revision + ' → ' + latest.revision).waitFor();
  assert.ok(!await confirm.isChecked());
  assert.ok(await apply.isDisabled());
  await confirm.check();
  await click('Reapply reviewed changes');
  assert.equal(await field('Activity name').inputValue(), 'Old town walk');
  assert.equal(writes().length, 1);
  control.lostAck = false;
  await click('Save activity');
  await page.locator('#workspace').getByText('Old town walk', { exact: true }).first().waitFor();
  const current = await db.loadTrip(trip.tripId);
  assert.equal(current.title, 'Hill');
  assert.equal(writes().length, 2);
  assert.deepEqual(current.days[0].visits.map(v => v.visitId), [writes()[0].trip.days[0].visits[0].visitId]);
  await clear();
});

test('a definitively rejected new activity remains an ordinary draft after reload', async t => {
  const { page, db, trip, url, click, button, field, writes } = await setup(t);
  await page.goto(url);
  await click('Add activity');
  await field('Activity name').fill('Market tour');
  await db.saveTrip(updateTrip(trip, { title: 'Coast' }), trip.revision);
  await click('Save activity');
  await comparison(page).waitFor();
  await page.reload();
  await click('Compare changes');
  await comparison(page).waitFor();
  assert.equal(await field('Add this activity again').count(), 0);
  assert.ok(await button('Reapply reviewed changes').isEnabled());
  assert.equal(writes().length, 1);
});

test('an unverified payment stays guarded without tab storage through denial and an offline retry', async t => {
  const { page, db, trip, url, click, button, field, control, writes } = await setup(t);
  control.draftKey = null;
  await page.goto(url);
  await click('Add expense');
  await field('Description').fill('Toll');
  await field('Amount').fill('4');
  await page.getByText(/Draft recovery unavailable/).waitFor();
  control.lostAck = control.denied = true;
  await click('Save expense');
  await page.getByText('Access denied. Check your account.').waitFor();
  assert.ok(await button('Cancel').isDisabled());
  assert.ok(await button('Reopen planner').isVisible());
  assert.doesNotMatch(await page.locator('body').innerText(), /Harbor|One|Two/);
  control.denied = false;
  control.interrupt = true;
  await click('Check again');
  await page.getByText(/Could not check the latest trip/).waitFor();
  await page.keyboard.press('Escape');
  assert.ok(await button('Cancel').isDisabled());
  assert.doesNotMatch(await page.locator('body').innerText(), /Harbor|One|Two/);
  control.interrupt = false;
  await click('Check again');
  await page.getByText(/already saved/).waitFor();
  await click('Cancel');
  await page.locator('#workspace').getByText('Toll', { exact: true }).first().waitFor();
  assert.equal((await db.loadTrip(trip.tripId)).expenses.length, 1);
  assert.equal(writes().length, 1);
});

test('an unconfirmed expense never invites cancellation until verification succeeds', async t => {
  const { page, url, click, button, control, field } = await setup(t);
  await page.goto(url);
  await click('Add expense');
  await field('Description').fill('Road toll');
  await field('Amount').fill('12');
  control.offline = control.interrupt = true;
  await click('Save expense');
  await button('Check again').waitFor();
  assert.doesNotMatch(await page.getByRole('dialog').innerText(), /Cancel discards it/);
  control.interrupt = false;
  await click('Check again');
  await page.getByText(/Cancel discards it/).waitFor();
  await click('Cancel');
});

test('a newer revision without the unconfirmed payment requires explicit discard or reapply', async t => {
  const { page, db, trip, url, click, button, field, control, writes, clear } = await setup(t);
  await page.goto(url);
  await click('Add expense');
  await field('Description').fill('Shuttle fare');
  await field('Amount').fill('8');
  control.offline = control.interrupt = true;
  await click('Save expense');
  await button('Check again').waitFor();
  await db.saveTrip(updateTrip(trip, { title: 'East shore' }), trip.revision);
  control.offline = control.interrupt = false;
  await click('Check again');
  await button('Reapply reviewed changes').waitFor();
  assert.ok(await button('Cancel').isDisabled());
  await page.keyboard.press('Escape');
  assert.ok(await button('Discard draft and reload').isVisible());
  await click('Reapply reviewed changes');
  await field('Description').waitFor();
  assert.ok(await button('Cancel').isEnabled());
  await click('Save expense');
  await page.locator('#workspace').getByText('Shuttle fare', { exact: true }).first().waitFor();
  const current = await db.loadTrip(trip.tripId);
  assert.equal(current.title, 'East shore');
  assert.equal(writes().length, 2);
  assert.deepEqual(current.expenses.map(e => e.expenseId), [writes()[0].trip.expenses[0].expenseId]);
  await clear();
});

const tripLoad = request => request.postDataJSON()?.action === 'load';

async function expiredReads(page, hold) {
  await page.route('**/planner/api', async route => {
    if (!tripLoad(route.request())) return route.fallback();
    await hold;
    return route.fulfill({ status: 401, body: 'Private response' });
  });
}

async function returnToTab(page) {
  await page.evaluate(() => {
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('focus'));
  });
}

for (const kind of ['trip', 'activity', 'expense']) {
  test('a passive 401 preserves only the edited ' + kind + ' values until explicit sign-in', async t => {
    const { page, control, field, url, trip, click, button, storage, writes, errors } =
      await setup(t, kind === 'expense' ? { engine: webkit } : undefined);
    if (kind === 'expense') assert.equal(page.context().browser().browserType().name(), 'webkit');
    control.draftKey = null;
    await page.goto(url);
    await click(kind === 'trip' ? 'Edit trip' : 'Add ' + kind);
    await page.getByText(/Draft recovery unavailable/).waitFor();
    const mine = 'Keep my ' + kind + ' text';
    await field(kind === 'trip' ? 'Notes' : kind === 'expense' ? 'Description' : 'Activity name').fill(mine);
    if (kind === 'expense') {
      await field('Amount').fill('16');
      await field('Paid by').selectOption({ label: 'Two' });
    }
    await expiredReads(page);
    await returnToTab(page);
    await page.getByText('Session expired. Copy your edits before signing in again.').waitFor();
    assert.equal(page.url(), url);
    const copy = await copyOfInput(page).inputValue();
    assert.ok(copy.includes(mine));
    assert.doesNotMatch(copy, /Harbor|One|Two|Private response|2030-|EUR/);
    assert.equal(copy.includes(trip.tripId), false);
    assert.doesNotMatch(await page.locator('body').innerText(), /Harbor|One|Two|Private response|2030-|EUR/);
    assert.equal(await page.locator('dialog[open] button[type=submit]:visible').count(), 0);
    assert.equal(await button('Check again').count(), 0);
    assert.ok(!(await storage()).includes(mine));
    await returnToTab(page);
    assert.equal(await copyOfInput(page).inputValue(), copy);
    await click('Sign in again');
    await page.waitForURL(origin + '/#trip=' + trip.tripId);
    assert.ok(!page.url().includes(mine));
    assert.equal(writes().length, 0);
    assert.deepEqual(errors, []);
  });
}

test('a passive 401 with a full draft slot keeps both the encrypted copy and the active manual copy', async t => {
  const { page, url, click, field, saved, storage, writes } = await setup(t);
  await page.goto(url);
  await click('Edit trip');
  await field('Notes').fill('First private draft');
  await saved();
  await page.reload();
  await click('Add activity');
  await field('Activity name').fill('Current unsaved activity');
  await page.getByText(/Draft saving is off for this form/).waitFor();
  await expiredReads(page);
  await foreground(page);
  const copy = copyOfInput(page);
  await copy.waitFor();
  assert.match(await copy.inputValue(), /Current unsaved activity/);
  assert.doesNotMatch(await page.locator('body').innerText(), /First private draft|Harbor/);
  assert.doesNotMatch(await storage(), /First private draft|Current unsaved activity/);
  await click('Sign in again');
  await page.getByText('Sign in', { exact: true }).waitFor();
  await page.unroute('**/planner/api');
  await page.goto(url);
  await click('Recover draft');
  assert.equal(await field('Notes').inputValue(), 'First private draft');
  assert.equal(writes().length, 0);
});

test('a passive 401 with no open editor still returns to sign-in for this trip', async t => {
  const { page, url, trip, button, writes } = await setup(t);
  await page.goto(url);
  await button('Edit trip').waitFor();
  await expiredReads(page);
  await foreground(page);
  await page.waitForURL(origin + '/#trip=' + trip.tripId);
  assert.equal(writes().length, 0);
});

test('a passive 401 cannot redirect a form opened while the background read was pending', async t => {
  const { page, url, click, field, control, button } = await setup(t);
  control.draftKey = null;
  await page.goto(url);
  await button('Edit trip').waitFor();
  const hold = Promise.withResolvers();
  await expiredReads(page, hold.promise);
  const pending = page.waitForRequest(tripLoad);
  try {
    await foreground(page);
    await pending;
    await click('Edit trip');
    await field('Notes').fill('Recently entered text');
  } finally { hold.resolve(); }
  await button('Sign in again').waitFor();
  assert.match(await copyOfInput(page).inputValue(), /Recently entered text/);
  assert.equal(page.url(), url);
});

test('paired foreground events share a single in-flight read and a later return checks again', async t => {
  const { page, trip, url, button, db, writes } = await setup(t);
  await page.goto(url);
  await button('Edit trip').waitFor();
  const hold = Promise.withResolvers();
  await page.route('**/planner/api', async route => {
    if (tripLoad(route.request())) await hold.promise;
    return route.fallback();
  });
  await db.saveTrip(updateTrip(trip, { title: 'New harbor' }), trip.revision);
  const count = () => page.evaluate(() => window.loadCount);
  await page.evaluate(() => {
    const fetch = window.fetch;
    window.loadCount = 0;
    window.fetch = (url, options) => {
      if (JSON.parse(options.body).action === 'load') window.loadCount++;
      return fetch(url, options);
    };
  });
  try {
    await returnToTab(page);
    await returnToTab(page);
    assert.equal(await count(), 1);
  } finally { hold.resolve(); }
  await button('Reload trip').waitFor();
  const next = page.waitForResponse(response => tripLoad(response.request()));
  await foreground(page);
  await next;
  assert.equal(await count(), 2);
  assert.equal(writes().length, 0);
});

async function expectExpiredEditor(page, url, text) {
  const notice = page.getByText('Session expired. Copy your edits before signing in again.');
  await notice.or(page.getByText('Sign in', { exact: true })).first().waitFor();
  assert.equal(page.url(), url);
  assert.ok(await notice.isVisible());
  const copy = await copyOfInput(page).inputValue();
  assert.ok(copy.includes(text));
  assert.doesNotMatch(copy, /Harbor|One|Two|Private response|2030-|EUR|Other owner/);
  assert.doesNotMatch(await page.locator('body').innerText(), /Harbor|One|Two|Private response|2030-|EUR|Other owner/);
  assert.equal(await page.locator('dialog[open] button[type=submit]:visible').count(), 0);
  assert.equal(await comparison(page).count(), 0);
  assert.equal(await page.getByRole('button', { name: 'Check again' }).count(), 0);
  await returnToTab(page);
  assert.equal(await copyOfInput(page).inputValue(), copy);
}

for (const action of ['Reapply reviewed changes', 'Discard draft and reload', 'Check again']) {
  test('an expired conflict read preserves a manual edit during ' + action, async t => {
    const { page, url, trip, db, control, field, click, writes, clear, errors } = await setup(t);
    control.draftKey = null;
    await page.goto(url);
    await click('Edit trip');
    const text = 'Keep the picnic plan';
    await field('Notes').fill(text);
    const latest = await db.saveTrip(updateTrip(trip, { title: 'Other owner' }), trip.revision);
    control.denied = action === 'Check again';
    await foreground(page);
    if (control.denied) await copyOfInput(page).waitFor();
    else await comparison(page).waitFor();
    await expiredReads(page);
    await click(action);
    await expectExpiredEditor(page, url, text);
    if (action === 'Check again') {
      await click('Cancel');
      await page.getByRole('dialog').waitFor({ state: 'hidden' });
      await page.getByRole('button', { name: 'Sign in again' }).waitFor();
      assert.equal(await page.getByRole('button', { name: 'Reopen planner' }).count(), 0);
      assert.doesNotMatch(await page.locator('body').innerText(), /Harbor|Other owner|Keep the picnic plan/);
    }
    await clear();
    await click('Sign in again');
    await page.waitForURL(origin + '/#trip=' + trip.tripId);
    assert.deepEqual(await db.loadTrip(trip.tripId), latest);
    assert.equal(writes().length, 0);
    assert.deepEqual(errors, []);
  });
}

for (const action of ['Compare changes', 'Reload trip']) {
  test('an expired stored comparison keeps a redacted copy during ' + action, async t => {
    const { page, url, trip, db, field, click, button, saved, storage, writes } = await setup(t);
    await page.goto(url);
    await click('Edit trip');
    const text = 'Bring the tents';
    await field('Notes').fill(text);
    await saved();
    const other = await db.saveTrip(updateTrip(trip, { title: 'Other owner' }), trip.revision);
    await page.reload();
    await button('Compare changes').waitFor();
    if (action === 'Reload trip') {
      await db.saveTrip(updateTrip(other, { title: 'Other owner update' }), other.revision);
      await foreground(page);
      await button('Reload trip').waitFor();
      await click('Compare changes');
      await comparison(page).waitFor();
    }
    const encrypted = await storage();
    await expiredReads(page);
    await click(action);
    await expectExpiredEditor(page, url, text);
    assert.equal(await storage(), encrypted);
    assert.equal(await button('Reopen planner').count(), 0);
    if (action === 'Reload trip') await click('Discard draft');
    await click('Sign in again');
    await page.waitForURL(origin + '/#trip=' + trip.tripId);
    await page.unroute('**/planner/api');
    await page.goto(url);
    await button('Edit trip').waitFor();
    if (action === 'Reload trip') assert.equal(await button('Compare changes').count(), 0);
    else {
      await click('Compare changes');
      await comparison(page).getByText(text).waitFor();
    }
    assert.equal(writes().length, 0);
  });
}

for (const recoverable of [false, true]) {
  test('an expired payment confirmation keeps the uncertain insert locked ' +
    (recoverable ? 'with an encrypted draft' : 'without tab storage'), async t => {
    const { page, url, trip, db, control, field, click, button, storage, writes, errors } = await setup(t);
    if (!recoverable) control.draftKey = null;
    await page.goto(url);
    await click('Add expense');
    const text = 'Tram ticket';
    await field('Description').fill(text);
    await field('Amount').fill('6.25');
    control.lostAck = true;
    await expiredReads(page);
    await click('Save expense');
    await expectExpiredEditor(page, url, text);
    assert.ok(await button('Cancel').isDisabled());
    await page.keyboard.press('Escape');
    assert.ok(await button('Sign in again').isVisible());
    assert.equal(await button('Reopen planner').count(), 0);
    await page.getByText(/save may have completed/).waitFor();
    const id = writes()[0].trip.expenses[0].expenseId;
    assert.ok(!(await storage()).includes(id));
    assert.ok(!(await copyOfInput(page).inputValue()).includes(id));
    await click('Sign in again');
    await page.waitForURL(origin + '/#trip=' + trip.tripId);
    await page.unroute('**/planner/api');
    await page.goto(url);
    await page.locator('#workspace').getByText(text, { exact: true }).first().waitFor();
    if (recoverable) {
      // The same uncertainty survives a second expiry while comparing the stored draft.
      await expiredReads(page);
      await click('Compare changes');
      await expectExpiredEditor(page, url, text);
      assert.ok(await page.getByText(/save may have completed/).isVisible());
      await click('Sign in again');
      await page.waitForURL(origin + '/#trip=' + trip.tripId);
      await page.unroute('**/planner/api');
      await page.goto(url);
      await click('Compare changes');
      await page.getByText(/already saved/).waitFor();
      assert.equal(await button('Reapply reviewed changes').count(), 0);
    } else assert.equal(await button('Recover draft').count(), 0);
    assert.equal(writes().length, 1);
    assert.deepEqual((await db.loadTrip(trip.tripId)).expenses.map(e => e.expenseId), [id]);
    assert.deepEqual(errors, []);
  });
}

test('an expired reload with no open comparison still returns directly to sign-in', async t => {
  const { page, url, trip, db, button, click, writes } = await setup(t);
  await page.goto(url);
  await button('Edit trip').waitFor();
  await db.saveTrip(updateTrip(trip, { title: 'Other owner' }), trip.revision);
  await foreground(page);
  await button('Reload trip').waitFor();
  await expiredReads(page);
  await click('Reload trip');
  await page.waitForURL(origin + '/#trip=' + trip.tripId);
  assert.equal(writes().length, 0);
});

test('a first foreground failure leaves the active day control in view and recovers on return', async t => {
  const { page, url, field, button, control, writes } = await setup(t);
  await page.goto(url);
  const day = field('Trip day');
  await day.focus();
  await day.evaluate(node => node.scrollIntoView({ block: 'center' }));
  const inView = () => day.evaluate(node => {
    const { top, bottom } = node.getBoundingClientRect();
    return document.activeElement === node && top >= 0 && bottom <= innerHeight;
  });
  assert.ok(await inView());
  control.interrupt = true;
  await foreground(page);
  await button('Check again').waitFor();
  assert.ok(await inView());
  assert.ok(await page.getByRole('status').filter({ hasText: /Could not check/ }).isVisible());
  control.interrupt = false;
  await foreground(page);
  await button('Check again').waitFor({ state: 'hidden' });
  assert.ok(await inView());
  assert.equal(writes().length, 0);
});

test('an expired reload protects a form opened while the explicit read was pending', async t => {
  const { page, url, control, trip, db, click, button, field, writes } = await setup(t);
  control.draftKey = null;
  await page.goto(url);
  await button('Edit trip').waitFor();
  await db.saveTrip(updateTrip(trip, { title: 'Other owner' }), trip.revision);
  await foreground(page);
  await button('Reload trip').waitFor();
  const hold = Promise.withResolvers();
  await expiredReads(page, hold.promise);
  const request = page.waitForRequest(tripLoad);
  const text = 'Local lunch plan';
  try {
    await click('Reload trip');
    await request;
    await click('Add activity');
    await field('Activity name').fill(text);
  } finally { hold.resolve(); }
  await expectExpiredEditor(page, url, text);
  assert.equal(writes().length, 0);
});

for (const failure of ['denied', 'expired']) {
  test('manual text recovery masks partial edits with blocked storage when ' + failure, async t => {
    const { page, db, trip, url, control, field, click, button, writes, clear } = await setup(t);
    const day = trip.days[0].dayId;
    const latest = await db.saveTrip(addVisit(trip, day, {
      name: 'Private tour', note: 'Entry 4821, meet at lobby',
    }), trip.revision);
    control.draftKey = null;
    await page.goto(url);
    await click('Edit activity');
    await field('Note').fill('Entry 4821, meet at gate');
    await field('Location').fill('New place');
    if (failure === 'expired') await expiredReads(page);
    else control.denied = true;
    await foreground(page);
    const copy = await copyOfInput(page).inputValue();
    assert.doesNotMatch(copy, /Entry|4821|lobby|Private tour/);
    assert.match(copy, /New place/);
    assert.match(copy, /Edited \(saved text hidden\)/);
    await clear();
    if (failure === 'expired') assert.ok(await button('Sign in again').isVisible());
    else {
      control.denied = false;
      await click('Check again');
      await button('Save activity').waitFor();
      assert.equal(await field('Note').inputValue(), 'Entry 4821, meet at gate');
      assert.equal(await field('Location').inputValue(), 'New place');
    }
    assert.equal(writes().length, 0);
    assert.deepEqual(await db.loadTrip(trip.tripId), latest);
  });
}

test('a restricted selection and its focus survive repeated returns until an explicit retry', async t => {
  const { page, url, field, click, button, control, requests } = await setup(t);
  control.draftKey = null;
  await page.goto(url);
  await click('Edit trip');
  await field('Notes').fill('Select this input');
  control.denied = true;
  await foreground(page);
  const copy = await copyOfInput(page).elementHandle();
  await copy.focus();
  await copy.evaluate(node => node.setSelectionRange(2, 10));
  const before = requests.length;
  for (const denied of [true, false]) {
    control.denied = denied;
    await returnToTab(page);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(requests.length, before);
    assert.ok(await copy.evaluate(node => node.isConnected && node === document.activeElement));
    assert.deepEqual(await copy.evaluate(node => [node.selectionStart, node.selectionEnd]), [2, 10]);
  }
  await click('Check again');
  await button('Save changes').waitFor();
  assert.equal(await field('Notes').inputValue(), 'Select this input');
});

async function interruptReview(page, control) {
  control.interrupt = true;
  const failure = page.waitForEvent('requestfailed', tripLoad);
  await foreground(page);
  await failure;
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  control.interrupt = false;
}

test('an offline review keeps selected changes, focus and the current revision', async t => {
  const { page, url, trip, db, field, button, click, control, writes } = await setup(t);
  await page.goto(url);
  await click('Edit trip');
  await field('Trip name').fill('Local change');
  const latest = await db.saveTrip(updateTrip(trip, { title: 'Another change' }), trip.revision);
  await foreground(page);
  const choice = field('Use mine for Trip name');
  await choice.check();
  await choice.focus();
  const original = await choice.elementHandle();
  const warning = page.locator('.owner-conflict [role=status]');
  for (let attempt = 0; attempt < 2; attempt++) {
    await interruptReview(page, control);
    assert.ok(await original.evaluate(node => node === document.activeElement && node.checked));
    assert.ok(await button('Reapply reviewed changes').isEnabled());
    assert.match(await warning.innerText(), /Could not check/);
  }
  await foreground(page);
  await warning.waitFor({ state: 'hidden' });
  assert.ok(await original.evaluate(node => node === document.activeElement && node.checked));
  await db.saveTrip(updateTrip(latest, { title: 'Another version' }), latest.revision);
  await foreground(page);
  await comparison(page).getByText('Another version').waitFor();
  assert.equal(await choice.isChecked(), false);
  assert.equal(writes().length, 0);
});

test('a failed reload cannot undo a confirmed payment or send the owner back to a stale ledger', async t => {
  const { page, db, trip, url, click, field, button, control, writes } = await setup(t);
  await page.goto(url);
  await click('Add expense');
  await field('Description').fill('Toll booth');
  await field('Amount').fill('9');
  control.lostAck = true;
  await click('Save expense');
  await page.getByText(/already saved/).waitFor();
  assert.ok(await button('Cancel').isEnabled());
  control.interrupt = true;
  await click('Discard draft and reload');
  await page.getByText(/Could not check the latest trip/).waitFor();
  assert.ok(await button('Cancel').isEnabled());
  assert.equal(await button('Reopen planner').count(), 0);
  assert.doesNotMatch(await page.getByRole('dialog').innerText(), /save may have completed/);
  await page.keyboard.press('Escape');
  await page.locator('#workspace').getByText('Toll booth', { exact: true }).first().waitFor();
  assert.equal(writes().length, 1);
  assert.equal((await db.loadTrip(trip.tripId)).expenses.length, 1);
});

test('a passive expiry keeps new text in an open task dialog without the previously saved details', async t => {
  const { page, url, click, field, button, storage, writes } = await setup(t);
  await page.goto(url);
  await page.getByText('Prepare for departure', { exact: true }).click();
  await click('Add task');
  await field('Task').fill('Bring the ferry pass');
  const initial = await field('Deadline time zone').inputValue();
  await field('Deadline time zone').fill(initial + ' updated');
  await expiredReads(page);
  await foreground(page);
  await button('Sign in again').waitFor({ timeout: 2500 });
  assert.equal(page.url(), url);
  assert.equal(await page.getByRole('dialog').count(), 1);
  const copy = await copyOfInput(page).inputValue();
  assert.match(copy, /Bring the ferry pass/);
  assert.ok(!copy.includes(initial));
  assert.doesNotMatch(await page.locator('body').innerText(), /Harbor|One|Two/);
  assert.doesNotMatch(await storage(), /Bring the ferry pass/);
  assert.equal(writes().length, 0);
  await click('Sign in again');
  await page.getByText('Sign in', { exact: true }).waitFor();
});

test('a shifted activity date blocks reapply but compares only the changed note with the authorized record', async t => {
  const { page, db, trip, url, click, field, button, writes } = await setup(t);
  const before = await db.saveTrip(addVisit(trip, trip.days[0].dayId, { name: 'Garden', note: 'Original' }), trip.revision);
  await page.goto(url);
  await click('Edit activity');
  await field('Note').fill('Picnic');
  const id = before.days[0].visits[0].visitId;
  const changed = editVisit(before, id, { note: 'Walk' });
  await db.saveTrip(updateTrip(changed, { startDate: '2030-09-10', endDate: '2030-09-11' }), before.revision);
  await foreground(page);
  await page.getByText(/The day changed/).waitFor();
  const rows = comparison(page).locator('tbody');
  assert.equal(await rows.count(), 1);
  assert.deepEqual(await rows.locator('td').allTextContents(), ['Picnic', 'Walk']);
  assert.equal(await button('Reapply reviewed changes').count(), 0);
  assert.equal(writes().length, 0);
});
