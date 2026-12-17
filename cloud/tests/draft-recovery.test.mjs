import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium, webkit } from 'playwright-core';
import { buildClient } from '../../scripts/build.mjs';
import { addExpense, addVisit, createTrip, updateTrip } from '../../src/domain/trips.mjs';
import { createMemoryTripStorage } from '../../src/storage/trips.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const origin = 'https://planner.example.test';
const home = origin + '/planner/';
const assets = await buildClient(root, { hosted: true });

async function setup(t, engine = chromium) {
  const browser = await engine.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 360, height: 780 } });
  const page = await context.newPage();
  page.setDefaultTimeout(4000);
  const errors = [], requests = [], messages = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => messages.push(message.text()));
  const db = createMemoryTripStorage();
  const trip = await db.saveTrip(createTrip({ title: 'Harbor', currency: 'EUR', participants: ['One', 'Two'],
    startDate: '2030-09-09', endDate: '2030-09-10' }));
  const control = { draftKey: randomBytes(32).toString('base64'), draftScope: randomBytes(32).toString('base64') };
  const url = home + '#trip=' + trip.tripId;
  await page.context().route('**/*', async route => {
    const req = route.request(), target = new URL(req.url());
    assert.equal(target.origin, origin);
    if (target.pathname === '/') return route.fulfill({ body: 'Sign in' });
    if (target.pathname === '/logout') return control.logoutFailed ? route.abort() : route.fulfill({ status: 204 });
    if (req.method() === 'GET') {
      const name = target.pathname.slice('/planner/'.length) || 'index.html';
      const types = { js: 'text/javascript', html: 'text/html', css: 'text/css', svg: 'image/svg+xml' };
      return route.fulfill({ contentType: types[name.split('.').at(-1)], body: assets.get(name) });
    }
    assert.equal(target.pathname, '/planner/api');
    const body = req.postDataJSON();
    requests.push(body);
    switch (body.action) {
      case 'private': return route.fulfill({ json: { entries: control.entries ?? [], draftKey: control.draftKey,
        draftScope: control.draftScope } });
      case 'putPrivate':
        await control.holdPreferences;
        return route.fulfill({ json: { key: body.key, value: body.value, revision: 'saved' } });
      case 'list': return route.fulfill({ json: { trips: await db.listTrips(), pilotTripId: trip.tripId } });
      case 'load': return route.fulfill({ json: { trip: await db.loadTrip(body.tripId) } });
      case 'save': {
        if (control.expired) return route.fulfill({ status: 401 });
        if (control.offline) return route.abort();
        let saved;
        try { saved = await db.saveTrip(body.trip, body.expectedRevision); }
        catch { return route.fulfill({ status: 409 }); }
        if (control.lostAck) return route.abort();
        return route.fulfill({ json: { trip: saved } });
      }
      default: throw new Error('Unexpected planner action');
    }
  });
  const button = name => page.getByRole('button', { name, exact: true });
  const click = name => button(name).click();
  const field = name => ['Trip day', 'Split', 'Paid by'].includes(name)
    ? page.getByRole('combobox', { name, exact: true }) : page.getByLabel(name, { exact: true });
  const saved = () => page.getByText(/Draft saved in this tab/).waitFor();
  const storage = () => page.evaluate(() => JSON.stringify([localStorage, sessionStorage]));
  const clear = async () => assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0);
  const writes = () => requests.filter(body => body.action === 'save');
  return { page, db, trip, url, control, button, click, field, saved, storage, clear, requests, writes, messages, errors };
}

test('an unsaved trip stays private and requires explicit recovery before the only cloud write', async t => {
  const { page, control, click, field, saved, storage, clear, requests, writes, messages, errors } = await setup(t);
  const text = 'Private 🌿 <img src=x>';
  await page.goto(home);
  await click('Create my trip');
  await field('Trip name').fill(text);
  await field('Notes').fill('Sensitive note');
  await saved();
  const snapshot = await storage();
  assert.notEqual(snapshot, '[{},{}]');
  for (const value of [text, 'Sensitive note', control.draftKey]) {
    assert.ok(!snapshot.includes(value));
    assert.ok(!JSON.stringify(requests).includes(value));
    assert.ok(!JSON.stringify([messages, errors]).includes(value));
  }
  assert.equal(await page.evaluate(() => localStorage.length), 0);
  await page.reload();
  await page.getByRole('button', { name: 'Recover draft' }).waitFor();
  assert.equal(await page.getByRole('dialog').count(), 0);
  assert.equal(writes().length, 0);
  await click('Recover draft');
  assert.equal(await field('Trip name').inputValue(), text);
  assert.equal(await field('Notes').inputValue(), 'Sensitive note');
  assert.equal(writes().length, 0);
  await click('Create trip');
  await page.getByRole('heading', { level: 1, name: text }).waitFor();
  assert.equal(writes().length, 1);
  await clear();
  assert.deepEqual(errors, []);
});

