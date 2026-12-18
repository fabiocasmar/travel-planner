import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { buildClient } from '../../scripts/build.mjs';
import { createMemoryTripStorage } from '../../src/storage/trips.mjs';
import { createTrip } from '../../src/domain/trips.mjs';
import { tripSummary } from '../plans.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const origin = 'https://planner.example.test';
const base = origin + '/planner/';

test('the hosted bundle exposes the full planner and trip-specific invitations without a local trip cache', async t => {
  const files = await buildClient(root, { hosted: true });
  assert.equal(files.has('example.js'), false);
  assert.match(files.get('index.html'), /connect-src 'self'/);
  assert.doesNotMatch(files.get('app.js'), /indexedDB|planner-session/);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 810 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(5000);
  const trips = createMemoryTripStorage();
  const demo = await trips.saveTrip(createTrip({ title: 'Example trip', destinations: ['Old port'] }));
  let loads = 0;
  const changes = [];
  let conflict = false, expired = false, signedOut = false;
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: value => { window.copied = value; } } });
  });
  await page.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    assert.equal(url.origin, origin);
    if (req.method() === 'GET') {
      if (url.pathname === '/' || url.pathname === '/shared/') return route.fulfill({ body: 'Signed out or shared' });
      const name = url.pathname.substring('/planner/'.length) || 'index.html';
      const types = { js: 'text/javascript', html: 'text/html', css: 'text/css', svg: 'image/svg+xml' };
      return route.fulfill({ contentType: types[name.split('.').at(-1)], body: files.get(name) });
    }
    assert.equal(req.method(), 'POST');
    if (url.pathname === '/logout') {
      signedOut = true;
      return route.fulfill({ status: 204 });
    }
    assert.equal(url.pathname, '/planner/api');
    const { action, trip, tripId, expectedRevision, input } = req.postDataJSON();
    if (expired) return route.fulfill({ status: 401 });
    switch (action) {
      case 'private': return route.fulfill({ json: { entries: [] } });
      case 'list': {
        const summaries = (await trips.listTrips()).map(tripSummary);
        // Older owner summaries predate the destination field.
        delete summaries.find(item => item.tripId === demo.tripId).destinations;
        return route.fulfill({ json: { pilotTripId: demo.tripId, trips: summaries } });
      }
      case 'load':
        loads++;
        return route.fulfill({ json: { trip: await trips.loadTrip(tripId) } });
      case 'save':
        if (conflict) return route.fulfill({ status: 409 });
        return route.fulfill({ json: { trip: await trips.saveTrip(trip, expectedRevision) } });
      case 'delete':
        await trips.deleteTrip(tripId, expectedRevision);
        return route.fulfill({ json: {} });
      case 'invitations':
        changes.push({ tripId, input });
        return route.fulfill({ json: { members: [] } });
      case 'select':
        changes.push({ tripId, action });
        return route.fulfill({ json: {} });
      default: throw new Error('Unexpected request');
    }
  });
  const click = name => page.getByRole('button', { name, exact: true }).click();
  const fill = (name, value) => page.getByLabel(name, { exact: true }).fill(value);
  const fits = async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.goto(base);
  await page.getByRole('button', { name: 'Example trip' }).waitFor();
  assert.match(await page.locator('#trips').innerText(), /Destinations not shown/);
  const search = page.getByRole('searchbox');
  await search.fill('Old port');
  await page.getByText(/Some destinations are unavailable/).waitFor();
  await search.fill('Example trip');
  assert.equal(loads, 0);
  await click('Example trip');
  await page.locator('.summary').filter({ hasText: 'Old port' }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Delete trip' }).count(), 0);
  await click('My trips');
  await click('Create my trip');
  await fill('Trip name', 'Weekend');
  await fill('Destinations', 'Bay, Harbor');
  await fill('Start date', '2030-08-01');
  await fill('End date', '2030-08-03');
  await fill('Currency', 'EUR');
  await fill('Budget', '50.00');
  await click('Create trip');
  await page.getByText('Saved to cloud', { exact: true }).waitFor();
  await click('Add activity');
  await fill('Activity name', 'Waterfront');
  await click('Save activity');
  await page.getByText('Waterfront', { exact: true }).first().waitFor();
  const overview = page.getByRole('region', { name: 'Trip overview' });
  assert.match(await overview.innerText(), /Missing prices/);
  await click('Add expense');
  await fill('Amount', '12.34');
  await fill('Description', 'Travel pass');
  await click('Save expense');
  await overview.getByText(/EUR\s*37\.66/).waitFor();
  const [, { tripId }] = await trips.listTrips();
  assert.equal(page.url(), base + '#trip=' + tripId);
  await page.reload();
  await page.getByText('Waterfront', { exact: true }).first().waitFor();
  assert.match(await overview.innerText(), /Paid · EUR\s*12\.34/);
  assert.match(await overview.innerText(), /EUR\s*37\.66/);
  assert.equal((await trips.loadTrip(tripId)).expenses[0].amountMinor, 1234);
  await page.getByLabel('Trip day').selectOption('1');
  await click('Manage access');
  await page.getByRole('link', { name: origin + '/#trip=' + tripId, exact: true }).waitFor();
  await fits();
  await click('Copy link');
  assert.equal(await page.evaluate(() => window.copied), origin + '/#trip=' + tripId);
  const email = ['guest', 'example.test'].join('@');
  await fill('Google account email', email);
  await page.getByRole('combobox', { name: 'Permission', exact: true }).selectOption('editor');
  await click('Invite');
  await page.getByText(/Invitation saved/).waitFor();
  assert.deepEqual(changes, [
    { tripId, input: { action: 'list' } },
    { tripId, input: { action: 'invite', email, role: 'editor', permissions: { spending: false, reservations: false } } },
  ]);
  conflict = true;
  await click('Edit trip');
  await fill('Trip name', 'Unsaved');
  await click('Save changes');
  await page.getByRole('dialog').getByText(/changed/).waitFor();
  await click('Cancel');
  assert.equal((await trips.loadTrip(tripId)).title, 'Weekend');
  await click('Open shared view');
  await page.waitForURL(origin + '/shared/');
  assert.deepEqual(changes.at(-1), { tripId, action: 'select' });
  await page.goto(base);
  await page.getByRole('button', { name: 'Weekend' }).waitFor();
  await fits();
  const beforeSearch = loads;
  const departures = page.getByRole('region', { name: 'Upcoming departures' });
  assert.match(await departures.innerText(), /Weekend/);
  await departures.getByRole('button', { name: /Prepare for departure/ }).click();
  await page.getByRole('button', { name: 'Add task', exact: true }).waitFor();
  assert.equal(await page.locator(':focus').innerText(), 'Prepare for departure');
  assert.equal(loads, beforeSearch + 1);
  await click('My trips');
  await page.getByRole('button', { name: 'Weekend', exact: true }).waitFor();
  await page.getByRole('searchbox').fill('harbor');
  assert.match(await page.locator('#trips').innerText(), /Bay.*Harbor/);
  assert.equal(await page.locator('#trips li').count(), 1);
  assert.equal(loads, beforeSearch + 1);
  assert.equal(await departures.count(), 0);
  await click('Weekend');
  await page.waitForURL(base + '#trip=' + tripId);
  expired = true;
  await click('Manage access');
  await page.waitForURL(origin + '/#trip=' + tripId);
  expired = false;
  await page.goto(base + '#trip=' + tripId);
  await click('Delete trip');
  await page.getByRole('dialog').getByText(/Guests lose access/).waitFor();
  await click('Confirm deletion');
  await page.getByRole('button', { name: 'Example trip' }).waitFor();
  assert.equal(page.url(), base);
  assert.deepEqual(await trips.listTrips(), [demo]);
  await click('Sign out');
  await page.waitForURL(origin + '/');
  assert.ok(signedOut);
  assert.deepEqual(errors, []);
});

