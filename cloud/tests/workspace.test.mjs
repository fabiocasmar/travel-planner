import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildClient } from '../../scripts/build.mjs';
import { exportJWK, generateKeyPair } from 'jose';
import { createPilotConsent } from '../pilot-consent.mjs';
import { chromium } from 'playwright-core';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { createTrip } from '../../src/domain/trips.mjs';
import { createEmulatorAccess } from '../access.mjs';
import { createPilotHost } from '../pilot-host.mjs';
import { createPilotSessions } from '../pilot-sessions.mjs';
import { createWorkspace } from '../workspace.mjs';

const projectId = process.env.GCLOUD_PROJECT;
assert.equal(projectId, 'demo-planner-test');
assert.match(process.env.FIRESTORE_EMULATOR_HOST, /^127\.0\.0\.1:\d+$/);
const address = name => [name, 'example.test'].join('@');
const origin = 'https://trips.invalid';

async function setup(t, assets = new Map([['index.html', 'Owner planner'], ['app.js', 'planner']])) {
  const app = initializeApp({ projectId }, randomUUID());
  const db = getFirestore(app);
  const ownerUid = randomUUID(), guest = randomUUID(), outsider = randomUUID();
  const pilot = createTrip({ title: 'Original trip', relativeDays: 2 });
  const tripId = pilot.tripId;
  let clock = Date.now();
  const now = () => clock;
  const verify = async uid => ({
    uid, email: address(uid), email_verified: true, auth_time: Math.floor(clock / 1000),
    exp: Math.floor(clock / 1000) + 3600,
    firebase: { sign_in_provider: 'google.com', identities: { 'google.com': [uid] } },
  });
  const auth = { verifyIdToken: verify, getUserByEmail: async email => ({ uid: guest, email }) };
  const access = createEmulatorAccess({ app, verifyIdToken: verify });
  const sessions = createPilotSessions({ db, key: randomBytes(32), now });
  assets.set('guest.html', readFileSync(new URL('../guest.html', import.meta.url)));
  assets.set('guest.js', readFileSync(new URL('../guest.mjs', import.meta.url)));
  const google = createWorkspace({ db, auth, access, ownerUid, tripId, now, assets });
  const { publicKey } = await generateKeyPair('ES256');
  const remote = { db, issuer: 'https://issuer.invalid', jwks: { keys: [await exportJWK(publicKey)] },
    bindingKey: randomBytes(32), exchangeKey: randomBytes(32).toString('base64url'), createConsent: createPilotConsent };
  const site = createPilotHost({ origin, remote, access, sessions, tripId, allowedUids: [ownerUid], verify,
    google: { ...google, script: 'void 0' }, now, loginPage: { html: 'Sign in', csp: "default-src 'none'" } });
  await site.plans.migrate(ownerUid, pilot);
  const server = createServer((req, res) => {
    req.headers.host = 'trips.invalid';
    return site.handler(req, res);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { server.closeAllConnections(); server.close(); await deleteApp(app); });
  function client() {
    let cookie = '';
    const send = async (path, data, from = origin) => {
      const result = await fetch('http://127.0.0.1:' + server.address().port + path, {
        headers: { host: 'trips.invalid', origin: from, 'Content-Type': 'application/json', cookie },
        method: data ? 'POST' : 'GET', body: JSON.stringify(data), redirect: 'manual',
      });
      const changed = result.headers.get('set-cookie');
      if (changed) cookie = changed.split(';')[0];
      return result;
    };
    const api = value => send('/planner/api', value);
    const json = async value => {
      const response = await api(value);
      assert.equal(response.status, 200, value.action);
      return response.json();
    };
    return { send, api, json, login: token => send('/session', { token }) };
  }
  return { client, ownerUid, guest, outsider, tripId, advance: () => { clock += 2000; } };
}

test('a Google guest can open only the individually authorized trips and loses each grant independently', async t => {
  const { client, ownerUid, guest, outsider, tripId, advance } = await setup(t);
  const owner = client(), other = client();
  assert.equal((await owner.send('/planner/')).status, 401);
  assert.equal((await owner.api({ action: 'list' })).status, 401);
  assert.equal((await other.login(outsider)).status, 403);
  assert.equal((await owner.login(ownerUid)).status, 204);
  assert.equal((await owner.send('/')).headers.get('location'), '/planner/');
  assert.match(await (await owner.send('/planner/')).text(), /Owner planner/);
  assert.equal((await owner.send('/planner/api', { action: 'list' }, 'https://elsewhere.invalid')).status, 403);
  const create = async title => (await owner.json({ action: 'save',
    trip: createTrip({ title, relativeDays: 2 }), expectedRevision: null })).trip;
  const a = await create('First'), b = await create('Second');
  const invite = (id, role) => owner.json({ action: 'invitations', tripId: id,
    input: { action: 'invite', email: address(guest), role } });
  const revoke = id => owner.json({ action: 'invitations', tripId: id,
    input: { action: 'revoke', email: address(guest) } });
  await invite(a.tripId, 'viewer');
  await invite(b.tripId, 'editor');
  advance();
  assert.equal((await other.login(guest)).status, 204);
  assert.doesNotMatch(await (await other.send('/planner/')).text(), /Owner planner/);
  assert.equal((await other.send('/planner/app.js')).status, 404);
  const rows = (await other.json({ action: 'list' })).trips;
  assert.deepEqual(rows.map(r => r.title).sort(), ['First', 'Second']);
  assert.ok(rows.every(r => Object.keys(r).sort().join() === 'role,title,tripId'));
  for (const attempt of [{ action: 'select', tripId }, { action: 'load', tripId: a.tripId },
    { action: 'save', trip: b, expectedRevision: b.revision }, { action: 'private' },
    { action: 'invitations', tripId: a.tripId, input: { action: 'list' } }]) {
    assert.equal((await other.api(attempt)).status, 403);
  }
  const load = async () => (await other.send('/shared/api', { action: 'load' })).json();
  await other.json({ action: 'select', tripId: a.tripId });
  const first = await load();
  assert.equal(first.role, 'viewer');
  assert.ok(!first.features.includes('remoteMcp'));
  assert.equal((await other.send('/shared/api', { action: 'extension', scope: first.scope,
    input: { name: 'remoteMcp', input: { action: 'clients' } } })).status, 403);
  assert.equal(first.trip.tripId, a.tripId);
  assert.equal((await other.send('/shared/api', { action: 'apply', scope: first.scope, input: {} })).status, 403);
  await other.json({ action: 'select', tripId: b.tripId });
  const second = await load();
  assert.ok(!second.features.includes('remoteMcp'));
  await owner.json({ action: 'select', tripId: b.tripId });
  const own = await (await owner.send('/shared/api', { action: 'load' })).json();
  assert.equal(own.trip.tripId, b.tripId);
  assert.ok(own.features.includes('remoteMcp'));
  assert.equal(second.role, 'editor');
  assert.equal(second.trip.tripId, b.tripId);
  assert.equal((await other.send('/shared/api', { action: 'apply', scope: first.scope, input: {} })).status, 403);
  await revoke(a.tripId);
  assert.deepEqual((await other.json({ action: 'list' })).trips.map(r => r.title), ['Second']);
  assert.equal((await other.api({ action: 'select', tripId: a.tripId })).status, 403);
  await revoke(b.tripId);
  assert.equal((await other.send('/shared/api', { action: 'load' })).status, 401);
  assert.equal((await other.login(guest)).status, 403);
  assert.equal((await owner.json({ action: 'list' })).trips.length, 3);
});

test('the owner profile, private preferences and wishlist survive new sessions with write conflicts checked', async t => {
  const { client, ownerUid, tripId } = await setup(t);
  const owner = client();
  await owner.login(ownerUid);
  const put = { action: 'putPrivate', key: 'profile', revision: null, value: { language: 'English' } };
  const entry = await owner.json(put);
  assert.equal((await owner.api(put)).status, 409);
  await owner.json({ ...put, key: 'trip-' + tripId });
  await owner.json({ ...put, key: 'wishlist', value: [] });
  assert.equal((await owner.api({ ...put, key: 'trip-' + randomUUID() })).status, 403);
  assert.equal((await owner.api({ ...put, key: 'wishlist' })).status, 422);
  const next = client();
  await next.login(ownerUid);
  const { entries } = await next.json({ action: 'private' });
  assert.deepEqual(entries.find(v => v.key === 'profile'), entry);
  assert.equal(entries.length, 3);
  for (const prefix of ['weather-', 'operators-']) {
    assert.equal((await next.api({ ...put, key: prefix + randomUUID(), value: [] })).status, 403);
    await next.json({ ...put, key: prefix + tripId, value: [] });
    assert.equal((await next.api({ ...put, key: prefix + tripId, value: [] })).status, 409);
  }
  assert.equal((await next.api({ ...put, revision: entry.revision, value: {} })).status, 200);
});

test('a guest follows a private link, edits one itinerary and sees no other trip or owner controls', async t => {
  const { client, ownerUid, guest, advance } = await setup(t);
  const owner = client(), editor = client();
  await owner.login(ownerUid);
  const { trip } = await owner.json({ action: 'save',
    trip: createTrip({ title: 'Guest weekend', relativeDays: 2 }), expectedRevision: null });
  const { tripId } = trip;
  await owner.json({ action: 'invitations', tripId,
    input: { action: 'invite', email: address(guest), role: 'editor' } });
  advance();
  assert.equal((await editor.login(guest)).status, 204);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 375, height: 760 } });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  // Route the synthetic HTTPS origin to our loopback edge with a real session.
  await page.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    const data = request.method() === 'POST' ? request.postDataJSON() : undefined;
    try {
      const response = await editor.send(url.pathname, data);
      const headers = {};
      for (const key of ['content-type', 'content-security-policy']) {
        if (response.headers.has(key)) headers[key] = response.headers.get(key);
      }
      await route.fulfill({ status: response.status, headers, body: await response.text() });
    } catch { await route.abort().catch(() => {}); }
  });
  const button = name => page.getByRole('button', { name, exact: true });
  await page.goto(origin + '/planner/#trip=' + tripId);
  await page.waitForURL(origin + '/shared/');
  await page.getByRole('heading', { name: trip.title, level: 1 }).waitFor();
  assert.equal(page.url(), origin + '/shared/');
  assert.equal(await button('Manage access').count(), 0);
  await button('Add activity for day 1').click();
  await page.getByLabel('Activity name').fill('Museum garden');
  await button('Save activity').click();
  await page.getByText('Museum garden', { exact: true }).first().waitFor();
  const latest = await owner.json({ action: 'load', tripId });
  assert.equal(latest.trip.days[0].visits[0].name, 'Museum garden');
  await button('My trips').click();
  await button('Open to edit').waitFor();
  assert.equal(await page.getByText('Original trip').count(), 0);
  assert.equal(await button('Create my trip').count(), 0);
  assert.equal(await button('Cloud usage').count(), 0);
  assert.deepEqual(errors, []);
});