test('a committed trip clears its draft before copying preferences and never shows a stale warning', async t => {
  const { page, control, click, field, clear, writes } = await setup(t);
  control.entries = [{ key: 'profile', revision: 'profile', value: { language: 'English' } }];
  let release;
  control.holdPreferences = new Promise(resolve => { release = resolve; });
  await page.goto(home);
  await click('Create my trip');
  await field('Trip name').fill('Confirmed trip');
  await page.getByText('Choose profile fields').click();
  await page.getByRole('checkbox', { name: /Language/ }).check();
  const pending = page.waitForRequest(req => req.method() === 'POST' && req.postDataJSON()?.action === 'putPrivate');
  try {
    await click('Create trip');
    await pending;
    assert.equal(await page.getByText(/This trip already exists/).count(), 0);
    assert.equal(await page.getByText('Review draft').count(), 0);
    await clear();
  } finally { release(); }
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  assert.equal(writes().length, 1);
});

test('a lost create response cannot duplicate a trip on retry or recovery', async t => {
  const { page, db, control, click, field, button, clear, writes } = await setup(t);
  await page.goto(home);
  await click('Create my trip');
  await field('Trip name').fill('New trip');
  control.lostAck = true;
  await click('Create trip');
  await page.getByRole('alert').filter({ hasText: /No response/ }).waitFor();
  control.lostAck = false;
  await click('Create trip');
  await page.getByRole('alert').filter({ hasText: /changed/ }).waitFor();
  assert.equal(writes()[0].trip.tripId, writes()[1].trip.tripId);
  await page.reload();
  await page.getByText(/already exists/).waitFor();
  assert.equal(await button('Recover draft').count(), 0);
  await click('Discard draft');
  await clear();
  assert.equal((await db.listTrips()).length, 2);
  assert.equal(writes().length, 2);
});

test('session expiry restores a second-day activity after sign-in, including a checkbox but no approval', async t => {
  const { page, db, url, trip, control, click, field, clear, writes, saved } = await setup(t);
  await page.goto(url);
  await field('Trip day').selectOption('1');
  await click('Add activity');
  await field('Activity name').fill('Kayak');
  await field('Local time').fill('10:30');
  await field('Duration in minutes').fill('30');
  await field('Fixed time').check();
  control.expired = true;
  await click('Save activity');
  await page.waitForURL(origin + '/#trip=' + trip.tripId);
  control.expired = false;
  await page.goto(home);
  await click('Harbor');
  await click('Recover draft');
  assert.equal(await field('Activity name').inputValue(), 'Kayak');
  assert.equal(await field('Fixed time').isChecked(), true);
  assert.equal(writes().length, 1);
  await click('Save activity');
  await page.getByText('Kayak', { exact: true }).first().waitFor();
  const updated = await db.loadTrip(trip.tripId);
  assert.deepEqual(updated.days.map(d => d.visits.length), [0, 1]);
  await clear();
  await click('Edit activity');
  await field('Local time').fill('11:30');
  await field('Confirm change').check();
  await saved();
  await page.reload();
  await click('Recover draft');
  assert.equal(await field('Local time').inputValue(), '11:30');
  assert.equal(await field('Confirm change').isChecked(), false);
  await click('Cancel');
  await clear();
});

