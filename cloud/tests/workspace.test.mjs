import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { pilotCases } from '../../scripts/pilot-fixtures.mjs';
import { buildClient } from '../../scripts/build.mjs';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { createPilotConsent } from '../pilot-consent.mjs';
import { chromium, webkit } from 'playwright-core';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore, Transaction, DocumentReference } from 'firebase-admin/firestore';
import { addVisit, addExpense, createTrip, updateTrip } from '../../src/domain/trips.mjs';
import { makeProposal } from '../../src/domain/proposals.mjs';
import { saveReservation } from '../../src/domain/reservations.mjs';
import { baseOf } from '../plans.mjs';
import { createEmulatorAccess } from '../access.mjs';
import { createPilotHost } from '../pilot-host.mjs';
import { createPilotSessions } from '../pilot-sessions.mjs';
import { createWorkspace } from '../workspace.mjs';

const projectId = process.env.GCLOUD_PROJECT;
assert.equal(projectId, 'demo-planner-test');
assert.match(process.env.FIRESTORE_EMULATOR_HOST, /^127\.0\.0\.1:\d+$/);
const address = name => [name, 'example.test'].join('@');
const origin = 'https://trips.invalid';

async function setup(t, assets = new Map([['index.html', 'Owner planner'], ['app.js', 'planner']]), options = {}) {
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
  const access = createEmulatorAccess({ app, verifyIdToken: verify, ...(options.guided && { now }) });
  const sessions = createPilotSessions({ db, key: randomBytes(32), now });
  assets.set('guest.html', readFileSync(new URL('../guest.html', import.meta.url)));
  assets.set('guest.js', readFileSync(new URL('../guest.mjs', import.meta.url)));
  const google = createWorkspace({ db, auth, access, ownerUid, tripId, now, assets, draftSecret: randomBytes(32) });
  const { publicKey, privateKey } = await generateKeyPair('ES256');
  const remote = { db, issuer: 'https://issuer.invalid', jwks: { keys: [await exportJWK(publicKey)] },
    bindingKey: randomBytes(32), exchangeKey: randomBytes(32).toString('base64url'), createConsent: createPilotConsent };
  const cleanupSecret = randomBytes(32).toString('base64url');
  const site = createPilotHost({ origin, remote: options.disabled ? undefined : remote, access, sessions, cleanupSecret, tripId, allowedUids: [ownerUid], verify,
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
    const cookies = new Map();
    const send = async (path, data, from = origin, cookie = [...cookies.values()].join('; ')) => {
      const result = await fetch('http://127.0.0.1:' + server.address().port + path, {
        headers: { host: 'trips.invalid', origin: from, 'Content-Type': 'application/json', cookie },
        method: data ? 'POST' : 'GET', body: JSON.stringify(data), redirect: 'manual',
      });
      for (const value of result.headers.getSetCookie()) {
        const pair = value.split(';')[0];
        const name = pair.split('=')[0];
        if (value.includes('Max-Age=0')) cookies.delete(name);
        else cookies.set(name, pair);
      }
      return result;
    };
    const api = value => send('/planner/api', value);
    const json = async value => {
      const response = await api(value);
      assert.equal(response.status, 200, value.action);
      return response.json();
    };
    return { send, api, json, cookies, expireCookie: () => cookies.delete('__Host-pilot'), login: token => send('/session', { token }) };
  }
  const sweep = key => fetch('http://127.0.0.1:' + server.address().port + '/planner/expire-trash', {
    headers: key ? { Authorization: 'Bearer ' + key } : {},
  });
  const assistant = loopbackAssistant(server, privateKey, remote);
  return { client, ownerUid, guest, outsider, tripId, sweep, cleanupSecret, assistant, ownerDoc: db.doc('plannerPrivate/' + ownerUid),
    items: db.collection('plannerTrash').doc(ownerUid).collection('items'), advance: (duration = 2000) => { clock += duration; } };
}

test('only the verified owner receives the same draft key after the session expires', async t => {
  const { client, ownerUid, tripId, advance, guest, outsider, ownerDoc } = await setup(t);
  const owner = client(), editor = client();
  const read = { action: 'private' };
  assert.equal((await owner.api(read)).status, 401);
  const marker = '__Host-draft-reset';
  const denied = await client().login(outsider);
  assert.equal(denied.status, 403);
  assert.deepEqual(denied.headers.getSetCookie(), []);
  const initial = await owner.login(ownerUid);
  assert.equal(initial.headers.getSetCookie().length, 2);
  const draftCookie = initial.headers.getSetCookie().find(value => value.startsWith(marker + '='));
  assert.match(draftCookie, /^__Host-draft-reset=[A-Za-z0-9_-]{43}; Path=\/; Secure; HttpOnly; SameSite=Strict$/);
  const original = owner.cookies.get(marker);
  const first = await owner.json(read);
  assert.ok(typeof first.draftKey === 'string' && Buffer.from(first.draftKey, 'base64').length === 32);
  assert.deepEqual(first.entries, []);
  assert.equal(Object.hasOwn(await owner.json({ action: 'list' }), 'draftKey'), false);
  await owner.json({ action: 'invitations', tripId, input: { action: 'invite', email: address(guest), role: 'editor' } });
  advance();
  await editor.login(guest);
  assert.equal(editor.cookies.has(marker), false);
  assert.equal((await editor.api(read)).status, 403);
  assert.equal((await owner.send('/planner/api', read, origin, original)).status, 401);
  const session = owner.cookies.get('__Host-pilot');
  for (const value of [session, session + '; ' + marker + '=bad', [session, original, original].join('; ')]) {
    const response = await owner.send('/planner/api', read, origin, value);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(body.entries, []);
    assert.equal(Object.hasOwn(body, 'draftKey'), false);
    assert.equal(Object.hasOwn(body, 'draftScope'), false);
  }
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
  owner.expireCookie();
  const renewal = await owner.login(ownerUid);
  assert.equal(renewal.headers.getSetCookie().length, 1);
  assert.ok(owner.cookies.get(marker) === original);
  assert.ok((await owner.json(read)).draftKey === first.draftKey);
  const other = client();
  await other.login(ownerUid);
  const separate = await other.json(read);
  assert.ok(separate.draftKey !== first.draftKey);
  assert.ok(separate.draftScope === first.draftScope);
  const before = (await ownerDoc.get()).data();
  const logout = await owner.send('/logout', {});
  assert.equal(logout.status, 204);
  assert.ok(logout.headers.getSetCookie().includes(marker + '=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0'));
  assert.equal(owner.cookies.size, 0);
  assert.deepEqual((await ownerDoc.get()).data(), before);
  assert.ok((await other.json(read)).draftKey === separate.draftKey);
  await owner.login(ownerUid);
  const renewed = await owner.json(read);
  assert.ok(owner.cookies.get(marker) !== original);
  assert.ok(renewed.draftKey !== first.draftKey && renewed.draftKey !== separate.draftKey);
  assert.ok(renewed.draftScope === first.draftScope);
  const { scope } = await (await owner.send('/shared/api', { action: 'load' })).json();
  assert.equal((await owner.send('/shared/api', { action: 'signOut', scope, input: {} })).status, 200);
  assert.equal(owner.cookies.size, 0);
  assert.ok((await other.json(read)).draftKey === separate.draftKey);
  assert.deepEqual((await ownerDoc.get()).data(), before);
});

test('failed session removal leaves both browser cookies intact until a successful retry', async t => {
  const { client, ownerUid } = await setup(t);
  const owner = client();
  await owner.login(ownerUid);
  const read = { action: 'private' };
  const { draftKey } = await owner.json(read);
  const failure = t.mock.method(DocumentReference.prototype, 'delete', async () => { throw new Error('Unavailable'); });
  const denied = await owner.send('/logout', {});
  failure.mock.restore();
  assert.equal(denied.status, 503);
  assert.deepEqual(denied.headers.getSetCookie(), []);
  assert.equal(owner.cookies.size, 2);
  assert.ok((await owner.json(read)).draftKey === draftKey);
  assert.equal((await owner.send('/logout', {})).status, 204);
  assert.equal(owner.cookies.size, 0);
  assert.equal((await owner.api(read)).status, 401);
});

async function routeSession(page, session, drop, nativeCookies = false) {
  // Route the synthetic HTTPS origin to our loopback edge with a real session.
  await page.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    const data = request.method() === 'POST' ? request.postDataJSON() ?? {} : undefined;
    try {
      const cookie = nativeCookies ? (await request.headerValue('cookie')) ?? '' : undefined;
      const response = await session.send(url.pathname, data, origin, cookie);
      if (drop?.(data, response)) {
        await response.text();
        return route.abort();
      }
      const headers = {};
      for (const key of ['content-type', 'content-security-policy']) {
        if (response.headers.has(key)) headers[key] = response.headers.get(key);
      }
      if (nativeCookies) {
        const set = response.headers.getSetCookie();
        if (set.length) headers['set-cookie'] = set.join('\n');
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

test('signing out on one device leaves a second browser draft available after reload and reauthentication', async t => {
  const assets = await buildClient(fileURLToPath(new URL('../../', import.meta.url)), { hosted: true });
  const { client, ownerUid, tripId, advance } = await setup(t, assets);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const url = origin + '/planner/#trip=' + tripId;
  async function device() {
    const context = await browser.newContext();
    const page = await context.newPage();
    page.setDefaultTimeout(7000);
    const owner = client();
    await routeSession(page, owner, undefined, true);
    // A local sign-in page substitutes for the Google popup. Chromium
    // accepts, sends and expires the actual host's Secure HttpOnly cookies.
    await page.route(origin + '/test-login', route => route.fulfill({ contentType: 'text/html', body: '<main></main>' }));
    const login = async () => {
      await page.goto(origin + '/test-login');
      const status = await page.evaluate(async token => (await fetch('/session', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }),
      })).status, ownerUid);
      assert.equal(status, 204);
      assert.equal(await page.evaluate(() => document.cookie), '');
      const cookies = await context.cookies();
      assert.equal(cookies.length, 2);
      for (const cookie of cookies) assert.ok(cookie.secure && cookie.httpOnly && cookie.sameSite === 'Strict');
      await page.goto(url);
      await page.getByRole('button', { name: 'Add activity' }).waitFor();
    };
    await login();
    return { page, owner, login };
  }
  const first = await device(), second = await device();
  const { page, owner } = second;
  const button = name => page.getByRole('button', { name, exact: true });
  await button('Add activity').click();
  await page.getByLabel('Activity name').fill('Private itinerary draft');
  await page.getByText(/Draft saved in this tab/).waitFor();
  await first.page.getByRole('button', { name: 'Sign out' }).click();
  await first.page.waitForURL(origin + '/');
  assert.equal((await first.page.context().cookies()).length, 0);
  await page.reload();
  await button('Add activity').waitFor();
  assert.equal(await button('Recover draft').count(), 1);
  await button('Recover draft').click();
  assert.equal(await page.getByLabel('Activity name').inputValue(), 'Private itinerary draft');
  await page.getByLabel('Activity name').fill('Later change');
  await page.getByText(/Draft saved in this tab/).waitFor();
  advance(31 * 60000);
  await page.context().clearCookies({ name: '__Host-pilot' });
  await button('Save activity').click();
  await page.waitForURL(origin + '/#trip=' + tripId);
  await second.login();
  await button('Recover draft').click();
  assert.equal(await page.getByLabel('Activity name').inputValue(), 'Later change');
  assert.equal((await owner.json({ action: 'load', tripId })).trip.days[0].visits.length, 0);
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
  // Sign out belongs to the static shell. Finish both authenticated
  // library reads before moving the server clock past the session limit.
  await second.getByRole('button', { name: 'Original trip', exact: true }).waitFor();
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
  assert.equal(owner.cookies.size, 0);
  await owner.login(ownerUid);
  await planner.goto(url);
  await planner.getByRole('button', { name: 'Add activity' }).waitFor();
  assert.equal(await planner.getByRole('button', { name: 'Recover draft' }).count(), 0);
  assert.equal(await planner.getByRole('button', { name: 'Discard draft' }).count(), 0);
  assert.equal(await planner.evaluate(() => sessionStorage.length), 0);
  assert.equal((await owner.json({ action: 'load', tripId })).trip.days[0].visits.length, 0);
});

async function checkSharedSignOut(t, fallback, expired = false) {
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
  if (expired) owner.expireCookie();
  await shared.getByRole('button', { name: 'Sign out' }).click();
  await shared.getByText('Signed out', { exact: true }).waitFor();
  assert.equal(owner.cookies.size, 0);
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
test('explicit shared sign-out still clears the browser when its session cookie has expired',
  t => checkSharedSignOut(t, false, true));


test('a committed deletion still succeeds if too little session time remains to switch trips', async t => {
  const { client, ownerUid, advance } = await setup(t);
  const owner = client();
  await owner.login(ownerUid);
  const { trip } = await owner.json({ action: 'save', trip: createTrip({ title: 'Last second' }), expectedRevision: null });
  await owner.json({ action: 'select', tripId: trip.tripId });
  advance(30 * 60000 - 500);
  const result = await owner.api({ action: 'delete', tripId: trip.tripId, expectedRevision: trip.revision });
  assert.equal(result.status, 200);
  assert.match(result.headers.get('set-cookie'), /Max-Age=0/);
  assert.equal((await owner.api({ action: 'list' })).status, 401);
  await owner.login(ownerUid);
  const { entries } = await owner.json({ action: 'trash' });
  assert.deepEqual(entries.map(row => row.title), ['Last second']);
});

test('failed deletion keeps the selected shared view and repeating a successful delete points to Trash', async t => {
  const { client, ownerUid, tripId } = await setup(t);
  const owner = client();
  await owner.login(ownerUid);
  const create = async title => (await owner.json({ action: 'save',
    trip: createTrip({ title, relativeDays: 1 }), expectedRevision: null })).trip;
  const remove = trip => ({ action: 'delete', tripId: trip.tripId, expectedRevision: trip.revision });
  const selected = async () => (await (await owner.send('/shared/api', { action: 'load' })).json()).trip.tripId;
  const active = await create('Keep selected');
  await owner.json({ action: 'select', tripId: active.tripId });
  for (let i = 0; i < 10; i++) await owner.json(remove(await create('Previous ' + i)));
  assert.equal((await owner.api(remove(active))).status, 507);
  assert.equal(await selected(), active.tripId);
  const [{ trashId }] = (await owner.json({ action: 'trash' })).entries;
  await owner.json({ action: 'purgeTrash', trashId, confirmed: true });
  await owner.json(remove(active));
  assert.equal(await selected(), tripId);
  assert.equal((await owner.api(remove(active))).status, 410);
  assert.equal((await owner.api(remove({ ...active, tripId: randomUUID() }))).status, 403);
});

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
  await button('Open to edit · ' + trip.title).waitFor();
  assert.equal(await page.getByText('Original trip').count(), 0);
  assert.equal(await button('Create my trip').count(), 0);
  assert.equal(await button('Cloud usage').count(), 0);
  assert.equal(await button('Trash').count(), 0);
  assert.deepEqual(errors, []);
});