test('usage follows an interrupted startup live and clears only after a confirmed sign-out', async t => {
  const files = await buildClient(root, { hosted: true });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  let release = Promise.withResolvers();
  const { shared } = await import('../../src/i18n/shared.mjs');
  const delayed = Promise.withResolvers();
  let logout = false;
  const requests = [];
  await page.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    assert.equal(url.origin, origin);
    // A 204 landing response lets us inspect counters before a document change.
    if (url.pathname === '/') return route.fulfill({ status: 204 });
    if (req.method() === 'GET') {
      const name = url.pathname.slice('/planner/'.length) || 'index.html';
      const types = { js: 'text/javascript', html: 'text/html', css: 'text/css', svg: 'image/svg+xml' };
      return route.fulfill({ contentType: types[name.split('.').at(-1)], body: files.get(name) });
    }
    requests.push(url.pathname);
    if (url.pathname === '/logout') {
      await delayed.promise;
      return route.fulfill({ status: logout ? 204 : 503 });
    }
    if (req.postDataJSON().action === 'list') return route.fulfill({ json: { trips: [] } });
    await release.promise;
    return route.abort('failed');
  });
  const button = name => page.getByRole('button', { name, exact: true });
  const dialog = page.getByRole('dialog', { name: 'Cloud usage' });
  const metric = label => dialog.locator('dl > div').filter({ hasText: label }).locator('dd');
  await page.goto(base);
  assert.ok(await button('Cloud usage').isVisible());
  await button('Cloud usage').click();
  await metric('Bytes received').filter({ hasText: /^12$/ }).waitFor();
  const explanation = dialog.getByText(/UTF-8/);
  await dialog.locator('summary').click();
  assert.ok(await explanation.isVisible());
  assert.ok(await dialog.getByText(/free quotas/i).isVisible());
  const guidance = await dialog.innerText();
  assert.match(guidance, /Firestore.*reads, writes and deletes.*daily/i);
  assert.match(guidance, /storage.*separate/i);
  assert.match(guidance, /Vercel Hobby.*transfer.*function invocations.*rolling/i);
  assert.match(guidance, /own schedules/i);
  assert.match(guidance, /cannot show remaining quota/i);
  assert.match(guidance, /In progress.*before reset/i);
  assert.equal(await metric('In progress').innerText(), '1');
  release.resolve();
  await page.getByText(/Could not load your trips/).waitFor();
  assert.equal(await metric('In progress').innerText(), '0');
  assert.equal(await metric('Failures').innerText(), '1');
  assert.equal(await metric('Timeouts').innerText(), '0');
  assert.equal(await metric('Bytes sent').innerText(), '37');
  assert.equal(await metric('Bytes received').innerText(), '12');
  await button('Close').click();
  const menu = page.locator('#language');
  const pendingSignOut = await button('Sign out').elementHandle();
  try {
    await button('Sign out').click();
    assert.ok(await button('Sign out').isDisabled());
    await menu.selectOption('es');
    const exit = button(shared['Sign out']);
    assert.ok(await exit.isDisabled());
    assert.ok(await pendingSignOut.evaluate(node => node.isConnected));
    assert.equal(await exit.innerText(), shared['Sign out']);
    assert.ok(await button(shared['Cloud usage']).isVisible());
    await exit.evaluate(node => node.click());
  } finally { delayed.resolve(); }
  const message = 'Sign-out was not confirmed. Check your connection and try again.';
  await page.getByText(shared[message], { exact: true }).waitFor();
  assert.equal(requests.filter(path => path === '/logout').length, 1);
  assert.ok(await button(shared['Sign out']).isEnabled());
  await menu.selectOption('en');
  await page.getByText(message, { exact: true }).waitFor();
  await button('Cloud usage').click();
  assert.equal(await metric('Requests').innerText(), '2');
  await button('Close').click();
  release = Promise.withResolvers();
  await page.reload();
  await button('Cloud usage').click();
  await metric('Bytes received').filter({ hasText: /^12$/ }).waitFor();
  await button('Reset counters').click();
  assert.equal(await metric('Requests').innerText(), '0');
  assert.equal(await metric('In progress').innerText(), '1');
  await button('Close').click();
  logout = true;
  await Promise.all([page.waitForResponse(origin + '/'), button('Sign out').click()]);
  await button('Cloud usage').click();
  assert.deepEqual(await dialog.locator('dd').allInnerTexts(), Array(6).fill('0'));
  release.resolve();
  await page.getByText(/Could not load your trips/).waitFor();
  assert.deepEqual(await dialog.locator('dd').allInnerTexts(), Array(6).fill('0'));
  assert.deepEqual(requests, ['/planner/api', '/planner/api', '/logout', '/planner/api', '/planner/api', '/logout']);
});

