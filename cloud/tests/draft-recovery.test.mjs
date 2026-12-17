import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { buildClient } from '../../scripts/build.mjs';
import { createTrip, updateTrip } from '../../src/domain/trips.mjs';
import { createMemoryTripStorage } from '../../src/storage/trips.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const origin = 'https://planner.example.test';
const home = origin + '/planner/';
const assets = await buildClient(root, { hosted: true });

async function setup(t) {
  const browser = await chromium.launch();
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
  const control = { draftKey: randomBytes(32).toString('base64') };
  const url = home + '#trip=' + trip.tripId;
  await page.context().route('**/*', async route => {
    const req = route.request(), target = new URL(req.url());
    assert.equal(target.origin, origin);
    if (target.pathname === '/') return route.fulfill({ body: 'Sign in' });
    if (target.pathname === '/logout') return route.fulfill({ status: 204 });
    if (req.method() === 'GET') {
      const name = target.pathname.slice('/planner/'.length) || 'index.html';
      const types = { js: 'text/javascript', html: 'text/html', css: 'text/css', svg: 'image/svg+xml' };
      return route.fulfill({ contentType: types[name.split('.').at(-1)], body: assets.get(name) });
    }
    assert.equal(target.pathname, '/planner/api');
    const body = req.postDataJSON();
    requests.push(body);
    switch (body.action) {
      case 'private': return route.fulfill({ json: { entries: [], draftKey: control.draftKey } });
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
  const clear = async () => assert.equal(await storage(), '[{},{}]');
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
  const { page, db, url, trip, control, click, field, clear, writes } = await setup(t);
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
  await page.reload();
  await click('Recover draft');
  assert.equal(await field('Local time').inputValue(), '11:30');
  assert.equal(await field('Confirm change').isChecked(), false);
  await click('Cancel');
  await clear();
});

test('an interrupted split expense recovers dynamic inputs, validates normally and stays singular', async t => {
  const { page, db, url, trip, control, click, field, clear, writes } = await setup(t);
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
  await page.reload();
  await click('Recover draft');
  assert.equal(await field('Description').inputValue(), 'Boat rental');
  await click('Save expense');
  await page.getByText('Boat rental', { exact: true }).first().waitFor();
  assert.equal((await db.loadTrip(trip.tripId)).expenses.length, 1);
  await clear();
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
  const key = control.draftKey;
  control.draftKey = randomBytes(32).toString('base64');
  await page.reload();
  await button('Edit trip').waitFor();
  assert.equal(await button('Recover draft').count(), 0);
  assert.equal(await storage(), original);
  control.draftKey = key;
  await page.goto(home + '#trip=' + other.tripId);
  await page.reload();
  await click('Edit trip');
  assert.equal(await field('Trip name').inputValue(), other.title);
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