test('owner sees only this page’s API traffic across a saved trip, conflicting edit and counter reset', async t => {
  const assets = await buildClient(fileURLToPath(new URL('../../', import.meta.url)), { hosted: true });
  const { client, ownerUid } = await setup(t, assets);
  const owner = client();
  assert.equal((await owner.login(ownerUid)).status, 204);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 720 } });
  page.setDefaultTimeout(6000);
  const errors = [], actions = [];
  let sent = 0, received = 0;
  page.on('pageerror', error => errors.push(error.name));
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    const post = req.method() === 'POST';
    if (url.origin !== origin || (post ? url.pathname !== '/planner/api' : !url.pathname.startsWith('/planner/'))) {
      errors.push('Unexpected request');
      return route.abort();
    }
    const data = post ? req.postDataJSON() : undefined;
    const response = await owner.send(url.pathname, data);
    const body = Buffer.from(await response.arrayBuffer());
    if (post) {
      actions.push(data.action);
      sent += req.postDataBuffer().byteLength;
      received += body.byteLength;
    }
    return route.fulfill({ status: response.status, contentType: response.headers.get('content-type'), body });
  });
  const button = name => page.getByRole('button', { name, exact: true });
  const dialog = page.getByRole('dialog', { name: 'Cloud usage' });
  const totals = () => dialog.locator('dl > div').evaluateAll(rows => Object.fromEntries(
    rows.map(row => [row.querySelector('dt').innerText, Number(row.querySelector('dd').innerText.replaceAll(',', ''))])));
  await page.goto(origin + '/planner/');
  await button('Create my trip').waitFor();
  assert.ok(await button('Cloud usage').isVisible());
  await button('Cloud usage').click();
  await dialog.waitFor();
  assert.deepEqual(await totals(), {
    Requests: 2, 'In progress': 0, 'Bytes sent': sent, 'Bytes received': received, Failures: 0, Timeouts: 0,
  });
  assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth && document.documentElement.scrollWidth <= innerWidth));
  await page.keyboard.press('Escape');
  assert.ok(await button('Cloud usage').evaluate(node => node === document.activeElement));
  await button('Create my trip').click();
  await page.getByLabel('Trip name').fill('Café outing');
  await page.getByLabel('Currency', { exact: true }).fill('USD');
  await button('Create trip').click();
  await page.getByText('Saved to cloud', { exact: true }).waitFor();
  const tripId = page.url().split('#trip=')[1];
  // A second writer changes the same revision outside this page.
  const { trip } = await owner.json({ action: 'load', tripId });
  await owner.json({ action: 'save', trip: { ...trip, title: 'Another edit' }, expectedRevision: trip.revision });
  await button('Edit trip').click();
  await page.getByLabel('Trip name').fill('Unsaved trip');
  await button('Save changes').click();
  await page.getByRole('dialog').getByText(/saved version changed/).waitFor();
  await button('Cancel').click();
  await button('Cloud usage').click();
  assert.deepEqual(await totals(), {
    Requests: 4, 'In progress': 0, 'Bytes sent': sent, 'Bytes received': received, Failures: 1, Timeouts: 0,
  });
  const text = await dialog.innerText();
  for (const value of [tripId, ownerUid, 'Café outing', 'Unsaved trip', 'Another edit']) assert.ok(!text.includes(value));
  await button('Reset counters').click();
  assert.deepEqual(await totals(), {
    Requests: 0, 'In progress': 0, 'Bytes sent': 0, 'Bytes received': 0, Failures: 0, Timeouts: 0,
  });
  await button('Close').click();
  assert.deepEqual(actions.sort(), ['list', 'private', 'save', 'save']);
  assert.equal((await owner.json({ action: 'load', tripId })).trip.title, 'Another edit');
  assert.deepEqual(errors, []);
});