test('changing languages during a save keeps the pending status and translates its result', async t => {
  const { planner } = await import('../../src/i18n/planner.mjs');
  const { shared } = await import('../../src/i18n/shared.mjs');
  const files = await buildClient(root, { hosted: true });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(4000);
  const storage = createMemoryTripStorage();
  const trip = await storage.saveTrip(createTrip({ title: 'Language' }));
  const held = Promise.withResolvers();
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (req.method() === 'GET') {
      const name = url.pathname.slice('/planner/'.length) || 'index.html';
      const types = { js: 'text/javascript', html: 'text/html', css: 'text/css', svg: 'image/svg+xml' };
      return route.fulfill({ contentType: types[name.split('.').at(-1)], body: files.get(name) });
    }
    const data = req.postDataJSON();
    if (data.action === 'private') return route.fulfill({ json: { entries: [] } });
    if (data.action === 'list') return route.fulfill({ json: { pilotTripId: trip.tripId, trips: [tripSummary(trip)] } });
    if (data.action === 'load') return route.fulfill({ json: { trip } });
    if (data.action === 'save') {
      await held.promise;
      return route.fulfill({ json: { trip: await storage.saveTrip(data.trip, data.expectedRevision) } });
    }
    return route.abort();
  });
  await page.goto(base + '#trip=' + trip.tripId);
  const menu = page.locator('#language'), status = page.locator('#storage-status');
  try {
    await page.getByRole('button', { name: 'Archive', exact: true }).click();
    await status.filter({ hasText: 'Saving…' }).waitFor();
    await menu.selectOption('es');
    assert.equal(await status.innerText(), planner['Saving…']);
  } finally { held.resolve(); }
  await status.filter({ hasText: shared['Saved to cloud'] }).waitFor();
  await menu.selectOption('en');
  assert.equal(await status.innerText(), 'Saved to cloud');
  assert.equal(await page.locator('h1').innerText(), 'Language');
});