test('the hosted owner can duplicate a shared trip once even after a lost reply', async t => {
  const assets = await buildClient(fileURLToPath(new URL('../../', import.meta.url)), { hosted: true });
  const { client, ownerUid, guest, tripId, advance } = await setup(t, assets);
  const owner = client(), other = client();
  await owner.login(ownerUid);
  await owner.json({ action: 'invitations', tripId, input: { action: 'invite', email: address(guest), role: 'editor' } });
  advance();
  assert.equal((await other.login(guest)).status, 204);
  const before = await owner.json({ action: 'load', tripId });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 800 } });
  page.setDefaultTimeout(6500);
  const attempts = [];
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    assert.equal(url.origin, origin);
    const data = req.method() === 'POST' ? req.postDataJSON() : undefined;
    const response = await owner.send(url.pathname, data);
    const body = Buffer.from(await response.arrayBuffer());
    if (data?.action === 'duplicate') {
      assert.deepEqual(Object.keys(data).sort(), ['action', 'expectedRevision', 'options', 'tripId']);
      attempts.push(data.options.attemptId);
      if (attempts.length === 1) {
        assert.equal(response.status, 200);
        return route.abort();
      }
    }
    return route.fulfill({ status: response.status, contentType: response.headers.get('content-type'), body });
  });
  const button = name => page.getByRole('button', { name, exact: true });
  const url = origin + '/planner/#trip=' + tripId;
  await page.goto(url);
  await button('Duplicate trip').click();
  await page.getByLabel('Copy name', { exact: true }).fill('https://example.invalid/');
  await button('Create private copy').click();
  await page.getByRole('dialog').getByRole('alert').filter({ hasText: /Remove contact/ }).waitFor({ timeout: 2200 });
  assert.deepEqual(attempts, []);
  await page.getByLabel('Copy name', { exact: true }).fill('Quiet trip');
  await page.getByLabel('New start date').fill('2032-02-29');
  await button('Create private copy').click();
  const dialog = page.getByRole('dialog');
  const alert = dialog.getByRole('alert');
  await alert.filter({ hasText: /No response/ }).waitFor();
  assert.match(await alert.innerText(), /retry here with the same choices/i);
  assert.doesNotMatch(await alert.innerText(), /reload/i);
  // The initial attempt committed. Changing a field cannot create a
  // second plan from the same dialog after its response was lost.
  await page.getByLabel('Copy name', { exact: true }).fill('Changed after timeout');
  await button('Create private copy').click();
  await dialog.getByRole('alert').filter({ hasText: /may already exist.*My trips/ }).waitFor();
  assert.equal(attempts.length, 2);
  assert.ok(attempts[0]);
  assert.equal(attempts[1], attempts[0]);
  await button('Cancel').click();
  await button('My trips').click();
  await button('Quiet trip').click();
  await page.getByRole('heading', { name: 'Quiet trip', level: 1 }).waitFor();
  assert.match(await page.locator('.summary').innerText(), /2032-02-29.*2032-03-01/);
  await button('Edit trip').click();
  await page.getByLabel('Trip name', { exact: true }).fill('Independent');
  await button('Save changes').click();
  await page.getByRole('heading', { name: 'Independent', level: 1 }).waitFor();
  const { trips } = await owner.json({ action: 'list' });
  assert.equal(trips.length, 2);
  const id = trips.find(row => row.title === 'Independent').tripId;
  assert.deepEqual((await other.json({ action: 'list' })).trips.map(row => row.tripId), [tripId]);
  assert.equal((await other.api({ action: 'select', tripId: id })).status, 403);
  assert.equal((await other.api({ action: 'duplicate', tripId })).status, 403);
  assert.deepEqual(await owner.json({ action: 'load', tripId }), before);
  await button('My trips').click();
  await button('Original trip').click();
  await page.getByRole('heading', { name: 'Original trip', level: 1 }).waitFor();
  await button('Duplicate trip').click();
  await page.getByLabel('Copy name', { exact: true }).fill('Relative copy');
  await button('Create private copy').click();
  await page.getByRole('heading', { name: 'Relative copy', level: 1 }).waitFor();
  assert.ok(attempts[2]);
  assert.notEqual(attempts[2], attempts[0]);
  assert.match(await page.locator('.summary').innerText(), /No dates yet/);
  assert.notEqual(page.url(), url);
  assert.equal((await owner.json({ action: 'list' })).trips.length, 3);

  // Another session changes the source while the owner reviews a copy.
  await button('My trips').click();
  await button('Original trip').click();
  await button('Duplicate trip').click();
  await page.getByLabel('Copy name', { exact: true }).fill('Updated copy');
  await owner.json({ action: 'save', expectedRevision: before.trip.revision,
    trip: updateTrip(before.trip, { title: 'Latest original', relativeDays: 3 }) });
  await button('Create private copy').click();
  await alert.filter({ hasText: /original changed/i }).waitFor();
  assert.match(await alert.innerText(), /reopen the original trip/i);
  assert.equal((await owner.json({ action: 'list' })).trips.length, 3);
  await button('Cancel').click();
  await button('My trips').click();
  await button('Latest original').click();
  await button('Duplicate trip').click();
  await page.getByLabel('Copy name', { exact: true }).fill('Updated copy');
  await dialog.getByText(/3 days/).waitFor();
  await button('Create private copy').click();
  await page.getByRole('heading', { name: 'Updated copy', level: 1 }).waitFor();
  assert.equal((await owner.json({ action: 'list' })).trips.length, 4);
});

test('the owner and a shared editor resolve a competing rename on one fresh revision', async t => {
  const assets = await buildClient(fileURLToPath(new URL('../../', import.meta.url)), { hosted: true });
  const { client, ownerUid, guest, advance } = await setup(t, assets);
  const owner = client(), editor = client();
  await owner.login(ownerUid);
  const { trip } = await owner.json({ action: 'save', expectedRevision: null,
    trip: createTrip({ title: 'Coast', relativeDays: 2 }) });
  const { tripId } = trip;
  await owner.json({ action: 'invitations', tripId, input: { action: 'invite', email: address(guest), role: 'editor' } });
  advance();
  await editor.login(guest);
  await editor.json({ action: 'select', tripId });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const planner = await browser.newPage({ viewport: { width: 375, height: 760 } });
  const shared = await browser.newPage({ viewport: { width: 360, height: 780 } });
  for (const page of [planner, shared]) page.setDefaultTimeout(8000);
  await routeSession(planner, owner);
  await routeSession(shared, editor);
  const click = (page, name) => page.getByRole('button', { name, exact: true }).click();
  await shared.goto(origin + '/shared/');
  await click(shared, 'Add activity for day 1');
  await shared.getByLabel('Activity name').fill('Beach');
  await click(shared, 'Save activity');
  await shared.getByText('Beach', { exact: true }).waitFor();
  await planner.goto(origin + '/planner/#trip=' + tripId);
  await click(planner, 'Edit activity');
  await planner.getByLabel('Activity name').fill('Pier');
  await click(shared, 'Rename Beach');
  await shared.getByLabel('Activity name').fill('Harbor');
  await click(shared, 'Save activity');
  await shared.getByText('Harbor', { exact: true }).waitFor();
  await click(planner, 'Save activity');
  const review = planner.getByRole('table', { name: 'Review changes' });
  await review.getByText('Harbor').waitFor();
  await review.getByText('Pier').waitFor();
  assert.equal(await shared.getByText('Pier').count(), 0);
  const before = (await owner.json({ action: 'load', tripId })).trip;
  assert.equal(before.days[0].visits[0].name, 'Harbor');
  await planner.getByLabel('Use mine for Activity name').check();
  await click(planner, 'Reapply reviewed changes');
  await planner.getByText(/Review your changes before saving/).waitFor();
  await click(planner, 'Save activity');
  await planner.getByText('Pier', { exact: true }).first().waitFor();
  await shared.getByText('Pier', { exact: true }).waitFor();
  const after = (await owner.json({ action: 'load', tripId })).trip;
  const projection = await (await editor.send('/shared/api', { action: 'load' })).json();
  assert.equal(after.revision, before.revision + 1);
  assert.equal(projection.trip.revision, after.revision);
  for (const current of [after, projection.trip]) {
    assert.deepEqual(current.days[0].visits.map(v => [v.visitId, v.name]), [[before.days[0].visits[0].visitId, 'Pier']]);
  }
  assert.equal((await editor.api({ action: 'load', tripId })).status, 403);
});