test('an interrupted split expense recovers dynamic inputs, validates normally and stays singular', async t => {
  const { page, db, url, trip, control, click, field, clear, writes, saved } = await setup(t);
  await page.goto(url);
  await click('Add expense');
  await field('Description').fill('Rental');
  await field('Amount').fill('15');
  await field('Paid by').selectOption({ label: 'Two' });
  await field('Split').selectOption('exact');
  await field('Share for One').fill('10');
  await field('Share for Two').fill('5');
  control.offline = true;
  await click('Save expense');
  await page.getByRole('alert').filter({ hasText: /No response/ }).waitFor();
  control.offline = false;
  await saved();
  await page.reload();
  await click('Recover draft');
  assert.equal(await field('Share for One').inputValue(), '10');
  assert.equal(await field('Share for Two').inputValue(), '5');
  assert.equal(await field('Paid by').inputValue(), trip.participants[1].id);
  await field('Share for One').fill('11');
  await click('Save expense');
  await page.getByRole('dialog').getByRole('alert').waitFor();
  assert.equal(writes().length, 1);
  await field('Share for One').fill('10');
  await click('Save expense');
  await page.getByText('Rental', { exact: true }).first().waitFor();
  await clear();
  await click('Edit expense');
  await field('Description').fill('Boat rental');
  await saved();
  await page.reload();
  await click('Recover draft');
  assert.equal(await field('Description').inputValue(), 'Boat rental');
  await click('Save expense');
  await page.getByText('Boat rental', { exact: true }).first().waitFor();
  assert.equal((await db.loadTrip(trip.tripId)).expenses.length, 1);
  await clear();
});

test('expense recovery preserves an explicit planned item after applying a deposit', async t => {
  const { page, db, url, trip, click, field, saved, writes, clear } = await setup(t);
  const dayId = trip.days[0].dayId;
  const visits = addVisit(addVisit(trip, dayId, { name: 'Ferry' }), dayId, { name: 'Museum' });
  const [ferry, museum] = visits.days[0].visits;
  const initial = await db.saveTrip(addExpense(visits, dayId, {
    description: 'Advance', amountMinor: 500, isDeposit: true, plannedItemId: ferry.visitId,
  }), trip.revision);
  await page.goto(url);
  await click('Add expense');
  await field('Description').fill('Balance');
  await field('Amount').fill('15');
  const select = name => page.getByRole('combobox', { name, exact: true });
  await select('Apply deposit').selectOption(initial.expenses[0].expenseId);
  assert.equal(await select('Planned item').inputValue(), ferry.visitId);
  await select('Planned item').selectOption(museum.visitId);
  await saved();
  await page.reload();
  await click('Recover draft');
  assert.equal(await select('Apply deposit').inputValue(), initial.expenses[0].expenseId);
  assert.equal(await select('Planned item').inputValue(), museum.visitId);
  await click('Save expense');
  await page.getByRole('alert').filter({ hasText: /same activity/ }).waitFor();
  assert.equal(writes().length, 0);
  await select('Planned item').selectOption(ferry.visitId);
  await click('Save expense');
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  assert.equal(writes().length, 1);
  await clear();
});

test('a form blocked by this trip’s draft points to the recoverable panel and leaves the edit intact', async t => {
  const { page, url, click, field, saved, storage, writes } = await setup(t);
  await page.goto(url);
  await click('Add activity');
  await field('Activity name').fill('First visit');
  await saved();
  await page.reload();
  await page.getByText('Unfinished activity').waitFor();
  const previous = await storage();
  await click('Edit trip');
  const hint = await page.getByRole('dialog').getByRole('status').innerText();
  assert.match(hint, /Draft saving is off for this form/);
  assert.match(hint, /save your edits before leaving/i);
  assert.match(hint, /unfinished draft for this trip is above/i);
  assert.match(hint, /recover or discard/i);
  assert.doesNotMatch(hint, /My trips/);
  await field('Trip name').fill('Other changes');
  await click('Cancel');
  assert.equal(await storage(), previous);
  await click('Recover draft');
  assert.equal(await field('Activity name').inputValue(), 'First visit');
  assert.equal(writes().length, 0);
});