for (const action of ['My trips', 'Delete trip']) {
  test('switching languages during ' + action + ' cannot restore the old editor', async t => {
    const { planner } = await import('../../src/i18n/planner.mjs');
    const { shared } = await import('../../src/i18n/shared.mjs');
    const files = await buildClient(root, { hosted: true });
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 320, height: 760 } });
    page.setDefaultTimeout(4500);
    const storage = createMemoryTripStorage();
    const pilot = await storage.saveTrip(createTrip({ title: 'First' }));
    const trip = await storage.saveTrip(createTrip({ title: 'Leaving', relativeDays: 1 }));
    const pending = Promise.withResolvers(), release = Promise.withResolvers();
    const calls = [];
    await page.route('**/*', async route => {
      const req = route.request(), url = new URL(req.url());
      if (url.origin !== origin) return route.abort();
      if (req.method() === 'GET') {
        const name = url.pathname.slice('/planner/'.length) || 'index.html';
        const types = { js: 'text/javascript', html: 'text/html', css: 'text/css', svg: 'image/svg+xml' };
        return route.fulfill({ contentType: types[name.split('.').at(-1)], body: files.get(name) });
      }
      const input = req.postDataJSON();
      calls.push(input.action);
      if (input.action === 'private') return route.fulfill({ json: { entries: [] } });
      if (input.action === 'list') {
        if (calls.includes('load')) {
          pending.resolve();
          await release.promise;
        }
        return route.fulfill({ json: { pilotTripId: pilot.tripId, trips: (await storage.listTrips()).map(tripSummary) } });
      }
      if (input.action === 'load') return route.fulfill({ json: { trip } });
      if (input.action === 'delete') {
        await storage.deleteTrip(input.tripId, input.expectedRevision);
        return route.fulfill({ json: {} });
      }
      if (input.action === 'putPrivate') return route.fulfill({ json: {} });
      return route.abort();
    });
    await page.goto(base + '#trip=' + trip.tripId);
    const click = name => page.getByRole('button', { name, exact: true }).click();
    try {
      await click(action);
      if (action === 'Delete trip') await click('Confirm deletion');
      await pending.promise;
      for (const language of ['es', 'en', 'es']) {
        await page.locator('#language').selectOption(language);
        assert.equal(await page.locator('#workspace button').count(), 0);
        const name = language === 'es' ? planner['Duplicate trip'] : 'Duplicate trip';
        assert.equal(await page.getByRole('button', { name, exact: true }).count(), 0);
        assert.ok(await page.locator('#workspace').isHidden());
        assert.equal(await page.locator('h1').innerText(), language === 'es' ? planner['My trips'] : 'My trips');
        assert.equal(await page.locator('#storage-status').innerText(),
          language === 'es' ? shared['Loading your planner…'] : 'Loading your planner…');
        assert.equal(page.url(), base);
      }
    } finally { release.resolve(); }
    await page.getByRole('button', { name: pilot.title }).waitFor();
    assert.equal(await page.getByRole('button', { name: trip.title }).count(), action === 'Delete trip' ? 0 : 1);
    assert.equal(calls.filter(key => key === 'list').length, 2);
    assert.equal(calls.filter(key => key === 'load').length, 1);
    assert.equal(calls.filter(key => key === 'delete').length, Number(action === 'Delete trip'));
    assert.equal(calls.includes('save'), false);
  });
}