test('a second session removes the edit target and sees one payment after a dropped owner response', async t => {
  const assets = await buildClient(fileURLToPath(new URL('../../', import.meta.url)), { hosted: true });
  const { client, ownerUid, guest, advance } = await setup(t, assets);
  const owner = client(), editor = client();
  await owner.login(ownerUid);
  const { trip } = await owner.json({ action: 'save', expectedRevision: null,
    trip: createTrip({ title: 'Weekend', currency: 'EUR', startDate: '2030-09-09', endDate: '2030-09-10' }) });
  const { tripId } = trip;
  await owner.json({ action: 'invitations', tripId, input: { action: 'invite', email: address(guest), role: 'editor',
      permissions: { spending: true, reservations: false } } });
  advance();
  await editor.login(guest);
  await editor.json({ action: 'select', tripId });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const planner = await browser.newPage(), shared = await browser.newPage();
  for (const page of [planner, shared]) page.setDefaultTimeout(8000);
  let payments = 0;
  await routeSession(planner, owner, (body, response) => {
    if (body?.action !== 'save' || !body.trip.expenses.length) return false;
    payments++;
    return response.status === 200;
  });
  await routeSession(shared, editor);
  const click = (page, name) => page.getByRole('button', { name, exact: true }).click();
  await shared.goto(origin + '/shared/');
  await click(shared, 'Add activity for day 1');
  await shared.getByLabel('Activity name').fill('Ferry');
  await click(shared, 'Save activity');
  await shared.getByText('Ferry', { exact: true }).waitFor();
  await planner.goto(origin + '/planner/#trip=' + tripId);
  await click(planner, 'Edit activity');
  await planner.getByLabel('Activity name').fill('Late ferry');
  await click(shared, 'Undo last edit');
  await click(shared, 'Confirm undo');
  await shared.getByText('Ferry', { exact: true }).waitFor({ state: 'hidden' });
  await planner.evaluate(() => window.dispatchEvent(new Event('focus')));
  await planner.getByText(/moved, removed or completed/).waitFor();
  assert.equal(await planner.getByRole('button', { name: 'Reapply reviewed changes' }).count(), 0);
  await click(planner, 'Discard draft and reload');
  await planner.getByText('This day is open.').waitFor();
  await click(planner, 'Add expense');
  await planner.getByLabel('Description').fill('Boat fare');
  await planner.getByLabel('Amount', { exact: true }).fill('7.25');
  await click(planner, 'Save expense');
  await planner.getByText(/already saved/).waitFor();
  await shared.getByText('Boat fare', { exact: true }).waitFor();
  await planner.reload();
  await click(planner, 'Compare changes');
  await planner.getByText(/already saved/).waitFor();
  await click(planner, 'Discard draft and reload');
  await planner.getByText('Boat fare', { exact: true }).first().waitFor();
  const current = (await owner.json({ action: 'load', tripId })).trip;
  assert.equal(payments, 1);
  assert.deepEqual(current.days[0].visits, []);
  assert.deepEqual(current.expenses.map(item => item.amountMinor), [725]);
  assert.equal(current.revision, trip.revision + 3);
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
  await page.getByRole('table', { name: 'Review changes' }).waitFor();
  await button('Cancel').click();
  await button('Cloud usage').click();
  assert.deepEqual(await totals(), {
    Requests: 5, 'In progress': 0, 'Bytes sent': sent, 'Bytes received': received, Failures: 1, Timeouts: 0,
  });
  const text = await dialog.innerText();
  for (const value of [tripId, ownerUid, 'Café outing', 'Unsaved trip', 'Another edit']) assert.ok(!text.includes(value));
  await button('Reset counters').click();
  assert.deepEqual(await totals(), {
    Requests: 0, 'In progress': 0, 'Bytes sent': 0, 'Bytes received': 0, Failures: 0, Timeouts: 0,
  });
  await button('Close').click();
  assert.deepEqual(actions.sort(), ['list', 'load', 'private', 'save', 'save']);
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
    input: { action: 'invite', email: address(guest), role: 'editor',
      permissions: { spending: true, reservations: false } } });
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
  const { shared } = await import('../../src/i18n/shared.mjs');
  const button = guestPage.getByRole('button', { name: shared['Add expense for day '] + '1', exact: true });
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
    const remove = row.getByRole('button', { name: shared['Remove {0}'].replace('{0}', email), exact: true })
      .or(row.getByRole('button', { name: 'Remove ' + email, exact: true }));
    assert.ok(await row.getByRole('button', { name: shared['Change access for {0}'].replace('{0}', email), exact: true }).isVisible());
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

test('owner restores a private trip on a phone, old guest sessions stay revoked and permanent removal needs confirmation', async t => {
  const assets = await buildClient(fileURLToPath(new URL('../../', import.meta.url)), { hosted: true });
  const { client, ownerUid, guest, advance } = await setup(t, assets);
  const owner = client(), editor = client();
  await owner.login(ownerUid);
  const { trip } = await owner.json({ action: 'save', trip: createTrip({ title: 'Island walk', relativeDays: 1 }),
    expectedRevision: null });
  const { tripId } = trip;
  await owner.json({ action: 'putPrivate', key: 'trip-' + tripId, value: { interests: 'Harbor walks' }, revision: null });
  await owner.json({ action: 'invitations', tripId, input: { action: 'invite', email: address(guest), role: 'editor' } });
  advance();
  await editor.login(guest);
  const shared = () => editor.send('/shared/api', { action: 'load' });
  const stale = await (await shared()).json();
  assert.equal(stale.role, 'editor');
  for (const action of ['trash', 'restoreTrash', 'purgeTrash']) assert.equal((await editor.api({ action })).status, 403);
  await owner.json({ action: 'select', tripId });

  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 730 } });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.name));
  let interrupted = false;
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    const data = req.method() === 'POST' ? req.postDataJSON() : undefined;
    if (interrupted && data?.action === 'restoreTrash') return route.abort();
    const response = await owner.send(url.pathname, data);
    return route.fulfill({ status: response.status, contentType: response.headers.get('content-type'),
      body: Buffer.from(await response.arrayBuffer()) });
  });
  const button = name => page.getByRole('button', { name, exact: true });
  const click = name => button(name).click();
  const bin = page.getByRole('dialog', { name: 'Trash', exact: true });
  const moveToTrash = async () => {
    await click('Delete trip');
    await page.getByRole('dialog').getByText(/30 days/).waitFor();
    await click('Confirm deletion');
    await button('Original trip').waitFor();
    assert.equal(await button(trip.title).count(), 0);
    await click('Trash');
    await bin.getByText(trip.title, { exact: true }).waitFor();
  };
  await page.goto(origin + '/planner/#trip=' + tripId);
  const watch = editor.send('/shared/api', { action: 'watch', scope: stale.scope,
    input: { revision: stale.trip.revision, role: stale.role } });
  await moveToTrash();
  assert.equal((await watch).status, 401);
  assert.equal((await shared()).status, 401);
  assert.match(await bin.innerText(), /30 days/);
  assert.match(await bin.innerText(), /Restore until/);
  assert.doesNotMatch(await bin.innerText(), /Harbor walks/);
  assert.ok(await bin.evaluate(node => node.scrollWidth <= node.clientWidth));
  interrupted = true;
  await click('Restore trip');
  await bin.getByRole('alert').filter({ hasText: /connection/ }).waitFor();
  interrupted = false;
  await click('Restore trip');
  await click(trip.title);
  await click('Trip preferences');
  assert.equal(await page.getByLabel('Interests', { exact: true }).inputValue(), 'Harbor walks');
  await click('Cancel');
  assert.deepEqual((await owner.json({ action: 'invitations', tripId, input: { action: 'list' } })).members, []);
  assert.equal((await shared()).status, 401);
  assert.equal((await editor.send('/shared/api', { action: 'apply', scope: stale.scope, input: {} })).status, 401);
  assert.equal((await editor.login(guest)).status, 403);
  await moveToTrash();
  await click('Delete forever');
  await click('Cancel');
  const { entries } = await owner.json({ action: 'trash' });
  assert.equal(entries.length, 1);
  await click('Delete forever');
  await click('Confirm permanent deletion');
  await bin.getByText(/Trash is empty/).waitFor();
  assert.equal((await owner.api({ action: 'restoreTrash', trashId: entries[0].trashId })).status, 410);
  await page.keyboard.press('Escape');
  assert.ok(await button('Trash').evaluate(node => node === document.activeElement));
  await page.reload();
  await click('Trash');
  await bin.getByText(/Trash is empty/).waitFor();
  assert.deepEqual(errors, []);
});

test('measured library reads include sessions, membership and collection access on all refresh paths', async t => {
  const { client, ownerUid } = await setup(t);
  const owner = client(), other = client();
  await owner.login(ownerUid);
  await other.login(ownerUid);
  const make = title => owner.json({ action: 'save', trip: createTrip({ title }), expectedRevision: null });
  const { trip } = await make('North');
  await make('South');
  // Delegate to the real emulator SDK. Count reads at one layer only.
  // Empty queries still require a read. Each session is a DocumentReference
  // get outside a transaction. Transactional getAll covers membership.
  const counts = {};
  for (const [prototype, key, group] of [[DocumentReference.prototype, 'get', 'session'],
    [Transaction.prototype, 'getAll', 'membership'], [Transaction.prototype, 'get', 'data']]) {
    const read = prototype[key];
    t.mock.method(prototype, key, async function (...args) {
      const result = await read.apply(this, args);
      counts[group] += Array.isArray(result) ? result.length : Math.max(1, result.size ?? 1);
      return result;
    });
  }
  async function measure(name, input) {
    Object.assign(counts, { session: 0, membership: 0, data: 0 });
    const value = await owner.json(input);
    const total = counts.data + counts.membership + counts.session;
    console.log('Measured', name, JSON.stringify(counts), 'total', total,
      'request', Buffer.byteLength(JSON.stringify(input)), 'response', Buffer.byteLength(JSON.stringify(value)));
    assert.equal(counts.session, 1);
    assert.equal(counts.membership, 10);
    return { value, total, data: counts.data };
  }
  const cold = await measure('cold', { action: 'list' });
  const poll = { action: 'list', manifest: { stamp: cold.value.stamp,
    revisions: cold.value.trips.map(row => [row.tripId, row.revision]) } };
  const warm = await measure('warm', poll);
  assert.equal(warm.data, 1);
  assert.ok(warm.total < cold.total);
  await other.json({ action: 'save', trip: updateTrip(trip, { title: 'Updated' }), expectedRevision: 1 });
  const changed = await measure('changed', poll);
  assert.equal(changed.total, cold.total);
  assert.deepEqual(changed.value.trips.map(row => row.title), ['Updated']);
  const empty = await measure('empty private', { action: 'private' });
  // The key is browser-specific and needs no extra Firestore document.
  assert.equal(empty.data, 2);
  const after = await measure('unchanged private', { action: 'private',
    manifest: { revisions: [], stamp: empty.value.stamp } });
  assert.equal(after.data, 1);
  assert.equal(after.value.replace, false);
  assert.ok(empty.value.draftKey && after.value.draftKey === empty.value.draftKey);
  assert.ok(empty.value.draftScope && after.value.draftScope === empty.value.draftScope);
});

