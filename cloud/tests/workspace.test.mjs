import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { exportJWK, generateKeyPair } from 'jose';
import { createPilotConsent } from '../pilot-consent.mjs';
import { chromium } from 'playwright-core';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildClient } from '../../scripts/build.mjs';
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
  const google = createWorkspace({ db, auth, access, ownerUid, tripId, now, assets, draftSecret: randomBytes(32) });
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
    let cookie = '', reset = '';
    const send = async (path, data, from = origin) => {
      const result = await fetch('http://127.0.0.1:' + server.address().port + path, {
        headers: { host: 'trips.invalid', origin: from, 'Content-Type': 'application/json', cookie: [cookie, reset].filter(Boolean).join('; ') },
        method: data ? 'POST' : 'GET', body: JSON.stringify(data), redirect: 'manual',
      });
      for (const value of result.headers.getSetCookie()) {
        const pair = value.split(';')[0];
        if (pair.startsWith('__Host-draft-reset=')) reset = pair;
        else cookie = pair;
      }
      return result;
    };
    const api = value => send('/planner/api', value);
    const json = async value => {
      const response = await api(value);
      assert.equal(response.status, 200, value.action);
      return response.json();
    };
    return { send, api, json, expireCookie: () => { cookie = ''; }, login: token => send('/session', { token }) };
  }
  return { client, ownerUid, guest, outsider, tripId, advance: (duration = 2000) => { clock += duration; } };
}

test('only the verified owner receives the same draft key after the session expires', async t => {
  const { client, ownerUid, tripId, advance, guest } = await setup(t);
  const owner = client(), editor = client();
  const read = { action: 'private' };
  assert.equal((await owner.api(read)).status, 401);
  await owner.login(ownerUid);
  const first = await owner.json(read);
  assert.ok(typeof first.draftKey === 'string' && Buffer.from(first.draftKey, 'base64').length === 32);
  assert.deepEqual(first.entries, []);
  assert.equal(Object.hasOwn(await owner.json({ action: 'list' }), 'draftKey'), false);
  await owner.json({ action: 'invitations', tripId, input: { action: 'invite', email: address(guest), role: 'editor' } });
  advance();
  await editor.login(guest);
  assert.equal((await editor.api(read)).status, 403);
  for (const session of [owner, editor]) {
    const projection = await session.send('/shared/api', { action: 'load' });
    assert.equal(projection.status, 200);
    assert.ok(!(await projection.text()).includes(first.draftKey));
  }
  assert.equal((await owner.send('/logout', {}, 'https://elsewhere.invalid')).status, 403);
  assert.equal((await editor.send('/logout', {})).status, 204);
  assert.ok((await owner.json(read)).draftKey === first.draftKey);
  advance(31 * 60000);
  assert.equal((await owner.api(read)).status, 401);
  await owner.login(ownerUid);
  assert.ok((await owner.json(read)).draftKey === first.draftKey);
  const other = client();
  await other.login(ownerUid);
  assert.equal((await owner.send('/logout', {})).status, 204);
  const afterLogout = await other.json(read);
  assert.ok(afterLogout.draftKey !== first.draftKey);
  await owner.login(ownerUid);
  assert.ok((await owner.json(read)).draftKey === afterLogout.draftKey);
  const { scope } = await (await owner.send('/shared/api', { action: 'load' })).json();
  assert.equal((await owner.send('/shared/api', { action: 'signOut', scope, input: {} })).status, 200);
  assert.ok((await other.json(read)).draftKey !== afterLogout.draftKey);
});

async function routeSession(page, session, drop) {
  // Route the synthetic HTTPS origin to our loopback edge with a real session.
  await page.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    const data = request.method() === 'POST' ? request.postDataJSON() ?? {} : undefined;
    try {
      const response = await session.send(url.pathname, data);
      if (drop?.(data, response)) {
        await response.text();
        return route.abort();
      }
      const headers = {};
      for (const key of ['content-type', 'content-security-policy']) {
        if (response.headers.has(key)) headers[key] = response.headers.get(key);
      }
      await route.fulfill({ status: response.status, headers, body: await response.text() });
    } catch { await route.abort().catch(() => {}); }
  });
}