async function holdCopy(t, reject = false, pausePrivate = false, spanish) {
  const resume = Promise.withResolvers();
  t.after(() => resume.resolve());
  const text = key => spanish ? spanish[key] : key;
  const files = await buildClient(root, { hosted: true });
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 320, height: 740 }, hasTouch: true });
  page.setDefaultTimeout(5000);
  const trips = createMemoryTripStorage();
  const source = await trips.saveTrip(createTrip({ title: 'Original route', relativeDays: 2 }));
  const neighbor = await trips.saveTrip(createTrip({ title: 'Neighbor' }));
  const gate = Promise.withResolvers();
  const sent = Promise.withResolvers();
  const errors = [];
  let attempts = 0;
  t.after(async () => {
    gate.resolve();
    await browser.close();
    assert.deepEqual(errors, []);
  });
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    assert.equal(url.origin, origin);
    if (req.method() === 'GET') {
      const name = url.pathname.slice('/planner/'.length) || 'index.html';
      const types = { js: 'text/javascript', html: 'text/html', css: 'text/css', svg: 'image/svg+xml' };
      return route.fulfill({ contentType: types[name.split('.').at(-1)], body: files.get(name) });
    }
    const { action, tripId, options } = req.postDataJSON();
    if (action === 'private') {
      if (pausePrivate && attempts) await resume.promise;
      return route.fulfill({ json: { entries: [] } });
    }
    if (action === 'list') return route.fulfill({ json: { pilotTripId: source.tripId,
      trips: (await trips.listTrips()).map(tripSummary) } });
    if (action === 'load') return route.fulfill({ json: { trip: await trips.loadTrip(tripId) } });
    assert.equal(action, 'duplicate');
    attempts++;
    sent.resolve();
    await gate.promise;
    if (reject) return route.fulfill({ status: 503 });
    if (attempts > 1) return route.fulfill({ status: 409 });
    return route.fulfill({ json: { trip: await trips.duplicateTrip(source, options) } });
  });
  const button = name => page.getByRole('button', { name, exact: true });
  const dialog = page.getByRole('dialog', { name: text('Duplicate trip') });
  await page.goto(base + '#trip=' + source.tripId);
  if (spanish) {
    await button('Duplicate trip').waitFor();
    await page.locator('#language').selectOption('es');
  }
  await button(text('Duplicate trip')).tap();
  await page.getByLabel(text('Copy name'), { exact: true }).fill('New route');
  await button(text('Create private copy')).tap();
  await sent.promise;
  async function finish() {
    const reply = page.waitForResponse(response => response.request().method() === 'POST'
      && response.request().postDataJSON().action === 'duplicate');
    gate.resolve();
    await (await reply).finished();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(attempts, 1);
    assert.equal((await trips.listTrips()).length, reject ? 2 : 3);
  }
  return { page, dialog, button, finish, neighbor, resume };
}