async function trashPage(t) {
  const assets = await buildClient(fileURLToPath(new URL('../../', import.meta.url)), { hosted: true });
  const site = await setup(t, assets);
  const owner = site.client(), second = site.client();
  await owner.login(site.ownerUid);
  await second.login(site.ownerUid);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 730 } });
  page.setDefaultTimeout(6000);
  const deletions = [], errors = [];
  page.on('pageerror', error => errors.push(error.name));
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    const data = req.method() === 'POST' ? req.postDataJSON() : undefined;
    if (data?.action === 'delete') deletions.push(data);
    const response = await owner.send(url.pathname, data);
    return route.fulfill({ status: response.status, contentType: response.headers.get('content-type'),
      body: Buffer.from(await response.arrayBuffer()) });
  });
  const save = async trip => (await owner.json({ action: 'save', trip, expectedRevision: trip.revision || null })).trip;
  const button = name => page.getByRole('button', { name, exact: true });
  const click = name => button(name).click();
  const bin = page.getByRole('dialog', { name: 'Trash', exact: true });
  const open = trip => page.goto(origin + '/planner/' + (trip ? '#trip=' + trip.tripId : ''));
  return { ...site, owner, second, page, save, button, click, bin, open, errors, deletions };
}

test('an oversized hosted trip needs separate confirmation and cancel keeps the selected trip active', async t => {
  const { owner, save, tripId, page, button, click, bin, open, errors, deletions } = await trashPage(t);
  const fits = await save(createTrip({ title: 'Long itinerary', relativeDays: 479 }));
  const large = await save(updateTrip(fits, { relativeDays: 480 }));
  const selected = async () => (await (await owner.send('/shared/api', { action: 'load' })).json()).trip.tripId;
  await owner.json({ action: 'select', tripId: large.tripId });
  await open(large);
  await click('Delete trip');
  assert.equal(await button('Delete permanently (no recovery)').count(), 0);
  await click('Confirm deletion');
  const permanent = button('Delete permanently (no recovery)');
  await permanent.waitFor();
  assert.equal(deletions.length, 1);
  assert.equal(await selected(), large.tripId);
  assert.equal(await permanent.evaluate(el => el.closest('dialog').scrollWidth <= el.closest('dialog').clientWidth), true);
  await click('Cancel');
  assert.equal(await page.getByRole('dialog').count(), 0);
  assert.equal((await owner.json({ action: 'load', tripId: large.tripId })).trip.title, large.title);
  await click('Delete trip');
  await click('Confirm deletion');
  await permanent.click();
  assert.equal(deletions.length, 2);
  await page.getByRole('checkbox', { name: /cannot be restored/ }).check();
  await permanent.click();
  await button('Original trip').waitFor();
  assert.equal(await selected(), tripId);
  assert.deepEqual(deletions.map(d => d.confirmedPermanent), [undefined, undefined, true]);
  assert.equal(await button(large.title).count(), 0);
  await click('Trash');
  await bin.getByText('Trash is empty.').waitFor();
  assert.deepEqual(errors, []);
});

test('the deletion dialog and Trash distinguish the restoration deadline from stored copy cleanup', async t => {
  const { save, click, page, bin, open } = await trashPage(t);
  const trip = await save(createTrip({ title: 'Weekend' }));
  await open(trip);
  await click('Delete trip');
  const notice = await page.getByRole('dialog').innerText();
  assert.match(notice, /restore.*30 days/i);
  assert.match(notice, /stored.*until/i);
  await click('Confirm deletion');
  await click('Trash');
  await bin.getByText(trip.title, { exact: true }).waitFor();
  assert.match(await bin.innerText(), /stored.*until/i);
  assert.match(await bin.innerText(), /Restore until/);
});

for (const action of ['Restore trip', 'Delete forever']) {
  test('Trash refreshes after a second session removes an entry before ' + action, async t => {
    const { owner, second, save, click, page, bin, open, errors } = await trashPage(t);
    const move = async title => {
      const trip = await save(createTrip({ title }));
      await owner.json({ action: 'delete', tripId: trip.tripId, expectedRevision: trip.revision });
    };
    await move('First entry');
    const [{ trashId }] = (await owner.json({ action: 'trash' })).entries;
    await open();
    await click('Trash');
    await bin.getByText('First entry').waitFor();
    if (action === 'Restore trip') await second.json({ action: 'purgeTrash', trashId, confirmed: true });
    else await second.json({ action: 'restoreTrash', trashId });
    await move('Another entry');
    await click(action);
    if (action === 'Delete forever') await click('Confirm permanent deletion');
    await bin.getByText('Another entry').waitFor();
    await bin.getByRole('alert').filter({ hasText: /expired or was already removed/ }).waitFor();
    assert.equal(await bin.getByText('First entry').count(), 0);
    assert.equal(await page.getByRole('dialog').count(), 1);
    assert.ok(await bin.getByRole('button', { name: 'Restore trip' }).isEnabled());
    assert.deepEqual(errors, []);
  });
}

async function guestTrip(owner, title, extraDay = false) {
  const plan = createTrip({ title, currency: 'EUR', startDate: '2032-02-28', endDate: extraDay ? '2032-03-01' : '2032-02-29',
    planning: { stage: 'Planning', notes: 'Private notebook', timeWindow: '', archived: false } });
  const [day] = plan.days;
  let trip = addVisit(plan, day.dayId, { name: 'Pier', note: 'Personal visit', time: '10:00', timeZone: 'UTC', durationMinutes: 10 });
  trip = addVisit(trip, day.dayId, { name: 'Park', estimateMinor: 100 });
  if (extraDay) trip = addVisit(trip, plan.days[1].dayId, { name: 'Beach' });
  const visitId = trip.days[0].visits[0].visitId;
  trip = saveReservation(trip, {
    visitId, dayId: day.dayId, date: day.date, time: '11:30', timeZone: 'UTC',
    attendeeIds: [trip.participants[0].id], status: 'confirmed', deadline: '2032-02-01T12:00',
    amountMinor: 9101, depositMinor: 0, penaltyMinor: 0, feeMinor: 0, providerReference: 'Sensitive code', paymentIds: [],
  });
  trip = addExpense(trip, day.dayId, { description: 'Ferry ticket', amountMinor: 8237 });
  return (await owner.json({ action: 'save', trip, expectedRevision: null })).trip;
}

test('permissions differ across two invitations and enforce scoped reads, edits, previews, watches and revocation', async t => {
  const { client, ownerUid, guest, advance } = await setup(t);
  const owner = client(), other = client();
  await owner.login(ownerUid);
  const a = await guestTrip(owner, 'East', true), b = await guestTrip(owner, 'West');
  const email = address(guest), route = { spending: false, reservations: false };
  const manage = (trip, input) => owner.json({ action: 'invitations', tripId: trip.tripId, input });
  const invite = (trip, role, permissions) => manage(trip, { action: 'invite', email, role, permissions });
  const { members: [limited] } = await invite(a, 'editor');
  const { members: [reader] } = await invite(b, 'viewer', { spending: false, reservations: true });
  advance();
  assert.equal((await other.login(guest)).status, 204);
  const select = trip => other.json({ action: 'select', tripId: trip.tripId });
  const send = (action, scope, input) => other.send('/shared/api', { action, scope, input });
  const data = async (action = 'load', scope, input) => {
    const response = await send(action, scope, input);
    assert.equal(response.status, 200, action);
    const result = await response.json();
    assert.doesNotMatch(JSON.stringify(result), /Private notebook|Personal visit|Sensitive code|providerReference|attendeeIds|deadline|:9101\b/);
    return result;
  };
  const noSpending = value => assert.doesNotMatch(JSON.stringify(value), /Ferry ticket|:8237\b|currency|amountMinor|knownDeltaMinor|forecast/);
  await select(a);
  const initial = await data();
  noSpending(initial);
  assert.equal(initial.trip.reservations, undefined);
  assert.equal(initial.trip.expenses, undefined);
  const preview = await manage(a, { action: 'preview', role: 'editor', permissions: route });
  assert.deepEqual(preview.trip, initial.trip);
  const expense = trip => ({ key: randomUUID(), base: baseOf(trip),
    operation: { type: 'expense', dayId: trip.days[0].dayId,
      expense: { expenseId: randomUUID(), description: 'Lunch', amountMinor: 1513 } } });
  assert.equal((await send('apply', initial.scope, expense(a))).status, 403);
  assert.ok((await send('apply', initial.scope, { ...expense(a), permissions: { spending: true } })).status >= 400);
  assert.ok((await send('export', initial.scope, {})).status >= 400);
  for (const action of ['load', 'private', 'trash', 'invitations', 'export', 'duplicate']) {
    assert.equal((await other.api({ action, tripId: a.tripId })).status, 403);
  }
  const moveTo = (visit, day) => makeProposal(a, [{ type: 'moveVisit', visitId: visit.visitId, dayId: day.dayId }], 'walk');
  const [booked, clear, last] = a.days;
  for (const plan of [moveTo(booked.visits[0], clear), moveTo(booked.visits[1], clear), moveTo(clear.visits[0], booked)]) {
    const preview = { kind: 'shared-move', proposal: plan };
    for (const [action, input] of [['preview', plan], ['apply', { key: randomUUID(), base: baseOf(a),
      operation: { type: 'approve', preview } }]]) {
      const denied = await send(action, initial.scope, input);
      assert.equal(denied.status, 422);
      assert.deepEqual(await denied.json(), { reason: 'protected' });
    }
  }
  assert.deepEqual(await data(), initial);
  const proposal = moveTo(clear.visits[0], last);
  const move = await data('preview', initial.scope, proposal);
  noSpending(move);
  const changed = await data('apply', initial.scope, { key: randomUUID(), base: baseOf(a),
    operation: { type: 'approve', preview: move } });
  noSpending(changed);
  assert.equal(changed.trip.days[2].visits[0].name, 'Beach');
  await select(b);
  assert.equal((await send('load', initial.scope)).status, 403);
  const reservations = await data();
  noSpending(reservations);
  assert.deepEqual(reservations.trip.reservations.map(r => [r.status, r.time]), [['confirmed', '11:30']]);
  assert.equal((await send('apply', reservations.scope, expense(b))).status, 403);
  const rights = { spending: true, reservations: false };
  const change = (trip, expectedVersion, permissions, role = 'editor') => manage(trip,
    { action: 'update', role, email, expectedVersion, permissions });
  const { members: [allowed] } = await change(a, limited.version, rights);
  await select(a);
  const paid = await data();
  assert.equal(paid.trip.expenses[0].description, 'Ferry ticket');
  assert.equal(paid.trip.reservations, undefined);
  assert.deepEqual((await manage(a, { action: 'preview', role: 'editor', permissions: rights })).trip, paid.trip);
  const payment = expense(paid.trip);
  const committed = await data('apply', paid.scope, payment);
  assert.equal(committed.trip.expenses.length, 2);
  const waiting = send('watch', paid.scope, { revision: committed.trip.revision, role: 'editor' });
  await change(a, allowed.version, route);
  const wake = await waiting;
  assert.ok([401, 403].includes(wake.status));
  for (const [action, input] of [['load'], ['apply', payment], ['preview', proposal], ['delay', {}]]) {
    assert.ok([401, 403].includes((await send(action, paid.scope, input)).status));
  }
  await other.login(guest);
  await select(a);
  const reduced = await data();
  assert.notEqual(reduced.scope, paid.scope);
  noSpending(reduced);
  assert.equal((await send('apply', reduced.scope, payment)).status, 403);
  await change(b, reader.version, rights, 'viewer');
  await select(b);
  const viewOnly = await data();
  assert.equal(viewOnly.trip.expenses.length, 1);
  assert.equal((await send('apply', viewOnly.scope, expense(b))).status, 403);
  await manage(b, { action: 'revoke', email });
  assert.ok([401, 403].includes((await send('load', viewOnly.scope)).status));
  await other.login(guest);
  assert.equal((await other.api({ action: 'select', tripId: b.tripId })).status, 403);
  assert.deepEqual((await other.json({ action: 'list' })).trips.map(t => t.tripId), [a.tripId]);
});