test('a signed-in owner recovers after expiry and can review a lost expense response without charging twice', async t => {
  const assets = await buildClient(fileURLToPath(new URL('../../', import.meta.url)), { hosted: true });
  const { client, ownerUid, advance } = await setup(t, assets);
  const owner = client();
  await owner.login(ownerUid);
  const { trip } = await owner.json({ action: 'save', expectedRevision: null,
    trip: createTrip({ title: 'Holiday', currency: 'EUR', startDate: '2032-05-02', endDate: '2032-05-03' }) });
  const url = origin + '/planner/#trip=' + trip.tripId;
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 375, height: 760 } });
  page.setDefaultTimeout(8000);
  const button = name => page.getByRole('button', { name, exact: true });
  let lost = false;
  await routeSession(page, owner, (data, response) => {
    if (!lost && data?.action === 'save' && response.status === 200) return lost = true;
  });
  await page.goto(url);
  await button('Add expense').click();
  await page.getByLabel('Description').fill('Boat ride');
  await page.getByLabel('Amount', { exact: true }).fill('15');
  advance(31 * 60000);
  await button('Save expense').click();
  await page.waitForURL(origin + '/#trip=' + trip.tripId);
  await owner.login(ownerUid);
  await page.goto(url);
  await button('Recover draft').click();
  assert.equal(await page.getByLabel('Description').inputValue(), 'Boat ride');
  await button('Save expense').click();
  await page.getByRole('alert').filter({ hasText: /No response/ }).waitFor();
  assert.ok(lost);
  await page.reload();
  await page.getByText(/trip changed/i).waitFor();
  assert.equal(await button('Recover draft').count(), 0);
  const saved = await owner.json({ action: 'load', tripId: trip.tripId });
  assert.deepEqual(saved.trip.expenses.map(item => item.amountMinor), [1500]);
  await button('Discard draft').click();
  await button('Edit trip').click();
  await page.getByLabel('Trip name').fill('Private unfinished title');
  await page.getByText(/Draft saved in this tab/).waitFor();
  await page.reload();
  await button('Recover draft').waitFor();
  await button('Open shared view').click();
  await page.waitForURL(origin + '/shared/');
  await page.getByRole('heading', { name: 'Holiday', level: 1 }).waitFor();
  assert.equal(await page.getByText(/Private unfinished title/).count(), 0);
  await button('Sign out').click();
  await page.getByText('Signed out', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => sessionStorage.length), 0);
});

for (const mode of ['fresh', 'expired', 'cookie removed']) test('a parked tab cannot recover after explicit logout with ' + mode + ' session', async t => {
  const assets = await buildClient(fileURLToPath(new URL('../../', import.meta.url)), { hosted: true });
  const { client, ownerUid, tripId, advance } = await setup(t, assets);
  const owner = client();
  await owner.login(ownerUid);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext();
  await context.addInitScript(() => { window.BroadcastChannel = undefined; });
  context.setDefaultTimeout(7000);
  const planner = await context.newPage(), second = await context.newPage();
  await routeSession(planner, owner);
  await routeSession(second, owner);
  const url = origin + '/planner/#trip=' + tripId;
  await planner.goto(url);
  await planner.getByRole('button', { name: 'Add activity' }).click();
  await planner.getByLabel('Activity name').fill('Unfinished visit');
  await planner.getByText(/Draft saved in this tab/).waitFor();
  await second.goto(origin + '/planner/');
  await second.getByRole('button', { name: 'Sign out' }).waitFor();
  advance(31 * 60000);
  await planner.getByRole('button', { name: 'Save activity' }).click();
  await planner.waitForURL(origin + '/#trip=' + tripId);
  await planner.getByText('Sign in', { exact: true }).waitFor();
  assert.ok(await planner.evaluate(() => sessionStorage.length > 0));
  if (mode === 'fresh') await owner.login(ownerUid);
  if (mode === 'cookie removed') owner.expireCookie();
  await second.getByRole('button', { name: 'Sign out' }).click();
  await second.waitForURL(origin + '/');
  await owner.login(ownerUid);
  await planner.goto(url);
  await planner.getByRole('button', { name: 'Add activity' }).waitFor();
  assert.equal(await planner.getByRole('button', { name: 'Recover draft' }).count(), 0);
  assert.equal(await planner.getByRole('button', { name: 'Discard draft' }).count(), 0);
  assert.equal(await planner.evaluate(() => sessionStorage.length), 0);
  assert.equal((await owner.json({ action: 'load', tripId })).trip.days[0].visits.length, 0);
});

async function checkSharedSignOut(t, fallback) {
  const assets = await buildClient(fileURLToPath(new URL('../../', import.meta.url)), { hosted: true });
  const { client, ownerUid, tripId } = await setup(t, assets);
  const owner = client();
  await owner.login(ownerUid);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext();
  context.setDefaultTimeout(6000);
  if (fallback) await context.addInitScript(() => { window.BroadcastChannel = undefined; });
  const planner = await context.newPage(), shared = await context.newPage();
  await routeSession(planner, owner);
  await routeSession(shared, owner);
  await planner.goto(origin + '/planner/#trip=' + tripId);
  await planner.getByRole('button', { name: 'Edit trip' }).click();
  await planner.getByLabel('Trip name').fill('Private title');
  await planner.getByText(/Draft saved in this tab/).waitFor();
  await shared.goto(origin + '/shared/');
  await shared.getByRole('heading', { name: 'Original trip', level: 1 }).waitFor();
  assert.equal(await shared.evaluate(() => sessionStorage.length), 0);
  await shared.getByRole('button', { name: 'Sign out' }).click();
  await shared.getByText('Signed out', { exact: true }).waitFor();
  await planner.waitForURL(origin + '/');
  assert.equal(await planner.evaluate(() => sessionStorage.length), 0);
  await owner.login(ownerUid);
  await planner.goto(origin + '/planner/#trip=' + tripId);
  await planner.getByRole('button', { name: 'Edit trip' }).waitFor();
  assert.equal(await planner.getByRole('button', { name: 'Recover draft' }).count(), 0);
  assert.equal(await planner.evaluate(() => localStorage.length), 0);
}

test('sign-out from a directly opened shared view clears an open owner planner draft in another tab',
  t => checkSharedSignOut(t, false));
test('shared sign-out also clears active editors without BroadcastChannel', t => checkSharedSignOut(t, true));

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
  await routeSession(page, editor);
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
  assert.deepEqual(errors, []);
});