test('a delayed copy blocks Cancel, Escape, repeat Enter and duplicate submit events', async t => {
  const { page, dialog, button, finish } = await holdCopy(t);
  assert.equal(await button('Cancel').isDisabled(), true);
  assert.equal(await button('Create private copy').isDisabled(), true);
  assert.equal(await dialog.locator('form').getAttribute('aria-busy'), 'true');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await dialog.locator('form').evaluate(form => form.requestSubmit());
  assert.ok(await dialog.isVisible());
  await finish();
  await page.getByRole('heading', { name: 'New route', level: 1 }).waitFor();
  assert.equal(await dialog.count(), 0);
});

test('a pending copy shows a visible in-dialog saving status', async t => {
  const { dialog, finish } = await holdCopy(t);
  const busy = dialog.getByRole('status').filter({ hasText: 'Creating private copy' });
  const visible = await busy.isVisible();
  await finish();
  assert.equal(visible, true);
});

for (const target of ['My trips', 'Neighbor']) test('a late hosted reply cannot replace ' + target, async t => {
  const { page, dialog, button, finish, neighbor } = await holdCopy(t);
  // Simulate a route teardown independently of the normal Escape/Cancel lock.
  await dialog.evaluate(node => node.close());
  await button('My trips').click();
  await button('Neighbor').waitFor();
  if (target === 'Neighbor') {
    await button('Neighbor').click();
    await page.getByRole('heading', { name: target, level: 1 }).waitFor();
  }
  await finish();
  assert.equal(await page.getByRole('heading', { level: 1 }).innerText(), target);
  assert.equal(page.url(), target === 'Neighbor' ? base + '#trip=' + neighbor.tripId : base);
  if (target === 'Neighbor') await button('My trips').click();
  await button('New route').waitFor();
});

for (const reject of [false, true]) test('a dismissed copy dialog still reports the outcome on its source · ' + reject, async t => {
  const { page, dialog, finish } = await holdCopy(t, reject);
  await dialog.evaluate(node => node.close());
  await finish();
  assert.equal(await page.getByRole('heading', { level: 1 }).innerText(), 'Original route');
  const outcome = page.locator(reject ? '#error' : '#storage-status');
  assert.match(await outcome.innerText(), reject ? /could not confirm.*my trips/i : /copy saved.*my trips/i);
});

for (const reject of [false, true]) test('a pending copy survives source re-entry and reports off-source · ' + reject, async t => {
  const { page, dialog, button, finish } = await holdCopy(t, reject);
  await dialog.evaluate(node => node.close());
  await dialog.waitFor({ state: 'hidden' });
  assert.ok(await button('Duplicate trip').isDisabled());
  await button('My trips').click();
  await button('Original route').click();
  await button('Duplicate trip').waitFor();
  assert.ok(await button('Duplicate trip').isDisabled());
  await button('My trips').click();
  await button('Neighbor').click();
  await page.getByRole('heading', { name: 'Neighbor', level: 1 }).waitFor();
  assert.ok(await button('Duplicate trip').isEnabled());
  await finish();
  const outcome = page.locator(reject ? '#error' : '#storage-status');
  assert.match(await outcome.innerText(), reject ? /could not confirm.*my trips/i : /copy saved.*my trips/i);
  assert.equal(await page.getByRole('heading', { level: 1 }).innerText(), 'Neighbor');
  await button('My trips').click();
  await button('Original route').click();
  await button('Duplicate trip').waitFor();
  assert.ok(await button('Duplicate trip').isEnabled());
});