test('owner previews and changes the open guest view, including a same-role downgrade', async t => {
  const assets = await buildClient(fileURLToPath(new URL('../../', import.meta.url)), { hosted: true });
  const { client, ownerUid, guest, advance } = await setup(t, assets);
  const owner = client(), other = client();
  await owner.login(ownerUid);
  const { tripId } = await guestTrip(owner, 'Harbor visit');
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const host = await browser.newPage({ viewport: { width: 320, height: 740 } });
  const visitor = await browser.newPage({ viewport: { width: 360, height: 740 } });
  for (const page of [host, visitor]) page.setDefaultTimeout(9000);
  await routeSession(host, owner);
  await routeSession(visitor, other);
  const button = name => host.getByRole('button', { name, exact: true });
  const email = address(guest);
  const panel = host.locator('#trip-invitations');
  const preview = panel.getByRole('region', { name: 'Guest preview' });
  const check = name => panel.getByRole('checkbox', { name, exact: true });
  await host.goto(origin + '/planner/#trip=' + tripId);
  await button('Manage access').click();
  await panel.getByLabel('Google account email').fill(email);
  await panel.getByRole('combobox', { name: 'Permission', exact: true }).selectOption('editor');
  assert.equal(await check('Share spending').isChecked(), false);
  assert.equal(await check('Share reservations').isChecked(), false);
  await button('Preview guest view').click();
  await preview.getByText('Pier', { exact: true }).waitFor();
  const privateValues = /Private notebook|Personal visit|Sensitive code|\b9101\b|91[.,]01|2032-02-01/;
  assert.doesNotMatch(await preview.innerText(), privateValues);
  assert.doesNotMatch(await preview.innerText(), /Ferry ticket|11:30/);
  await panel.getByText(/Editors see which days allow schedule changes/).waitFor();
  assert.equal(await preview.getByRole('button', { name: 'Move Park' }).count(), 0);
  await preview.getByText('Schedule changes are unavailable on this day.').waitFor();
  await check('Share reservations').check();
  assert.equal(await preview.count(), 0);
  await button('Preview guest view').click();
  await preview.getByText(/11:30/).waitFor();
  assert.doesNotMatch(await preview.innerText(), /Ferry ticket/);
  await check('Share spending').check();
  await button('Preview guest view').click();
  await preview.getByText(/Ferry ticket/).waitFor();
  assert.doesNotMatch(await preview.innerText(), privateValues);
  assert.ok(await host.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await button('Invite').click();
  await panel.getByText(/Invitation saved/).waitFor();
  advance();
  assert.equal((await other.login(guest)).status, 204);
  await other.json({ action: 'select', tripId });
  await visitor.goto(origin + '/shared/');
  await visitor.getByText(/Ferry ticket/).waitFor();
  await visitor.getByText(/11:30/).waitFor();
  assert.doesNotMatch(await visitor.locator('body').innerText(), privateValues);
  await visitor.getByRole('button', { name: 'Add expense for day 1' }).click();
  await visitor.getByLabel('Description').fill('Unsent purchase');
  await button('Change access for ' + email).click();
  await button('Save access').click();
  await panel.getByRole('status').filter({ hasText: /No changes to save/ }).waitFor();
  assert.doesNotMatch(await panel.getByRole('status').innerText(), /sign in again/);
  assert.equal(await visitor.getByLabel('Description').inputValue(), 'Unsent purchase');
  assert.equal((await other.send('/shared/api', { action: 'load' })).status, 200);
  await button('Change access for ' + email).click();
  await check('Share spending').uncheck();
  await check('Share reservations').uncheck();
  await button('Save access').click();
  await panel.getByText(/Access updated/).waitFor();
  await visitor.getByText('Access ended', { exact: true }).waitFor();
  assert.doesNotMatch(await visitor.locator('body').innerText(), /Ferry ticket|11:30|Unsent purchase/);
  assert.equal(await visitor.getByLabel('Description').count(), 0);
  await other.login(guest);
  await other.json({ action: 'select', tripId });
  await visitor.reload();
  await visitor.getByRole('heading', { name: 'Harbor visit' }).waitFor();
  assert.equal(await visitor.getByRole('button', { name: /Add expense/ }).count(), 0);
  assert.doesNotMatch(await visitor.locator('body').innerText(), /Ferry ticket|11:30|Unsent purchase/);
  await visitor.getByRole('button', { name: 'Rename Park' }).waitFor();
});

for (const role of ['viewer', 'editor']) test('guest preview mirrors the read-only controls for an actual ' + role, async t => {
  const assets = await buildClient(fileURLToPath(new URL('../../', import.meta.url)), { hosted: true });
  const { client, ownerUid, guest, advance } = await setup(t, assets);
  const owner = client(), visitor = client();
  await owner.login(ownerUid);
  const { trip } = await owner.json({ action: 'save', expectedRevision: null, trip: pilotCases().dinner });
  const { tripId } = trip;
  const email = address(guest);
  const permissions = { spending: true, reservations: true };
  await owner.json({ action: 'invitations', tripId, input: { action: 'invite', email, role, permissions } });
  advance();
  assert.equal((await visitor.login(guest)).status, 204);
  await visitor.json({ action: 'select', tripId });
  if (role === 'editor') {
    const { scope } = await (await visitor.send('/shared/api', { action: 'load' })).json();
    const operation = { type: 'edit', visitId: trip.days[0].visits[1].visitId, changes: { name: 'Overlook' } };
    assert.equal((await visitor.send('/shared/api', { action: 'apply', scope, input: {
      key: 'rename-preview', base: baseOf(trip), operation,
    } })).status, 200);
  }
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const host = await browser.newPage({ viewport: { width: 320, height: 760 } });
  const page = await browser.newPage();
  for (const tab of [host, page]) tab.setDefaultTimeout(7000);
  await routeSession(host, owner);
  await routeSession(page, visitor);
  await host.goto(origin + '/planner/#trip=' + tripId);
  await page.goto(origin + '/shared/');
  await page.getByRole('heading', { name: trip.title, level: 1 }).waitFor();
  const click = name => host.getByRole('button', { name, exact: true }).click();
  await click('Manage access');
  await click('Change access for ' + email);
  await click('Preview guest view');
  const preview = host.getByRole('region', { name: 'Guest preview' });
  await preview.waitFor();
  const labels = target => target.locator('button').evaluateAll(nodes =>
    nodes.map(node => node.getAttribute('aria-label') || node.textContent)
      .filter(text => /^(Rename |Move |Complete |Add activity|Add expense|Compare after a delay|Undo )/.test(text)).sort());
  const actual = await labels(page);
  assert.deepEqual(await labels(preview), actual);
  assert.equal(await preview.locator('button:enabled, input:enabled').count(), 0);
  assert.equal(await preview.getByLabel('Review proposal file').count(), role === 'editor' ? 1 : 0);
  if (role === 'editor') {
    for (const action of ['Undo last edit', 'Compare after a delay on day 1', 'Add expense for day 1', 'Move Overlook']) {
      assert.ok(actual.includes(action), action);
    }
  } else assert.deepEqual(actual, []);
  assert.ok(await host.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
});

test('the owner can restore a deleted copy after repeating the same choices in another dialog', async t => {
  const { owner, tripId, page, click, bin, open, errors } = await trashPage(t);
  const title = 'Copy of Original trip';
  const copy = async () => {
    await click('Original trip');
    await click('Duplicate trip');
    assert.equal(await page.getByLabel('Copy name').inputValue(), title);
    await click('Create private copy');
    await page.getByRole('heading', { level: 1, name: title }).waitFor();
    return (await owner.json({ action: 'list' })).trips.find(item => item.title === title).tripId;
  };
  await open();
  const first = await copy();
  await click('Delete trip');
  await click('Confirm deletion');
  const second = await copy();
  assert.notEqual(first, second);
  await click('My trips');
  await click('Trash');
  await bin.getByText(title, { exact: true }).waitFor();
  await click('Restore trip');
  await bin.waitFor({ state: 'hidden' });
  const { trips } = await owner.json({ action: 'list' });
  assert.deepEqual(trips.map(row => row.tripId).sort(), [tripId, first, second].sort());
  assert.equal(trips.filter(row => row.title === title).length, 2);
  assert.deepEqual((await owner.json({ action: 'trash' })).entries, []);
  assert.deepEqual(errors, []);
});

test('a slow return to My trips blocks new copies until the library opens', async t => {
  const { page, click, button, open, save, owner } = await trashPage(t);
  const original = await save(createTrip({ title: 'Cove' }));
  await open(original);
  await button('Duplicate trip').waitFor();
  const waiting = Promise.withResolvers(), resume = Promise.withResolvers();
  await page.route('**/planner/api', async route => {
    if (route.request().postDataJSON().action === 'list') {
      waiting.resolve();
      await resume.promise;
    }
    await route.fallback();
  });
  await click('My trips');
  await waiting.promise;
  try {
    const duplicate = button('Duplicate trip');
    assert.ok(!await duplicate.isVisible() || !await duplicate.isEnabled());
  } finally {
    resume.resolve();
  }
  await button('Cove').waitFor();
  assert.equal((await owner.json({ action: 'list' })).trips.length, 2);
});

test('copying a deleted source points the owner to Trash without creating a copy', async t => {
  const { page, click, open, save, owner, second } = await trashPage(t);
  const original = await save(createTrip({ title: 'Cove' }));
  await open(original);
  await click('Duplicate trip');
  await second.json({ action: 'delete', tripId: original.tripId, expectedRevision: original.revision });
  await click('Create private copy');
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('alert').waitFor();
  assert.match(await dialog.innerText(), /original trip was deleted.*Trash/i);
  assert.equal((await owner.json({ action: 'list' })).trips.length, 1);
  assert.equal((await owner.json({ action: 'trash' })).entries.length, 1);
});

test('daily private cleanup sweeps only expired copies without a signed-in owner', async t => {
  const { client, ownerUid, sweep, cleanupSecret, items, advance } = await setup(t);
  const owner = client();
  await owner.login(ownerUid);
  const archive = async title => {
    const { trip } = await owner.json({ action: 'save', trip: createTrip({ title }), expectedRevision: null });
    await owner.json({ action: 'delete', tripId: trip.tripId, expectedRevision: trip.revision });
  };
  await archive('First');
  advance(5000);
  await archive('Second');
  await owner.send('/logout', {});
  advance(30 * 86400000 - 5000);
  for (const key of [undefined, 'wrong', randomBytes(32).toString('base64url')]) {
    assert.equal((await sweep(key)).status, 403);
  }
  assert.equal((await items.get()).size, 2);
  for (let i = 0; i < 2; i++) {
    const response = await sweep(cleanupSecret);
    assert.equal(response.status, 204);
    assert.equal(await response.text(), '');
    assert.deepEqual((await items.get()).docs.map(doc => doc.get('title')), ['Second']);
  }
  advance(5000);
  assert.equal((await sweep(cleanupSecret)).status, 204);
  assert.equal((await items.get()).size, 0);
});

test('a foreground session expiry preserves a manual edit without tab storage and makes one trip read', async t => {
  const assets = await buildClient(fileURLToPath(new URL('../../', import.meta.url)), { hosted: true });
  const { client, ownerUid, advance } = await setup(t, assets);
  const owner = client();
  await owner.login(ownerUid);
  const { trip } = await owner.json({ action: 'save', expectedRevision: null,
    trip: createTrip({ title: 'Private harbor', startDate: '2032-05-02', endDate: '2032-05-03' }) });
  const url = origin + '/planner/#trip=' + trip.tripId;
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 720 } });
  page.setDefaultTimeout(7500);
  await page.addInitScript(() => {
    Object.defineProperty(window, 'sessionStorage', {
      get() { throw new DOMException('Storage blocked', 'SecurityError'); },
    });
  });
  const button = name => page.getByRole('button', { name, exact: true });
  const calls = [];
  await routeSession(page, owner, (body, response) => {
    if (body) calls.push([body.action, response.status]);
  });
  await page.goto(url);
  await button('Edit trip').click();
  await page.getByText(/Draft recovery unavailable/).waitFor();
  await page.getByLabel('Notes', { exact: true }).fill('Bring the spare jacket');
  await page.getByLabel('Start date', { exact: true }).fill('2032-05-01');
  await button('Save changes').click();
  await button('Apply dates').waitFor();
  calls.length = 0;
  advance(31 * 60000);
  await page.evaluate(() => {
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('focus'));
  });
  const copy = page.getByRole('textbox', { name: 'Your unsaved input' });
  await copy.waitFor();
  assert.match(await copy.inputValue(), /Bring the spare jacket/);
  assert.equal(page.url(), url);
  assert.equal(await button('Apply dates').count(), 0);
  assert.doesNotMatch(await page.locator('body').innerText(), /Private harbor|2032-05-02/);
  assert.deepEqual(calls, [['load', 401]]);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await button('Sign in again').click();
  await page.waitForURL(origin + '/#trip=' + trip.tripId);
  await owner.login(ownerUid);
  const { trip: latest } = await owner.json({ action: 'load', tripId: trip.tripId });
  assert.deepEqual(latest, trip);
});