test('the saved indicator waits for the latest encryption even after an earlier write finishes', async t => {
  const { page, url, click, field, saved, storage, writes } = await setup(t);
  await page.goto(url);
  await click('Edit trip');
  await field('Trip name').fill('First edit');
  await saved();
  const first = await storage();
  await page.evaluate(() => {
    const encrypt = SubtleCrypto.prototype.encrypt;
    window.resumeDraft = [];
    SubtleCrypto.prototype.encrypt = function (...args) {
      return new Promise(resolve => window.resumeDraft.push(async () => {
        resolve(await encrypt.apply(this, args));
      }));
    };
  });
  const status = page.getByRole('dialog').getByRole('status');
  await field('Trip name').fill('Earlier edit');
  assert.equal(await status.innerText(), 'Saving draft in this tab…');
  await field('Trip name').fill('Latest edit');
  assert.equal(await page.evaluate(() => window.resumeDraft.length), 2);
  await page.evaluate(() => window.resumeDraft.shift()());
  assert.equal(await status.innerText(), 'Saving draft in this tab…');
  assert.equal(await storage(), first);
  await page.evaluate(() => window.resumeDraft.shift()());
  await saved();
  assert.notEqual(await storage(), first);
  await page.reload();
  await click('Recover draft');
  assert.equal(await field('Trip name').inputValue(), 'Latest edit');
  assert.equal(writes().length, 0);
});

test('changed revisions allow read-only review and discard, never a silent rebase', async t => {
  const { page, db, url, trip, button, click, field, saved, clear, writes } = await setup(t);
  await page.goto(url);
  await click('Edit trip');
  await field('Trip name').fill('Unsaved name');
  await saved();
  await db.saveTrip(updateTrip(trip, { title: 'Cloud title' }), trip.revision);
  await page.reload();
  await page.getByText(/trip changed/i).waitFor();
  assert.equal(await button('Recover draft').count(), 0);
  await click('Add expense');
  const hint = await page.getByRole('dialog').getByRole('status').innerText();
  assert.match(hint, /Draft saving is off for this form/);
  assert.match(hint, /unfinished draft for this trip is above/i);
  assert.match(hint, /review or discard/i);
  assert.doesNotMatch(hint, /My trips|recover/i);
  await click('Cancel');
  await page.getByText('Review draft').click();
  await page.getByText(/Unsaved name/).waitFor();
  await page.getByRole('heading', { level: 1, name: 'Cloud title' }).waitFor();
  await click('Discard draft');
  await clear();
  assert.equal(writes().length, 0);
});

test('another owner or trip cannot restore or overwrite this draft, and sign-out purges it', async t => {
  const { page, db, url, control, click, field, saved, button, clear, storage } = await setup(t);
  const other = await db.saveTrip(createTrip({ title: 'Other trip' }));
  await page.goto(url);
  await click('Edit trip');
  await field('Trip name').fill('Private edit');
  await saved();
  const original = await storage();
  const key = control.draftKey, scope = control.draftScope;
  control.draftKey = randomBytes(32).toString('base64');
  control.draftScope = randomBytes(32).toString('base64');
  await page.reload();
  await button('Edit trip').waitFor();
  assert.equal(await button('Recover draft').count(), 0);
  assert.equal(await storage(), original);
  control.draftKey = key;
  control.draftScope = scope;
  await page.goto(home + '#trip=' + other.tripId);
  await page.reload();
  await click('Edit trip');
  assert.equal(await field('Trip name').inputValue(), other.title);
  const hint = await page.getByRole('dialog').getByRole('status').innerText();
  assert.match(hint, /Draft saving is off for this form/);
  assert.match(hint, /My trips/);
  assert.doesNotMatch(hint, /this trip is above/i);
  await field('Trip name').fill('Unrelated');
  await click('Cancel');
  assert.equal(await storage(), original);
  await page.goto(url);
  await page.reload();
  await click('Recover draft');
  assert.equal(await field('Trip name').inputValue(), 'Private edit');
  await page.keyboard.press('Escape');
  await clear();
  await click('Edit trip');
  await field('Trip name').fill('Private edit');
  await saved();
  await page.reload();
  await button('Recover draft').waitFor();
  await click('Sign out');
  await page.waitForURL(origin + '/');
  await clear();
});

test('a changed key for the same owner purges unreadable ciphertext in the stable slot', async t => {
  const { page, url, control, click, field, saved, button, clear, writes } = await setup(t);
  await page.goto(url);
  await click('Edit trip');
  await field('Trip name').fill('Discard on key change');
  await saved();
  const expected = 'planner-draft:v1:' + control.draftScope;
  assert.equal(await page.evaluate(() => sessionStorage.key(0)), expected);
  control.draftKey = randomBytes(32).toString('base64');
  await page.reload();
  await button('Edit trip').waitFor();
  assert.equal(await button('Recover draft').count(), 0);
  assert.equal(await button('Discard draft').count(), 0);
  await clear();
  assert.equal(writes().length, 0);
});