for (const reject of [false, true]) {
  for (const current of ['Original route', 'Neighbor']) {
    const result = reject ? 'failure' : 'success';
    test('Spanish pending copy preserves the lock and translates ' + result + ' on ' + current, async t => {
      const { planner } = await import('../../src/i18n/planner.mjs');
      const { page, dialog, button, finish } = await holdCopy(t, reject, false, planner);
      const menu = page.locator('#language');
      const duplicate = button(planner['Duplicate trip']);
      assert.ok(await dialog.getByRole('status').filter({ hasText: planner['Creating private copy…'] }).isVisible());
      await dialog.evaluate(node => node.close());
      await dialog.waitFor({ state: 'hidden' });
      assert.ok(await duplicate.isDisabled());
      await page.locator('select[name=day]').selectOption('1');
      await menu.selectOption('en');
      assert.ok(await button('Duplicate trip').isDisabled());
      await menu.selectOption('es');
      assert.equal(await page.locator('select[name=day]').inputValue(), '1');
      assert.ok(await duplicate.isDisabled());
      await button(planner['My trips']).click();
      await button('Neighbor').click();
      await duplicate.waitFor();
      assert.ok(await duplicate.isEnabled());
      if (current === 'Original route') {
        await button(planner['My trips']).click();
        await button(current).click();
        await duplicate.waitFor();
        assert.ok(await duplicate.isDisabled());
      }
      await finish();
      const message = reject ? 'Could not confirm the copy. Check My trips before trying again.'
        : 'Copy saved. Open My trips to find it.';
      const outcome = page.locator(reject ? '#error' : '#storage-status');
      assert.equal(await outcome.innerText(), planner[message]);
      assert.ok(await outcome.isVisible());
      assert.ok(await duplicate.isEnabled());
      await menu.selectOption('en');
      assert.equal(await outcome.innerText(), message);
      assert.equal(await page.locator('h1').innerText(), current);
      assert.ok(await button('Duplicate trip').isEnabled());
    });
  }
}

test('finishing the first pending copy does not unlock the second trip', async t => {
  const { page, dialog, button, finish, neighbor } = await holdCopy(t);
  const second = Promise.withResolvers(), release = Promise.withResolvers();
  await page.route('**/planner/api', async route => {
    const body = route.request().postDataJSON();
    if (body.action !== 'duplicate') return route.fallback();
    second.resolve(body.tripId);
    await release.promise;
    return route.fulfill({ status: 503 });
  });
  const dismiss = async () => {
    await dialog.evaluate(node => node.close());
    await dialog.waitFor({ state: 'hidden' });
  };
  try {
    await dismiss();
    await button('My trips').click();
    await button('Neighbor').click();
    await button('Duplicate trip').click();
    await button('Create private copy').click();
    assert.equal(await second.promise, neighbor.tripId);
    await dismiss();
    await finish();
    assert.ok(await button('Duplicate trip').isDisabled());
    await page.locator('#language').selectOption('es');
    assert.ok(await page.locator('[data-duplicate-trip]').isDisabled());
  } finally {
    release.resolve();
  }
  await page.locator('#error').waitFor();
  assert.ok(await page.locator('[data-duplicate-trip]').isEnabled());
  assert.equal(await page.locator('h1').innerText(), neighbor.title);
});

for (const reject of [false, true]) test('copy outcome survives a library still awaiting preferences · ' + reject, async t => {
  const { page, dialog, button, finish, resume } = await holdCopy(t, reject, true);
  await dialog.evaluate(node => node.close());
  const library = page.waitForResponse(response => response.request().method() === 'POST'
    && response.request().postDataJSON().action === 'list');
  await button('My trips').click();
  await (await library).finished();
  await finish();
  resume.resolve();
  await button('Original route').waitFor();
  const message = page.locator(reject ? '#error' : '#storage-status');
  await message.filter({ hasText: reject ? /could not confirm.*my trips/i : /copy saved.*my trips/i }).waitFor({ timeout: 1500 });
  if (!reject) await button('New route').waitFor();
  assert.equal(await button('New route').count(), reject ? 0 : 1);
});