test('expiry after a lost payment reply keeps a manual copy and one committed expense', async t => {
  const assets = await buildClient(fileURLToPath(new URL('../../', import.meta.url)), { hosted: true });
  const { client, ownerUid, advance } = await setup(t, assets);
  const owner = client();
  await owner.login(ownerUid);
  const { trip } = await owner.json({ action: 'save', expectedRevision: null,
    trip: createTrip({ title: 'Private pier', currency: 'EUR', startDate: '2032-04-03', endDate: '2032-04-04' }) });
  const url = origin + '/planner/#trip=' + trip.tripId;
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 720 } });
  page.setDefaultTimeout(7500);
  await page.addInitScript(() => {
    Object.defineProperty(window, 'sessionStorage', {
      get() { throw new DOMException('Storage blocked', 'SecurityError'); },
    });
  });
  const button = name => page.getByRole('button', { name, exact: true });
  const calls = [];
  let id;
  await routeSession(page, owner, (body, response) => {
    if (body) calls.push([body.action, response.status]);
    if (body?.action === 'save' && response.status === 200) {
      id = body.trip.expenses[0].expenseId;
      advance(31 * 60000);
      return true;
    }
  });
  await page.goto(url);
  await button('Add expense').click();
  await page.getByText(/Draft recovery unavailable/).waitFor();
  await page.getByLabel('Description').fill('Harbor shuttle');
  await page.getByLabel('Amount', { exact: true }).fill('7.25');
  calls.length = 0;
  await button('Save expense').click();
  const copy = page.getByRole('textbox', { name: 'Your unsaved input' });
  await copy.waitFor();
  assert.equal(page.url(), url);
  assert.match(await copy.inputValue(), /Harbor shuttle/);
  assert.doesNotMatch(await page.locator('body').innerText(), /Private pier|2032-04-03/);
  assert.ok(await button('Cancel').isDisabled());
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.deepEqual(calls, [['save', 200], ['load', 401]]);
  await button('Sign in again').click();
  await page.waitForURL(origin + '/#trip=' + trip.tripId);
  await owner.login(ownerUid);
  await page.goto(url);
  await page.locator('#workspace').getByText('Harbor shuttle', { exact: true }).first().waitFor();
  const { trip: latest } = await owner.json({ action: 'load', tripId: trip.tripId });
  assert.deepEqual(latest.expenses.map(item => [item.expenseId, item.amountMinor]), [[id, 725]]);
  assert.equal(calls.filter(([action]) => action === 'save').length, 1);
});

function loopbackAssistant(server, privateKey, remote) {
  // Exercise the real consent and resource routes. Do not follow callbacks
  // or contact an issuer. The pilot accepts this ephemeral test key only.
  const endpoint = path => 'http://127.0.0.1:' + server.address().port + path;
  const client = { client_id: 'claude-pilot', redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
    resource: origin + '/mcp' };
  async function connect(owner, pairing, scope = 'trip:read trip:propose', override = {}) {
    const verifier = randomBytes(32).toString('base64url');
    const form = new URLSearchParams({ ...client, response_type: 'code', state: 'test', confirm: 'allow', ...(pairing && { pairing }),
      code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'), scope });
    const result = await fetch(endpoint('/oauth/authorize'), { method: 'POST', redirect: 'manual', body: form,
      headers: { host: 'trips.invalid', origin, cookie: [...owner.cookies.values()].join('; ') } });
    if (result.status !== 303) return null;
    const code = new URL(result.headers.get('location')).searchParams.get('code');
    const redeemed = await fetch(endpoint('/oauth/redeem'), { method: 'POST', redirect: 'error',
      headers: { host: 'trips.invalid', 'content-type': 'application/json', authorization: 'Bearer ' + remote.exchangeKey },
      body: JSON.stringify({ ...client, code, code_verifier: verifier }) });
    assert.equal(redeemed.status, 200);
    const claims = await redeemed.json();
    assert.ok(!Object.hasOwn(claims, 'pairing'));
    return new SignJWT({ ...claims, ...override }).setProtectedHeader({ typ: 'at+jwt', alg: 'ES256' })
      .setIssuer(remote.issuer).setAudience(client.resource).setIssuedAt().setJti(randomUUID())
      .setExpirationTime('4m').sign(privateKey);
  }
  async function call(token, name = 'get_trip_context', args = {}) {
    const result = await fetch(endpoint('/mcp'), { method: 'POST', redirect: 'error',
      headers: { host: 'trips.invalid', 'content-type': 'application/json', authorization: 'Bearer ' + token },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
    if (result.status !== 200) return result.status;
    const data = await result.json();
    assert.doesNotMatch(JSON.stringify(data), /Hidden shore|Harbor museum|Private shuttle|Gift shop|Private note|Reference alpha/);
    return data.result?.isError ? 'rejected' : JSON.parse(data.result.content[0].text);
  }
  async function submit(token) {
    const { baseRevision, days: [first, last] } = await call(token);
    const request = { baseRevision, operations: [{ type: 'moveVisit',
      visitId: first.visits[0].visitId, dayId: last.dayId }] };
    const { candidates } = await call(token, 'preview_trip_changes', request);
    const pending = { baseRevision, candidateId: candidates[0].candidateId, idempotencyKey: randomUUID() };
    assert.deepEqual(await call(token, 'submit_trip_proposal', pending), { status: 'pending' });
    assert.deepEqual(await call(token, 'submit_trip_proposal', pending), { status: 'pending' });
    assert.equal(await call(token, 'submit_trip_proposal', { ...pending, idempotencyKey: randomUUID() }), 'rejected');
  }
  return { connect, call, submit };
}

const ownerFields = { costs: false, proposals: true, dates: false, times: false };

async function guidedTrip(t, { browser = false, disabled = false, secondStop = false } = {}) {
  const assets = browser && await buildClient(fileURLToPath(new URL('../../', import.meta.url)), { hosted: true });
  const env = await setup(t, assets || undefined, { disabled, guided: true });
  const { client, ownerUid } = env;
  const owner = client();
  await owner.login(ownerUid);
  let trip = createTrip({ title: 'Hidden shore', startDate: '2035-07-12', endDate: '2035-07-13', currency: 'EUR' });
  const first = trip.days[0].dayId;
  trip = addVisit(trip, first, { name: 'Harbor museum', location: 'Private shuttle', note: 'Private note',
    time: '11:00', timeZone: 'UTC', durationMinutes: 25, estimateMinor: 4532 });
  if (secondStop) trip = addVisit(trip, first, { name: 'Harbor lookout', location: 'Pier',
    time: '12:00', timeZone: 'UTC', durationMinutes: 20 });
  trip = addExpense(trip, first, { amountMinor: 345, description: 'Gift shop' });
  trip = (await owner.json({ action: 'save', trip, expectedRevision: null })).trip;
  const { tripId } = trip;
  const load = async () => (await owner.json({ action: 'load', tripId })).trip;
  const preview = { action: 'preview', clientId: 'claude-pilot', fields: ownerFields,
    tripId, revision: trip.revision, personal: true, itinerary: true };
  return { ...env, owner, trip, load, preview };
}

async function guidedSession(owner, tripId) {
  await owner.json({ action: 'select', tripId });
  const state = await (await owner.send('/shared/api', { action: 'load' })).json();
  return (input, scope = state.scope) => owner.send('/shared/api', { action: 'extension', scope,
    input: { name: 'remoteMcp', input } });
}

test('guided assistant requires the personal provider, active owner trip and a fresh single-use consent', async t => {
  const { owner, trip, tripId, preview, assistant, advance } = await guidedTrip(t);
  const { clientId } = preview;
  const command = await guidedSession(owner, trip.tripId);
  const capabilities = await (await command({ action: 'clients' })).json();
  assert.deepEqual(capabilities, { clients: [clientId], guided: true });
  assert.equal(await assistant.connect(owner), null);
  for (const change of [{ clientId: 'other' }, { tripId }, { revision: 0 }, { personal: false }, { personal: undefined }, { itinerary: false }, { itinerary: undefined },
    { fields: { ...ownerFields, notes: true } }, { fields: { proposals: true } }]) {
    assert.ok([403, 409, 422].includes((await command({ ...preview, ...change })).status));
  }
  assert.equal((await command(preview, 'wrong')).status, 403);
  const draft = await (await command(preview)).json();
  const grant = { action: 'grant', clientId, consentId: draft.consentId };
  assert.doesNotMatch(JSON.stringify(draft.context), /Hidden|Harbor|Private|Gift|2035-07-|11:00|estimateMinor|amountMinor|EUR/);
  assert.ok(!JSON.stringify(draft.context).includes(trip.tripId));
  assert.ok(draft.expires > draft.serverTime);
  advance(120001);
  assert.equal((await command(grant)).status, 409);
  const next = await (await command(preview)).json();
  const accept = { ...grant, consentId: next.consentId };
  assert.equal((await command(accept)).status, 200);
  assert.equal((await command(accept)).status, 409);
  const active = await (await command({ action: 'status', clientId })).json();
  assert.equal(active.expires - active.serverTime, 900000);
  assert.match(active.pairing, /^[0-9A-F]{8}$/);
  assert.equal(await assistant.connect(owner), null);
  assert.equal(await assistant.connect(owner, active.pairing + '0'), null);
  assert.equal(await assistant.connect(owner, active.pairing, 'trip:propose'), null);
  const read = await assistant.connect(owner, active.pairing, 'trip:read');
  assert.deepEqual(await assistant.call(read), next.context);
  assert.equal(await assistant.call(read, 'preview_trip_changes'), 403);
  const invalid = await assistant.connect(owner, active.pairing, 'trip:read', { scope: 'trip:propose' });
  assert.equal(await assistant.call(invalid), 401);
  const switched = await guidedSession(owner, tripId);
  assert.equal((await command({ action: 'revoke', clientId })).status, 403);
  assert.equal((await switched(preview)).status, 403);
  assert.equal((await switched(accept)).status, 409);
  const other = await owner.json({ action: 'load', tripId });
  const draft2 = await (await switched({ ...preview, tripId, revision: other.trip.revision })).json();
  assert.equal((await switched({ action: 'grant', clientId, consentId: draft2.consentId })).status, 200);
  assert.equal(await assistant.connect(owner, active.pairing), null);
  const active2 = await (await switched({ action: 'status', clientId })).json();
  assert.ok(await assistant.connect(owner, active2.pairing));
  const again = await guidedSession(owner, trip.tripId);
  assert.equal(await assistant.connect(owner, active2.pairing), null);
  assert.equal((await again({ action: 'revoke', clientId })).status, 200);
  assert.equal(await assistant.call(read), 401);
  assert.equal(await assistant.connect(owner), null);
});

test('guided assistant rejects stale and revoked approvals and preserves every manual change', async t => {
  const { owner, trip, load, assistant, preview } = await guidedTrip(t);
  const { clientId } = preview;
  const command = await guidedSession(owner, trip.tripId);
  const grant = async () => {
    const { consentId } = await (await command(preview)).json();
    assert.equal((await command({ action: 'grant', clientId, consentId })).status, 200);
    const { pairing } = await (await command({ action: 'status', clientId })).json();
    const token = await assistant.connect(owner, pairing);
    await assistant.submit(token);
    const response = await command({ action: 'review', clientId });
    assert.equal(response.status, 200);
    const { pendingId, impactDigest, expires, serverTime } = await response.json();
    assert.ok(expires > serverTime && expires - serverTime <= 120000);
    return { token, approval: { action: 'approve', clientId, pendingId, impactDigest, key: randomUUID() } };
  };
  const first = await grant();
  await command({ action: 'revoke', clientId });
  assert.equal((await command(first.approval)).status, 409);
  assert.equal(await assistant.call(first.token), 401);
  const second = await grant();
  const updated = addExpense(trip, trip.days[0].dayId, { description: 'Water', amountMinor: 95 });
  await owner.json({ action: 'save', trip: updated, expectedRevision: trip.revision });
  assert.equal((await command(second.approval)).status, 409);
  const latest = await load();
  assert.deepEqual(latest.days, trip.days);
  assert.equal(latest.expenses.length, 2);
  assert.equal(await assistant.call(second.token), 401);
});

async function guidedPhone(t, engine, options = {}) {
  const env = await guidedTrip(t, { browser: true, disabled: options.disabled, secondStop: options.secondStop });
  const browser = await engine.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ hasTouch: true, viewport: { width: 320, height: 740 } });
  page.setDefaultTimeout(7000);
  const errors = [], calls = [];
  page.on('pageerror', error => errors.push(error.name));
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.origin !== origin) errors.push('External request');
    if (url.pathname === '/shared/api' && request.method() === 'POST') {
      const body = request.postDataJSON();
      if (body.action === 'extension') calls.push(body.input.input.action);
    }
  });
  await routeSession(page, env.owner, options.drop);
  await page.goto(origin + '/planner/#trip=' + env.trip.tripId);
  const tap = name => page.getByRole('button', { name, exact: true }).tap();
  const dialog = page.getByRole('dialog', { name: 'Assistant setup' });
  const start = async () => {
    await tap('Assistant setup');
    await dialog.getByText(/Hidden shore/).first().waitFor();
    await tap('Use this trip');
    const provider = dialog.getByRole('combobox', { name: 'Assistant provider' });
    const stale = dialog.getByText('The selected trip changed. Reload before sharing.', { exact: true });
    await provider.or(stale).waitFor();
    assert.equal(await stale.isVisible(), false, 'The displayed revision should still match the selected owner trip');
    await page.waitForFunction(() => document.activeElement?.tagName === 'SELECT' && !document.activeElement.disabled);
    assert.equal(await provider.inputValue(), '');
    await provider.selectOption('claude-pilot');
  };
  async function preview(propose = true) {
    const button = dialog.getByRole('button', { name: 'Preview chat access' });
    await button.waitFor();
    assert.ok(await button.isDisabled());
    await dialog.getByLabel('I will use my own Claude account').check();
    assert.ok(await button.isDisabled());
    await dialog.getByLabel(/My client supports remote MCP/).check();
    assert.ok(await button.isDisabled());
    await dialog.getByLabel('Share anonymous itinerary order and fixed status').check();
    if (propose) await dialog.getByLabel('Allow proposals').check();
    await tap('Preview chat access');
    await dialog.locator('pre').waitFor();
    assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'PRE');
    const raw = await dialog.locator('pre').innerText();
    assert.doesNotMatch(raw, /Hidden|Harbor|Private|Gift|2035-07-|11:00|amountMinor|estimateMinor|EUR/);
    assert.ok(!raw.includes(env.trip.tripId));
    assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth));
    return JSON.parse(raw);
  }
  const grant = async () => {
    await tap('Grant chat access');
    await dialog.getByRole('button', { name: 'Revoke chat access' }).waitFor();
    assert.match(await dialog.innerText(), /https:\/\/trips.invalid\/mcp/);
    assert.match(await dialog.innerText(), /claude-pilot/);
    const pairing = (await dialog.innerText()).match(/Pairing code · ([0-9A-F]{8})/)[1];
    return env.assistant.connect(env.owner, pairing);
  };
  t.after(() => assert.deepEqual(errors, []));
  return { ...env, page, tap, dialog, start, consentPreview: preview, grant, calls };
}