test('guest and owner reopen the same localized expense with unchanged dates, minor units and revision', async t => {
  const assets = await buildClient(fileURLToPath(new URL('../../', import.meta.url)), { hosted: true });
  const { client, ownerUid, guest, advance } = await setup(t, assets);
  const owner = client(), editor = client();
  assert.equal((await owner.login(ownerUid)).status, 204);
  const { trip } = await owner.json({ action: 'save', expectedRevision: null,
    trip: createTrip({ title: 'My trips', startDate: '2030-10-01', endDate: '2030-10-02', currency: 'EUR',
      participants: ['Zoë'] }) });
  const { tripId } = trip;
  await owner.json({ action: 'invitations', tripId,
    input: { action: 'invite', email: address(guest), role: 'editor' } });
  advance();
  assert.equal((await editor.login(guest)).status, 204);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const errors = [];
  async function open(session) {
    const page = await browser.newPage({ viewport: { width: 320, height: 720 }, hasTouch: true });
    page.setDefaultTimeout(6000);
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', async route => {
      const req = route.request(), url = new URL(req.url());
      if (url.origin !== origin) return route.abort();
      try {
        const response = await session.send(url.pathname, req.method() === 'POST' ? req.postDataJSON() : undefined);
        const headers = {};
        for (const key of ['content-type', 'content-security-policy']) {
          if (response.headers.has(key)) headers[key] = response.headers.get(key);
        }
        await route.fulfill({ status: response.status, headers, body: Buffer.from(await response.arrayBuffer()) });
      } catch { await route.abort().catch(() => {}); }
    });
    await page.goto(origin + '/planner/');
    return page;
  }
  const fits = async page => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const guestPage = await open(editor);
  const choice = guestPage.locator('#language');
  await guestPage.getByRole('button', { name: 'Open to edit' }).waitFor();
  await choice.selectOption('es');
  await fits(guestPage);
  assert.notEqual(await guestPage.locator('h1').innerText(), 'Shared with me');
  await guestPage.locator('#trips button').tap();
  await guestPage.waitForURL(origin + '/shared/');
  await guestPage.locator('#plan section').first().waitFor();
  assert.equal(await choice.inputValue(), 'es');
  assert.equal(await guestPage.locator('h1').innerText(), 'My trips');
  assert.equal(await guestPage.locator('.invitations').count(), 0);
  const button = guestPage.locator('#plan section').first().locator('button').last();
  assert.notEqual(await button.getAttribute('aria-label'), 'Add expense for day 1');
  await button.tap();
  const description = 'Café · ' + 'É'.repeat(170);
  await guestPage.locator('#draft input').first().fill(description);
  await guestPage.locator('#draft input').last().fill('14,25');
  await choice.selectOption('en');
  assert.equal(await guestPage.locator('#draft input').last().inputValue(), '14.25');
  assert.equal(await guestPage.locator('#draft input').first().inputValue(), description);
  await choice.selectOption('es');
  assert.equal(await guestPage.locator('#draft input').last().inputValue(), '14,25');
  await guestPage.locator('#draft button.primary').tap();
  await guestPage.getByText(description, { exact: true }).waitFor();
  await fits(guestPage);
  const saved = (await owner.json({ action: 'load', tripId })).trip;
  assert.equal(saved.expenses[0].amountMinor, 1425);
  assert.equal(saved.expenses[0].date, '2030-10-01');
  assert.equal(saved.expenses[0].description, description);
  await choice.selectOption('en');
  await guestPage.reload();
  await guestPage.getByText(description, { exact: true }).waitFor();
  assert.match(await guestPage.locator('#plan').innerText(), /14\.25/);
  await guestPage.close();
  const page = await open(owner);
  await page.locator('#trips').getByRole('button', { name: trip.title }).tap();
  await page.getByRole('button', { name: 'Edit expense' }).waitFor();
  await page.locator('#language').selectOption('es');
  await fits(page);
  assert.match(await page.locator('#section-costs').innerText(), /14,25/);
  await page.locator('#section-costs li').filter({ hasText: description }).first().locator('button').first().tap();
  assert.equal(await page.locator('[name=amount]').inputValue(), '14,25');
  assert.equal(await page.locator('[name=date]').inputValue(), '2030-10-01');
  await page.keyboard.press('Escape');
  await page.reload();
  await page.getByText(description, { exact: true }).waitFor();
  assert.equal(await page.locator('#language').inputValue(), 'es');
  await page.locator('#language').selectOption('en');
  assert.deepEqual((await owner.json({ action: 'load', tripId })).trip, saved);
  assert.deepEqual(errors, []);
});