test('a failed replacement and expired save never offer an earlier expense after sign-in', async t => {
  const { page, url, trip, db, click, field, button, control, saved, clear, writes, errors } = await setup(t);
  await page.goto(url);
  await click('Add expense');
  await field('Description').fill('Rental');
  await field('Amount').fill('15');
  await saved();
  await page.reload();
  await click('Recover draft');
  assert.equal(await field('Amount').inputValue(), '15');
  await page.evaluate(() => {
    Storage.prototype.setItem = () => { throw new DOMException('Quota', 'QuotaExceededError'); };
  });
  await field('Amount').fill('150');
  await page.getByText(/Draft recovery unavailable/).waitFor();
  assert.equal(await field('Amount').inputValue(), '150');
  await clear();
  control.expired = true;
  await click('Save expense');
  await page.waitForURL(origin + '/#trip=' + trip.tripId);
  control.expired = false;
  await page.goto(url);
  await button('Add expense').waitFor();
  assert.equal(await button('Recover draft').count(), 0);
  assert.equal(await button('Discard draft').count(), 0);
  assert.equal(writes().length, 1);
  assert.equal((await db.loadTrip(trip.tripId)).expenses.length, 0);
  await clear();
  assert.deepEqual(errors, []);
});

test('blocked tab storage never prevents editing, saving or cancellation', async t => {
  const { page, url, click, field, clear, errors } = await setup(t);
  await page.addInitScript(() => {
    Storage.prototype.setItem = () => { throw new DOMException('Denied'); };
  });
  await page.goto(url);
  await click('Edit trip');
  await field('Trip name').fill('Manual save');
  await page.getByText(/Draft recovery unavailable/).waitFor();
  await click('Save changes');
  await page.getByRole('heading', { level: 1, name: 'Manual save' }).waitFor();
  await clear();
  assert.deepEqual(errors, []);
});

test('denied tab storage access keeps the owner form and explicit cloud save available', async t => {
  const { page, url, click, field, errors, writes } = await setup(t);
  await page.addInitScript(() => {
    Object.defineProperty(window, 'sessionStorage', { get() { throw new DOMException('Blocked', 'SecurityError'); } });
  });
  await page.goto(url);
  await click('Edit trip');
  await page.getByText(/Draft recovery unavailable/).waitFor();
  await field('Trip name').fill('Edited without recovery');
  await click('Save changes');
  await page.getByRole('heading', { level: 1, name: 'Edited without recovery' }).waitFor();
  assert.equal(writes().length, 1);
  assert.deepEqual(errors, []);
});

test('a newer save on this page turns the outstanding draft into read-only review', async t => {
  const { page, url, click, field, button, saved, writes } = await setup(t);
  await page.goto(url);
  await click('Edit trip');
  await field('Trip name').fill('Private edit');
  await saved();
  await page.reload();
  await button('Recover draft').waitFor();
  await click('Add activity');
  await field('Activity name').fill('Visit');
  await click('Save activity');
  await page.getByText('Visit', { exact: true }).first().waitFor();
  assert.equal(await button('Recover draft').count(), 0);
  await page.getByText(/trip changed/i).waitFor();
  await page.getByText('Review draft').click();
  await page.getByText(/Private edit/).waitFor();
  assert.equal(writes().length, 1);
});

test('signing out in another active owner tab clears its sibling without resurrecting in-flight writes', async t => {
  const { page, url, click, field, saved, clear } = await setup(t);
  await page.goto(url);
  await click('Edit trip');
  await field('Trip name').fill('Before sign-out');
  await saved();
  const second = await page.context().newPage();
  second.setDefaultTimeout(4000);
  await second.goto(url);
  await second.getByRole('button', { name: 'Edit trip' }).waitFor();
  assert.equal(await second.evaluate(() => sessionStorage.length), 0);
  await second.getByRole('button', { name: 'Sign out' }).click();
  await second.waitForURL(origin + '/');
  await page.waitForURL(origin + '/');
  await clear();
});