for (const engine of [chromium, webkit]) test('guided assistant approves exactly one move on an owner phone · ' + engine.name(), async t => {
  const { page, tap, start, consentPreview, grant, calls, assistant, trip, dialog, load } = await guidedPhone(t, engine);
  await page.getByRole('heading', { name: trip.title }).waitFor();
  assert.deepEqual(calls, []);
  await start();
  const outgoing = await consentPreview();
  const token = await grant();
  assert.deepEqual(await assistant.call(token), outgoing);
  await assistant.submit(token);
  await tap('Check for proposals');
  await tap('Review chat proposal');
  await dialog.getByRole('button', { name: 'Approve chat proposal' }).waitFor();
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Review proposed changes');
  assert.match(await dialog.innerText(), /Before.*Harbor museum.*After/s);
  assert.doesNotMatch(await dialog.innerText(), /Private note|Gift shop/);
  assert.deepEqual(await load(), trip);
  assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth));
  await dialog.getByRole('button', { name: 'Approve chat proposal' }).evaluate(node => { node.click(); node.click(); });
  await dialog.waitFor({ state: 'detached' });
  assert.equal(calls.filter(action => action === 'approve').length, 1);
  const result = await load();
  assert.equal(result.revision, trip.revision + 1);
  assert.equal(result.days[0].visits.length, 0);
  assert.deepEqual(result.days[1].visits, trip.days[0].visits);
  assert.deepEqual(result.expenses, trip.expenses);
  assert.equal(await assistant.call(token), 401);
  await page.locator('select[name=day]').selectOption('1');
  await page.getByText('Harbor museum', { exact: true }).first().waitFor();
  await start();
  await consentPreview(false);
  const read = await grant();
  assert.equal((await assistant.call(read)).access, 'read');
  await tap('Revoke chat access');
  await dialog.getByText('Chat access revoked.').waitFor();
  assert.equal(await assistant.call(read), 401);
  assert.equal(calls.filter(action => action === 'revoke').length, 1);
  assert.equal((await load()).revision, result.revision);
  await tap('Close');
  await page.waitForFunction(() => document.activeElement?.textContent === 'Assistant setup');
});

test('guided assistant keeps manual planning available with a disabled provider and Spanish interface', async t => {
  const { page, tap, calls, owner, tripId, trip, load } = await guidedPhone(t, chromium, { disabled: true });
  await tap('Assistant setup');
  await page.getByText(/Continue planning manually/).first().waitFor();
  assert.equal(await page.getByRole('button', { name: 'Use this trip' }).count(), 0);
  await tap('Close');
  await page.locator('#language').selectOption('es');
  await tap('Configurar asistente');
  await page.getByText(/planifica manualmente/i).first().waitFor();
  await tap('Cerrar');
  await page.locator('#language').selectOption('en');
  assert.deepEqual(calls, []);
  assert.equal((await (await owner.send('/shared/api', { action: 'load' })).json()).trip.tripId, tripId);
  await tap('Edit trip');
  await page.locator('dialog input[name=title]').fill('Fictional bay');
  await page.locator('dialog button[type=submit]').click();
  await page.getByRole('heading', { name: 'Fictional bay' }).waitFor();
  assert.equal((await load()).revision, trip.revision + 1);
});

test('guided assistant masks stale owner reviews, declines cleanly and never repeats an uncertain approval', async t => {
  let lost = false;
  const drop = (body, response) => {
    if (!lost && body?.input?.input?.action === 'approve' && response.ok) return lost = true;
    return false;
  };
  const { page, tap, start, consentPreview, grant, assistant, dialog, calls, load, trip } = await guidedPhone(t, chromium, { drop });
  await start();
  await consentPreview();
  const token = await grant();
  const review = async () => {
    await assistant.submit(token);
    await tap('Check for proposals');
    await tap('Review chat proposal');
    await dialog.getByRole('button', { name: 'Approve chat proposal' }).waitFor();
  };
  await review();
  await tap('Decline chat proposal');
  await dialog.getByRole('button', { name: 'Check for proposals' }).waitFor();
  assert.deepEqual(await load(), trip);
  await review();
  await tap('Approve chat proposal');
  await dialog.getByText(/Approval unconfirmed/).waitFor();
  assert.equal(await dialog.getByRole('button', { name: /Approve chat proposal|Retry|Check for proposals/ }).count(), 0);
  await tap('Reload trip');
  await dialog.waitFor({ state: 'detached' });
  const latest = await load();
  assert.equal(latest.revision, trip.revision + 1);
  assert.deepEqual(latest.days.map(day => day.visits.map(item => item.visitId)), [[], [trip.days[0].visits[0].visitId]]);
  assert.equal(calls.filter(name => name === 'approve').length, 1);
  assert.equal(page.url(), origin + '/planner/#trip=' + trip.tripId);
});

test('guided assistant hides expired previews, pending offers and active grants on a phone', async t => {
  const { advance, page, tap, start, consentPreview, grant, dialog, calls, assistant, owner, trip, load } = await guidedPhone(t, chromium);
  await page.clock.install({ time: Date.now() });
  const elapse = async ms => { advance(ms); await page.clock.fastForward(ms); };
  await start();
  await consentPreview();
  await elapse(120001);
  await dialog.getByText(/consent preview expired/).waitFor();
  assert.equal(await dialog.getByRole('button', { name: 'Grant chat access' }).count(), 0);
  assert.ok(!calls.includes('grant'));
  await tap('Check access');
  await consentPreview();
  const token = await grant();
  await assistant.submit(token);
  await tap('Check for proposals');
  await dialog.getByRole('button', { name: 'Review chat proposal' }).waitFor();
  await elapse(120001);
  await dialog.getByText(/proposal expired/).waitFor();
  assert.equal(await dialog.getByRole('button', { name: 'Review chat proposal' }).count(), 0);
  await tap('Check access');
  await dialog.getByRole('button', { name: 'Check for proposals' }).waitFor();
  const pairing = (await dialog.innerText()).match(/Pairing code · ([0-9A-F]{8})/)[1];
  await elapse(780000);
  await dialog.getByText(/Chat access expired/).waitFor();
  assert.equal(await assistant.connect(owner, pairing), null);
  assert.equal(await assistant.call(token), 401);
  assert.deepEqual(await load(), trip);
});