for (const routeName of ['planner', 'shared']) {
  test('language switches preserve invite inputs and pending results in the ' + routeName, { timeout: 20000 }, async t => {
    const { shared } = await import('../../src/i18n/shared.mjs');
    const assets = await buildClient(fileURLToPath(new URL('../../', import.meta.url)), { hosted: true });
    const { client, ownerUid, guest, tripId } = await setup(t, assets);
    const owner = client();
    await owner.login(ownerUid);
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 360, height: 760 } });
    page.setDefaultTimeout(4500);
    const email = address(guest);
    const pending = Promise.withResolvers();
    const invitation = Promise.withResolvers();
    let inviteCount = 0;
    await page.route('**/*', async route => {
      const req = route.request(), url = new URL(req.url());
      if (url.origin !== origin) return route.abort();
      const body = req.method() === 'POST' ? req.postDataJSON() : undefined;
      const input = body?.action === 'invitations' ? body.input : body?.input?.input;
      try {
        const response = await owner.send(url.pathname, body);
        if (input?.action === 'invite') {
          inviteCount++;
          invitation.resolve();
          await pending.promise;
        }
        await route.fulfill({ status: response.status, contentType: response.headers.get('content-type'),
          body: Buffer.from(await response.arrayBuffer()) });
      } catch { await route.abort().catch(() => {}); }
    });
    await page.goto(origin + '/' + routeName + '/' + (routeName === 'planner' ? '#trip=' + tripId : ''));
    const menu = page.locator('#language');
    const click = name => page.getByRole('button', { name, exact: true }).click();
    await click('Manage access');
    await page.getByLabel('Google account email').fill(email);
    await page.getByLabel('Permission').selectOption('editor');
    await menu.selectOption('es');
    assert.equal(await page.getByLabel(shared['Google account email']).inputValue(), email);
    assert.equal(await page.getByLabel(shared.Permission).inputValue(), 'editor');
    try {
      await click(shared.Invite);
      await invitation.promise;
      await menu.selectOption('en');
      assert.equal(await page.getByLabel('Google account email').inputValue(), email);
      assert.ok(await page.getByLabel('Permission').isDisabled());
    } finally { pending.resolve(); }
    const success = 'Invitation saved. Share the sign-in link below.';
    await page.getByText(success, { exact: true }).waitFor();
    await menu.selectOption('es');
    await page.getByText(shared[success], { exact: true }).waitFor();
    const row = page.locator('#trip-invitations article');
    const remove = row.getByRole('button');
    assert.equal(await remove.getAttribute('aria-label'), shared['Remove {0}'].replace('{0}', email));
    await remove.click();
    assert.equal(await row.locator('p').innerText(), shared['Remove access for {0}?'].replace('{0}', email));
    await menu.selectOption('en');
    await row.getByText('Remove access for ' + email + '?').waitFor();
    await click('Cancel');
    assert.equal(await remove.getAttribute('aria-label'), 'Remove ' + email);
    await remove.click();
    await click('Confirm removal');
    await page.getByText('Access removed.').waitFor();
    await menu.selectOption('es');
    await page.getByText(shared['Access removed.']).waitFor();
    assert.equal(inviteCount, 1);
    assert.deepEqual((await owner.json({ action: 'invitations', tripId, input: { action: 'list' } })).members, []);
  });
}