test('an open editor clears on confirmed owner logout without BroadcastChannel', async t => {
  const { page, url, click, field, saved, clear } = await setup(t);
  await page.context().addInitScript(() => { window.BroadcastChannel = undefined; });
  await page.goto(url);
  await click('Edit trip');
  await field('Trip name').fill('Private edit');
  await saved();
  const second = await page.context().newPage();
  second.setDefaultTimeout(4000);
  await second.goto(url);
  await second.getByRole('button', { name: 'Sign out' }).click();
  await second.waitForURL(origin + '/');
  await page.waitForURL(origin + '/');
  await clear();
});

test('a stalled browser key import leaves the planner and manual save available', async t => {
  const { page, url, click, field, clear, errors } = await setup(t);
  await page.addInitScript(() => {
    SubtleCrypto.prototype.importKey = () => new Promise(() => {});
  });
  await page.goto(url);
  await click('Edit trip');
  await field('Trip name').fill('Still editable');
  await page.getByText(/Draft recovery unavailable/).waitFor();
  await click('Save changes');
  await page.getByRole('heading', { level: 1, name: 'Still editable' }).waitFor();
  await clear();
  assert.deepEqual(errors, []);
});

test('an unconfirmed logout leaves the recovery offer and encrypted copy intact for retry', async t => {
  const { page, url, control, click, field, saved, button, storage, clear } = await setup(t);
  await page.goto(url);
  await click('Edit trip');
  await field('Trip name').fill('Keep this');
  await saved();
  await page.reload();
  await button('Recover draft').waitFor();
  const before = await storage();
  control.logoutFailed = true;
  await click('Sign out');
  await page.getByText(/Sign-out was not confirmed/).waitFor();
  assert.equal(await button('Recover draft').count(), 1);
  assert.equal(await storage(), before);
  await click('Recover draft');
  assert.equal(await field('Trip name').inputValue(), 'Keep this');
  await page.reload();
  await button('Recover draft').waitFor();
  control.logoutFailed = false;
  await click('Sign out');
  await page.waitForURL(origin + '/');
  await clear();
});

test('owner sign-out still reaches sibling tabs when key import is unavailable on both sides', async t => {
  const { page, url, click, field, saved, clear, button } = await setup(t);
  await page.goto(url);
  await click('Edit trip');
  await field('Trip name').fill('First draft');
  await saved();
  const second = await page.context().newPage();
  second.setDefaultTimeout(4000);
  await second.goto(url);
  await second.getByRole('button', { name: 'Edit trip' }).click();
  await second.getByLabel('Trip name').fill('Second draft');
  await second.getByText(/Draft saved in this tab/).waitFor();
  await page.context().addInitScript(() => {
    SubtleCrypto.prototype.importKey = () => new Promise(() => {});
  });
  await Promise.all([page.reload(), second.reload()]);
  await button('Edit trip').waitFor();
  await second.getByRole('button', { name: 'Edit trip' }).waitFor();
  await second.getByRole('button', { name: 'Sign out' }).click();
  await second.waitForURL(origin + '/');
  await page.waitForURL(origin + '/');
  await clear();
  assert.equal(await second.evaluate(() => sessionStorage.length), 0);
});

test('tampered ciphertext in browser storage is removed without a recovery offer or a submit', async t => {
  const { page, url, click, field, saved, button, clear, writes, errors } = await setup(t);
  await page.goto(url);
  await click('Edit trip');
  await field('Trip name').fill('Corrupt this copy');
  await saved();
  await page.evaluate(() => {
    const slot = Object.keys(sessionStorage).find(key => key.startsWith('planner-draft:v1:'));
    const value = sessionStorage.getItem(slot);
    sessionStorage.setItem(slot, value.slice(0, 20) + (value[20] === 'a' ? 'b' : 'a') + value.slice(21));
  });
  await page.reload();
  await button('Edit trip').waitFor();
  assert.equal(await button('Recover draft').count(), 0);
  assert.equal(await button('Discard draft').count(), 0);
  assert.equal(await page.getByRole('dialog').count(), 0);
  assert.equal(writes().length, 0);
  await clear();
  assert.deepEqual(errors, []);
});