test('guided assistant shares only selected dates, time and estimate fields in Spanish', async t => {
  const { page, tap, assistant, owner, trip, advance } = await guidedPhone(t, chromium);
  await page.locator('#language').selectOption('es');
  await tap('Configurar asistente');
  await tap('Usar este viaje');
  const dialog = page.getByRole('dialog', { name: 'Configurar asistente' });
  await dialog.getByRole('combobox', { name: 'Proveedor del asistente' }).selectOption('claude-pilot');
  const boxes = dialog.getByRole('checkbox');
  await boxes.first().waitFor();
  assert.equal(await boxes.count(), 7);
  const preview = async () => {
    for (let i = 0; i < 6; i++) await boxes.nth(i).check();
    await tap('Vista previa del acceso al chat');
    await dialog.locator('pre').waitFor();
  };
  await preview();
  advance(120001);
  await tap('Conceder acceso al chat');
  await dialog.getByText(/La vista previa del permiso caducó o fue reemplazada/).waitFor();
  await tap('Comprobar acceso');
  await boxes.first().waitFor();
  assert.equal(await dialog.getByRole('checkbox', { checked: true }).count(), 0);
  await preview();
  const text = await dialog.locator('pre').innerText();
  assert.doesNotMatch(text, /Hidden|Harbor|Private|Gift|amountMinor/);
  const outgoing = JSON.parse(text);
  assert.equal(outgoing.days[0].date, trip.startDate);
  assert.equal(outgoing.days[0].visits[0].time, '11:00');
  assert.equal(outgoing.days[0].visits[0].estimateMinor, 4532);
  assert.equal(outgoing.access, 'read');
  await tap('Conceder acceso al chat');
  await dialog.getByText(/Código de vinculación/).first().waitFor();
  const pairing = (await dialog.innerText()).match(/Código de vinculación · ([0-9A-F]{8})/)[1];
  const token = await assistant.connect(owner, pairing);
  assert.deepEqual(await assistant.call(token), outgoing);
  assert.equal(await assistant.call(token, 'preview_trip_changes'), 403);
  assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth));
  await tap('Revocar acceso al chat');
  await dialog.getByText(/Acceso al chat revocado/).waitFor();
  assert.equal(await assistant.call(token), 401);
});

test('guided assistant discards the review on a concurrent manual edit and reloads the new plan', async t => {
  const { start, consentPreview, grant, assistant, tap, dialog, trip, owner, load, calls } = await guidedPhone(t, chromium);
  await start();
  await consentPreview();
  const token = await grant();
  await assistant.submit(token);
  await tap('Check for proposals');
  await tap('Review chat proposal');
  await dialog.getByRole('button', { name: 'Approve chat proposal' }).waitFor();
  const latest = addExpense(trip, trip.days[0].dayId, { amountMinor: 128, description: 'Juice' });
  await owner.json({ action: 'save', trip: latest, expectedRevision: trip.revision });
  await tap('Approve chat proposal');
  await dialog.getByText(/trip changed. Reload before approving/).waitFor();
  assert.doesNotMatch(await dialog.innerText(), /Harbor museum|Approve chat proposal/);
  await tap('Reload trip');
  await dialog.waitFor({ state: 'detached' });
  assert.equal(calls.filter(action => action === 'approve').length, 1);
  const current = await load();
  assert.equal(current.revision, trip.revision + 1);
  assert.deepEqual(current.days, trip.days);
  assert.deepEqual(current.expenses, latest.expenses);
});

test('guided assistant can resume an owner grant in the shared view and revoke it in one step', async t => {
  const { page, tap, start, consentPreview, grant, assistant, calls, trip, load } = await guidedPhone(t, chromium);
  await start();
  await consentPreview(false);
  const token = await grant();
  await tap('Close');
  assert.equal((await assistant.call(token)).access, 'read');
  await tap('Open shared view');
  await tap('Remote chat');
  await page.getByRole('button', { name: 'Use this trip' }).waitFor();
  const provider = page.getByRole('combobox', { name: 'Assistant provider' });
  assert.equal(await provider.count(), 0);
  await tap('Use this trip');
  await provider.waitFor();
  assert.equal(await provider.inputValue(), '');
  await provider.selectOption('claude-pilot');
  await tap('Revoke chat access');
  await page.getByText('Chat access revoked.').waitFor();
  assert.equal(await assistant.call(token), 401);
  assert.equal(calls.filter(name => name === 'revoke').length, 1);
  assert.deepEqual(await load(), trip);
});

for (const step of ['preview', 'grant']) test('guided assistant reloads a trip changed just before ' + step, async t => {
  const { start, consentPreview, grant, assistant, tap, dialog, trip, owner, load, calls, page } = await guidedPhone(t, chromium);
  await start();
  if (step === 'grant') await consentPreview();
  else {
    await dialog.getByLabel('I will use my own Claude account').check();
    await dialog.getByLabel(/My client supports remote MCP/).check();
    await dialog.getByLabel('Share anonymous itinerary order and fixed status').check();
  }

  const changed = addVisit(updateTrip(trip, { title: 'Hidden shore revised' }), trip.days[1].dayId,
    { name: 'Harbor museum', timeZone: 'UTC', durationMinutes: 30 });
  const { trip: latest } = await owner.json({ action: 'save', trip: changed, expectedRevision: trip.revision });
  await tap(step === 'grant' ? 'Grant chat access' : 'Preview chat access');
  await dialog.getByRole('button', { name: /Reload trip|Check access/ }).first().waitFor();
  assert.match(await dialog.innerText(), /The selected trip changed. Reload before sharing/);
  assert.equal(await dialog.getByRole('button', { name: /Check access|Revoke chat access|Grant chat access/ }).count(), 0);
  assert.equal(await dialog.locator('pre').count(), 0);
  assert.equal(calls.filter(action => action === 'grant').length, step === 'grant' ? 1 : 0);
  await tap('Reload trip');
  await dialog.waitFor({ state: 'detached' });
  await page.getByRole('heading', { name: latest.title }).waitFor();
  assert.deepEqual(await load(), latest);
  await start();
  const context = await consentPreview(false);
  assert.equal(context.days[1].visits.length, 1);
  const token = await grant();
  assert.deepEqual(await assistant.call(token), context);
  await tap('Revoke chat access');
  await dialog.getByText('Chat access revoked.').waitFor();
  assert.equal(await assistant.call(token), 401);
  assert.deepEqual(await load(), latest);
});

test('guided assistant discloses the revision conflict only for a matching authorized consent', async t => {
  const { owner, trip, preview, advance } = await guidedTrip(t);
  const command = await guidedSession(owner, trip.tripId);
  const grant = consentId => ({ action: 'grant', clientId: preview.clientId, consentId });
  const rejected = async (input, reason) => {
    const response = await command(input);
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { reason });
  };
  const first = await (await command(preview)).json();
  const current = await (await command(preview)).json();
  await rejected(grant(first.consentId), 'consent');
  const denied = await command(grant(current.consentId), 'different-scope');
  assert.equal(denied.status, 403);
  assert.deepEqual(await denied.json(), {});
  await owner.json({ action: 'save', trip: { ...trip, title: 'Revised' }, expectedRevision: trip.revision });
  await rejected(grant(first.consentId), 'consent');
  await rejected(grant(current.consentId), 'revision');
  await rejected(preview, 'revision');
  advance(120001);
  await rejected(grant(current.consentId), 'consent');
  assert.equal((await (await command({ action: 'status', clientId: preview.clientId })).json()).enabled, false);
});

for (const failure of ['replaced', 'expired']) test('guided assistant recovers without reloading an unchanged trip · ' +
  failure + ' consent', async t => {
  const { start, consentPreview, grant, assistant, tap, dialog, trip, owner, load, calls, preview, advance, page } =
    await guidedPhone(t, chromium);
  await start();
  await consentPreview();
  if (failure === 'expired') {
    // Only the server clock advances. The button is still available on the phone.
    advance(120001);
  } else {
    const otherTab = await guidedSession(owner, trip.tripId);
    assert.equal((await otherTab(preview)).status, 200);
  }
  await tap('Grant chat access');
  await dialog.getByRole('button', { name: /Check access|Reload trip/ }).first().waitFor();
  assert.match(await dialog.innerText(), /consent preview expired/);
  assert.doesNotMatch(await dialog.innerText(), /selected trip changed|Reload trip|Pairing code|Grant chat access/);
  assert.equal(await dialog.locator('pre').count(), 0);
  assert.equal(await page.evaluate(() => document.activeElement?.textContent.includes('consent preview expired')), true);
  assert.equal(calls.filter(action => action === 'grant').length, 1);
  await tap('Check access');
  const context = await consentPreview(false);
  const token = await grant();
  assert.deepEqual(await assistant.call(token), context);
  assert.equal(await assistant.call(token, 'preview_trip_changes'), 403);
  assert.equal(calls.filter(action => action === 'grant').length, 2);
  await tap('Revoke chat access');
  await dialog.getByText('Chat access revoked.').waitFor();
  assert.deepEqual(await load(), trip);
});

for (const engine of [chromium, webkit]) test('guided assistant reads the visible revision after editing without a reload · ' + engine.name(), async t => {
  const { page, tap, dialog, start, consentPreview, load, trip } = await guidedPhone(t, engine);
  await page.getByRole('heading', { name: trip.title }).waitFor();
  const title = 'Hidden shore panorama';
  await tap('Edit trip');
  await page.getByRole('textbox', { name: 'Trip name' }).fill(title);
  await tap('Save changes');
  await page.getByRole('heading', { name: title, exact: true }).waitFor();
  assert.equal((await load()).revision, trip.revision + 1);
  await start();
  await dialog.getByText(title, { exact: true }).first().waitFor();
  await consentPreview(false);
  await tap('Close');
  assert.equal((await load()).revision, trip.revision + 1);
});

for (const engine of [chromium, webkit]) for (const dialogOpen of [false, true]) {
  test('guided assistant checks the displayed revision after a delayed inline save · ' + engine.name()
    + ' · dialog already open ' + dialogOpen, async t => {
    const { page, tap, dialog, start, consentPreview, load, trip, calls } = await guidedPhone(t, engine, { secondStop: true });
    const resume = Promise.withResolvers();
    t.after(() => resume.resolve());
    const editing = request => request.url() === origin + '/planner/api' && request.postDataJSON().action === 'save';
    await page.route('**/planner/api', async route => {
      if (editing(route.request())) await resume.promise;
      await route.fallback();
    });
    const entered = page.waitForRequest(editing);
    await page.getByLabel('Travel mode to Harbor lookout').selectOption('walking');
    await entered;
    await tap('My trips');
    await tap(trip.title);
    const day = page.locator('select[name=day]');
    await day.selectOption('1');
    const opener = page.getByRole('button', { name: 'Assistant setup', exact: true });
    const button = await opener.elementHandle();
    if (dialogOpen) {
      await tap('Assistant setup');
      await dialog.getByRole('button', { name: 'Use this trip' }).waitFor();
    }
    resume.resolve();
    if (dialogOpen) {
      // The owner's open consent dialog prevents a redraw, leaving its
      // displayed revision genuinely behind the stored itinerary.
      await page.locator('#newer-save').waitFor();
      await tap('Use this trip');
      await dialog.getByText('The selected trip changed. Reload before sharing.', { exact: true }).waitFor();
      assert.equal(await dialog.getByRole('combobox').count(), 0);
      assert.deepEqual(calls, []);
      await tap('Reload trip');
      await dialog.waitFor({ state: 'detached' });
      await page.getByLabel('Travel mode to Harbor lookout').waitFor();
    } else {
      await page.getByText('Saved to cloud', { exact: true }).waitFor();
      assert.equal(await day.inputValue(), '1');
      assert.ok(await button.evaluate(node => node.isConnected), 'The panel was retained during redraw');
    }
    const saved = await load();
    assert.equal(saved.revision, trip.revision + 1);
    assert.equal(saved.days[0].visits[1].mode, 'walking');
    await start();
    const context = await consentPreview(false);
    assert.equal(context.days[0].visits.length, 2);
    assert.equal(calls.filter(action => action === 'preview').length, 1);
    assert.equal(calls.includes('grant'), false);
    await tap('Close');
    assert.deepEqual(await load(), saved);
  });
}