for (const reject of [false, true]) test('a delayed library reports a translated copy outcome · ' + reject, async t => {
  const { planner } = await import('../../src/i18n/planner.mjs');
  const { page, dialog, button, finish, resume } = await holdCopy(t, reject, true, planner);
  const menu = page.locator('#language');
  await dialog.evaluate(node => node.close());
  const library = page.waitForResponse(response => response.request().method() === 'POST'
    && response.request().postDataJSON().action === 'list');
  await button(planner['My trips']).click();
  await (await library).finished();
  await finish();
  await menu.selectOption('en');
  resume.resolve();
  await button('Original route').waitFor();
  const message = page.locator(reject ? '#error' : '#storage-status');
  const key = reject ? 'Could not confirm the copy. Check My trips before trying again.'
    : 'Copy saved. Open My trips to find it.';
  assert.equal(await message.innerText(), key);
  await menu.selectOption('es');
  assert.ok(await message.isVisible());
  assert.equal(await message.innerText(), planner[key]);
  if (!reject) await button('New route').waitFor();
  assert.equal(await button('New route').count(), reject ? 0 : 1);
  assert.equal(await page.locator('h1').innerText(), planner['My trips']);
});

test('a pasted trip link switches the current tab without replacing an unsaved editor', async t => {
  const files = await buildClient(root, { hosted: true });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 810 } });
  page.setDefaultTimeout(3500);
  const store = createMemoryTripStorage();
  const north = await store.saveTrip(createTrip({ title: 'North ridge', relativeDays: 2 }));
  const south = await store.saveTrip(createTrip({ title: 'South walk', relativeDays: 3 }));
  const loads = [], faults = [];
  page.on('pageerror', error => faults.push(error.message));
  await page.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (req.method() === 'GET') {
      const name = url.pathname.slice('/planner/'.length) || 'index.html';
      const types = { js: 'text/javascript', html: 'text/html', css: 'text/css', svg: 'image/svg+xml' };
      return route.fulfill({ contentType: types[name.split('.').at(-1)], body: files.get(name) });
    }
    const { action, tripId } = req.postDataJSON();
    if (action === 'list') return route.fulfill({ json: { pilotTripId: north.tripId, trips: (await store.listTrips()).map(tripSummary) } });
    if (action === 'private') return route.fulfill({ json: { entries: [] } });
    if (action !== 'load') return route.abort();
    loads.push(tripId);
    return route.fulfill({ json: { trip: await store.loadTrip(tripId) } });
  });
  const open = trip => page.goto(base + '#trip=' + trip.tripId);
  const title = name => page.getByRole('heading', { name, level: 1, exact: true }).waitFor();
  const button = name => page.getByRole('button', { name, exact: true });
  await open(north);
  await title(north.title);
  await page.locator('#language').selectOption('es');
  await open(south);
  await title(south.title);
  assert.equal(await page.locator('#language').inputValue(), 'es');
  await page.locator('#language').selectOption('en');
  await button('Edit trip').click();
  const field = page.getByLabel('Trip name', { exact: true });
  await field.fill('Not saved yet');
  await open(north);
  await page.waitForURL(base + '#trip=' + south.tripId);
  assert.equal(await field.inputValue(), 'Not saved yet');
  await button('Cancel').click();
  await open(north);
  await title(north.title);
  await page.goto(base + '#trip=unlisted');
  await title('My trips');
  // The heading changes immediately. Wait for the authorized list
  // before checking that the unknown destination has been cleared.
  await page.waitForURL(base);
  assert.equal(page.url(), base);
  assert.deepEqual(loads, [north.tripId, south.tripId, north.tripId]);
  assert.deepEqual(faults, []);
});