for (const kind of ['activity', 'expense']) {
  test('an interrupted ' + kind + ' edit can be recovered before commit and only reviewed after a lost response', async t => {
    const { page, db, trip, url, click, field, button, control, writes, clear } = await setup(t);
    const dayId = trip.days[0].dayId;
    const activity = kind === 'activity';
    const original = await db.saveTrip(activity ? addVisit(trip, dayId, { name: 'First' })
      : addExpense(trip, dayId, { description: 'First', amountMinor: 1200 }), trip.revision);
    const label = activity ? 'Activity name' : 'Description';
    await page.goto(url);
    await click('Edit ' + kind);
    await field(label).fill('Updated');
    control.offline = true;
    await click('Save ' + kind);
    await page.getByRole('alert').filter({ hasText: /No response/ }).waitFor();
    assert.deepEqual(await db.loadTrip(trip.tripId), original);
    await page.reload();
    await click('Recover draft');
    assert.equal(await field(label).inputValue(), 'Updated');
    const before = writes().length;
    control.offline = false;
    control.lostAck = true;
    await click('Save ' + kind);
    await page.getByRole('alert').filter({ hasText: /No response/ }).waitFor();
    await page.reload();
    await page.getByText(/trip changed/i).waitFor();
    assert.equal(await button('Recover draft').count(), 0);
    await page.getByText('Review draft').click();
    await click('Discard draft');
    const latest = await db.loadTrip(trip.tripId);
    assert.equal(writes().length - before, 1);
    assert.equal(latest.revision, original.revision + 1);
    if (activity) {
      assert.deepEqual(latest.days[0].visits.map(v => [v.visitId, v.name]),
        [[original.days[0].visits[0].visitId, 'Updated']]);
    } else {
      assert.deepEqual(latest.expenses.map(e => [e.expenseId, e.description, e.amountMinor]),
        [[original.expenses[0].expenseId, 'Updated', 1200]]);
    }
    await clear();
  });
}

test('a failed key refresh on My trips cannot strand the previous draft after sign-out', async t => {
  const { page, url, click, field, saved, button, clear } = await setup(t);
  await page.goto(url);
  await click('Edit trip');
  await field('Trip name').fill('Clear after refresh');
  await saved();
  await page.reload();
  await button('Recover draft').waitFor();
  await page.evaluate(() => {
    SubtleCrypto.prototype.importKey = () => Promise.reject(new DOMException('Unavailable'));
  });
  await click('My trips');
  await button('Create my trip').waitFor();
  await click('Sign out');
  await page.waitForURL(origin + '/');
  await clear();
});

test('a second new form points to the recovery panel already visible in My trips', async t => {
  const { page, click, field, saved, button, writes } = await setup(t);
  await page.goto(home);
  await click('Create my trip');
  await field('Trip name').fill('Unfinished coast');
  await saved();
  await page.reload();
  await button('Recover draft').waitFor();
  await click('Create my trip');
  const message = await page.getByRole('dialog').getByRole('status').innerText();
  assert.match(message, /draft is above.*recover or discard/i);
  assert.doesNotMatch(message, /find the other/i);
  await click('Cancel');
  await click('Recover draft');
  assert.equal(await field('Trip name').inputValue(), 'Unfinished coast');
  assert.equal(writes().length, 0);
});

for (const reason of ['discard', 'expiry']) {
  test('the recovery panel moves keyboard focus to the heading on ' + reason, async t => {
    const { page, url, click, field, button, saved, clear, writes } = await setup(t);
    await page.clock.install();
    await page.goto(url);
    await click('Add activity');
    await field('Activity name').fill('Tide pools');
    await saved();
    await page.reload();
    const discard = button('Discard draft');
    await discard.focus();
    if (reason === 'discard') await discard.press('Enter');
    else await page.clock.fastForward(31 * 60000);
    await discard.waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(() => document.activeElement.tagName), 'H1');
    assert.match(await page.locator('#storage-status').innerText(), reason === 'discard' ? /draft discarded/i : /draft expired/i);
    await clear();
    assert.equal(writes().length, 0);
  });
}

test('WebKit pointer discard returns focus to the heading even if the button never took focus', async t => {
  const { page, url, click, field, button, saved, clear, writes } = await setup(t, webkit);
  await page.goto(url);
  await click('Add activity');
  await field('Activity name').fill('Pier');
  await saved();
  await page.reload();
  await button('Discard draft').click();
  await button('Discard draft').waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => document.activeElement.tagName), 'H1');
  await clear();
  assert.equal(writes().length, 0);
});
