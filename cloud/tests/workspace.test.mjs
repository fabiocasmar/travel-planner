import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pilotCases } from '../../scripts/pilot-fixtures.mjs';
import { buildClient } from '../../scripts/build.mjs';
import { exportJWK, generateKeyPair } from 'jose';
import { createPilotConsent } from '../pilot-consent.mjs';
import { chromium, webkit } from 'playwright-core';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore, Transaction, DocumentReference } from 'firebase-admin/firestore';
import { addVisit, addExpense, createTrip, updateTrip } from '../../src/domain/trips.mjs';
import { makeProposal } from '../../src/domain/proposals.mjs';
import { configureRoute } from '../../src/domain/routes.mjs';
import { confirmVisit } from '../../src/domain/visits.mjs';
import { shared as messages } from '../../src/i18n/shared.mjs';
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

async function setup(t, assets = new Map([['index.html', 'Owner planner'], ['app.js', 'planner']]), browser = null) {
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
  const auth = { verifyIdToken: verify, getUserByEmail: async email => ({ uid: email === address(outsider) ? outsider : guest, email }) };
  const access = createEmulatorAccess({ app, verifyIdToken: async (uid, checkRevoked) => {
    if (browser?.identityUnavailable && uid === guest && checkRevoked) throw new Error('Identity service unavailable');
    return verify(uid);
  } });
  const sessions = createPilotSessions({ db, key: randomBytes(32), now });
  assets.set('guest.html', readFileSync(new URL('../guest.html', import.meta.url)));
  assets.set('guest.js', readFileSync(new URL('../guest.mjs', import.meta.url)));
  const google = createWorkspace({ db, auth, access, ownerUid, tripId, now, assets, draftSecret: randomBytes(32) });
  const { publicKey } = await generateKeyPair('ES256');
  const remote = { db, issuer: 'https://issuer.invalid', jwks: { keys: [await exportJWK(publicKey)] },
    bindingKey: randomBytes(32), exchangeKey: randomBytes(32).toString('base64url'), createConsent: createPilotConsent };
  const cleanupSecret = randomBytes(32).toString('base64url');
  const site = createPilotHost({ origin, remote, access, sessions, cleanupSecret, tripId, allowedUids: [ownerUid], verify,
    google: { ...google, script: browser?.script ?? 'void 0' }, now, loginPage: browser?.loginPage ?? { html: 'Sign in', csp: "default-src 'none'" } });
  await site.plans.migrate(ownerUid, pilot);
  const server = createServer((req, res) => {
    req.headers.host = 'trips.invalid';
    // A loopback browser cannot set the HTTPS-only synthetic session cookie.
    // Forward only that fixture's credentials from the dedicated local origin.
    if (browser && /(?:Chrome|AppleWebKit)\//.test(req.headers['user-agent'])) {
      if (browser.disconnected) return req.socket.destroy();
      if (browser.dropFirstApply && req.url === '/shared/api') {
        let body = '';
        req.on('data', chunk => { body += chunk; });
        const end = res.end.bind(res);
        res.end = (...args) => {
          if (body.includes('completeOffline') && res.statusCode === 200 && browser.dropFirstApply) {
            browser.dropFirstApply = false;
            browser.disconnected = true;
            return req.socket.destroy();
          }
          return end(...args);
        };
      }
      if (req.headers.origin && req.headers.origin !== browser.origin) return res.writeHead(403).end();
      if (req.headers.origin) req.headers.origin = origin;
      const jar = browser.identity.cookies;
      req.headers.cookie = [...jar.values()].join('; ');
      if (browser.forwardSelection && req.url === '/planner/api') res.on('finish', () => {
        // The loopback bridge also needs the rotated HTTPS cookie after
        // an explicit trip switch. Never bring credentials into the page.
        for (const item of [res.getHeader('set-cookie')].flat()) {
          if (typeof item !== 'string' || !item.startsWith('__Host-pilot=')) continue;
          jar.set('__Host-pilot', item.split(';')[0]);
        }
      });
    }
    return site.handler(req, res);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { server.closeAllConnections(); server.close(); await deleteApp(app); });
  if (browser) browser.origin = 'http://127.0.0.1:' + server.address().port;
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
  const registry = db.collection('tripAccess').doc(tripId);
  const sweep = key => fetch('http://127.0.0.1:' + server.address().port + '/planner/expire-trash', {
    headers: key ? { Authorization: 'Bearer ' + key } : {},
  });
  return { client, ownerUid, guest, outsider, tripId, registry, sweep, cleanupSecret, ownerDoc: db.doc('plannerPrivate/' + ownerUid),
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
  await button('Open to edit').waitFor();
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
    const install = ['/install.js', '/app.webmanifest', '/install-worker.js'].includes(url.pathname);
    if (url.origin !== origin || (post ? url.pathname !== '/planner/api' : !install && !url.pathname.startsWith('/planner/'))) {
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

async function guestTrip(owner, title) {
  const plan = createTrip({ title, currency: 'EUR', startDate: '2032-02-28', endDate: '2032-02-29',
    planning: { stage: 'Planning', notes: 'Private notebook', timeWindow: '', archived: false } });
  const [day] = plan.days;
  let trip = addVisit(plan, day.dayId, { name: 'Pier', note: 'Personal visit', time: '10:00', timeZone: 'UTC', durationMinutes: 10 });
  trip = addVisit(trip, day.dayId, { name: 'Park', estimateMinor: 100 });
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
  const a = await guestTrip(owner, 'East'), b = await guestTrip(owner, 'West');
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
  const proposal = makeProposal(a, [{ type: 'moveVisit', visitId: a.days[0].visits[1].visitId, dayId: a.days[1].dayId }], 'walk');
  const move = await data('preview', initial.scope, proposal);
  noSpending(move);
  const changed = await data('apply', initial.scope, { key: randomUUID(), base: baseOf(a),
    operation: { type: 'approve', preview: move } });
  noSpending(changed);
  assert.equal(changed.trip.days[1].visits[0].name, 'Park');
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

test('verified guest links are explicit, trip-specific and independent of role and spending access', async t => {
  const { client, ownerUid, guest, advance } = await setup(t);
  const owner = client(), visitor = client();
  await owner.login(ownerUid);
  const email = address(guest);
  const create = async title => (await owner.json({ action: 'save', expectedRevision: null,
    trip: createTrip({ title, relativeDays: 1, participants: ['Alex', 'Alex', 'Other person'] }) })).trip;
  const a = await create('North'), b = await create('South');
  const request = (trip, input) => ({ action: 'invitations', tripId: trip.tripId, input });
  const manage = (trip, input) => owner.json(request(trip, input));
  const invite = trip => manage(trip, { action: 'invite', role: 'viewer', email });
  const link = (listing, version, participantId) => ({ action: 'link', email, expectedVersion: version,
    expectedRosterVersion: listing.rosterVersion, participantId });
  const initial = await invite(a);
  const other = await invite(b);
  assert.deepEqual(initial.travelers, a.participants.map(({ id, name }, i) => ({ id, name, number: i + 1 })));
  assert.match(initial.rosterVersion, /^[a-f0-9]{64}$/);
  assert.notEqual(initial.rosterVersion, other.rosterVersion);
  assert.equal(initial.members[0].participantId, null);
  const initialLink = link(initial, initial.members[0].version, a.participants[1].id);
  const pending = (await manage(a, initialLink)).members[0];
  assert.equal(pending.status, 'pending');
  assert.equal(pending.participantId, a.participants[1].id);
  assert.equal((await owner.api(request(a, initialLink))).status, 409);
  const bad = link(initial, pending.version, b.participants[0].id);
  assert.equal((await owner.api(request(a, bad))).status, 422);
  assert.equal((await owner.api(request(a, { ...bad, participantId: 'Alex' }))).status, 422);
  assert.equal((await owner.api(request(a, { ...initialLink, guest }))).status, 422);
  advance();
  assert.equal((await visitor.login(guest)).status, 204);
  const select = trip => visitor.json({ action: 'select', tripId: trip.tripId });
  const load = async () => {
    const response = await visitor.send('/shared/api', { action: 'load' });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.ok(!JSON.stringify(result).includes(guest));
    assert.doesNotMatch(JSON.stringify(result), /Other person|@|budgetMinor|permissions|googleGuests/);
    assert.equal(result.trip.participants, undefined);
    assert.equal(result.trip.expenses, undefined);
    return result;
  };
  await select(a);
  const first = await load();
  assert.deepEqual(first.traveler, initial.travelers[1]);
  assert.equal(first.role, 'viewer');
  const preview = { action: 'preview', email, expectedVersion: pending.version, role: 'viewer',
    permissions: { spending: false, reservations: false } };
  const projected = await manage(a, preview);
  assert.deepEqual(projected.traveler, first.traveler);
  assert.deepEqual(projected.trip, first.trip);
  assert.ok(!JSON.stringify(projected).includes(email));
  const pick = link(initial, pending.version, a.participants[0].id);
  assert.equal((await visitor.api(request(a, pick))).status, 403);
  assert.equal((await visitor.send('/shared/api', { action: 'extension', scope: first.scope,
    input: { name: 'invitations', input: pick } })).status, 403);
  const linked = (await manage(a, pick)).members[0];
  assert.equal((await owner.api(request(a, preview))).status, 409);
  const changed = await load();
  assert.deepEqual(changed.traveler, initial.travelers[0]);
  assert.equal(changed.scope, first.scope);
  assert.notEqual(changed.travelerVersion, first.travelerVersion);
  assert.equal(changed.trip.revision, first.trip.revision);
  await select(b);
  assert.equal((await load()).traveler, null);
  await manage(b, link(other, other.members[0].version, b.participants[1].id));
  assert.deepEqual((await load()).traveler, other.travelers[1]);
  await select(a);
  const edit = { action: 'update', email, role: 'editor', permissions: { spending: false, reservations: false },
    expectedVersion: linked.version };
  const promoted = (await manage(a, edit)).members[0];
  assert.equal(promoted.participantId, a.participants[0].id);
  assert.ok([401, 403].includes((await visitor.send('/shared/api', { action: 'load', scope: first.scope })).status));
  assert.equal((await owner.api(request(a, link(initial, linked.version, null)))).status, 409);
  await visitor.login(guest);
  await select(a);
  const editor = await load();
  assert.equal(editor.role, 'editor');
  assert.deepEqual(editor.traveler, initial.travelers[0]);
  const apply = await visitor.send('/shared/api', { action: 'apply', scope: editor.scope, input: {
    key: randomUUID(), base: baseOf(editor.trip), operation: { type: 'add', dayId: a.days[0].dayId, visit: { name: 'Walk' } },
  } });
  assert.equal(apply.status, 200);
  assert.deepEqual((await apply.json()).traveler, editor.traveler);
  // Opening Manage access before another guest edits a visit must still
  // allow unlinking, since the participant IDs, labels and order are intact.
  const remove = link(initial, promoted.version, null);
  const removed = await manage(a, remove);
  const latest = await manage(a, { action: 'list' });
  assert.equal(removed.members[0].participantId, null);
  assert.equal((await load()).traveler, null);
  assert.equal(latest.rosterVersion, initial.rosterVersion);
  const fresh = { ...initialLink, expectedVersion: removed.members[0].version };
  await manage(a, fresh);
  await manage(a, { action: 'revoke', email });
  assert.ok([401, 403].includes((await visitor.send('/shared/api', { action: 'load' })).status));
  assert.equal((await owner.api(request(a, fresh))).status, 409);
  assert.equal((await invite(a)).members[0].participantId, null);
  advance();
  await visitor.login(guest);
  await select(a);
  assert.equal((await load()).traveler, null);
  await select(b);
  assert.deepEqual((await load()).traveler, other.travelers[1]);
});

test('removing a participant or reusing a position never transfers or resurrects a guest link', async t => {
  const { client, ownerUid, guest, advance } = await setup(t);
  const owner = client(), visitor = client();
  await owner.login(ownerUid);
  const email = address(guest);
  const { trip } = await owner.json({ action: 'save', expectedRevision: null,
    trip: createTrip({ title: 'Weekend', participants: ['First', 'Second'] }) });
  const { tripId } = trip;
  const manage = input => owner.json({ action: 'invitations', tripId, input });
  const initial = await manage({ action: 'invite', email, role: 'viewer' });
  const link = (row, id) => manage({ action: 'link', email, expectedVersion: row.members[0].version,
    expectedRosterVersion: row.rosterVersion, participantId: id });
  await link(initial, trip.participants[0].id);
  advance();
  await visitor.login(guest);
  await visitor.json({ action: 'select', tripId });
  const load = async () => (await (await visitor.send('/shared/api', { action: 'load' })).json()).traveler;
  assert.equal((await load()).name, 'First');
  const save = async (current, next) => (await owner.json({ action: 'save', expectedRevision: current.revision, trip: next })).trip;
  const changed = await save(trip, updateTrip(trip, { participants: ['Second'] }));
  assert.equal(changed.participants[0].id, trip.participants[0].id);
  assert.equal(await load(), null);
  const again = await save(changed, { ...trip, revision: changed.revision });
  assert.equal(await load(), null);
  const roster = await manage({ action: 'list' });
  assert.equal(roster.members[0].participantId, null);
  await link(roster, again.participants[1].id);
  assert.equal((await load()).name, 'Second');
  const gone = await save(again, updateTrip(again, { participants: ['First'] }));
  assert.equal(await load(), null);
  await save(gone, { ...again, revision: gone.revision });
  assert.equal(await load(), null);
});

test('two live browser sessions show only the selected traveler and update on reassignment and unlink', async t => {
  const assets = await buildClient(fileURLToPath(new URL('../../', import.meta.url)), { hosted: true });
  const { client, ownerUid, guest, advance } = await setup(t, assets);
  const owner = client(), visitor = client();
  await owner.login(ownerUid);
  const { trip } = await owner.json({ action: 'save', expectedRevision: null,
    trip: createTrip({ title: 'Harbor', relativeDays: 1, participants: ['Alex', 'Alex', 'Private passenger'] }) });
  const email = address(guest);
  await owner.json({ action: 'invitations', tripId: trip.tripId, input: { action: 'invite', role: 'editor', email } });
  advance();
  await visitor.login(guest);
  await visitor.json({ action: 'select', tripId: trip.tripId });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const host = await browser.newPage({ viewport: { width: 320, height: 760 } });
  const other = await browser.newPage({ viewport: { width: 320, height: 760 } });
  for (const page of [host, other]) page.setDefaultTimeout(7000);
  await routeSession(host, owner);
  await routeSession(other, visitor);
  await host.goto(origin + '/planner/#trip=' + trip.tripId);
  await other.goto(origin + '/shared/');
  const control = name => host.getByRole('button', { name, exact: true });
  await control('Manage access').click();
  const row = host.locator('#trip-invitations article');
  await row.getByText('Traveler unresolved', { exact: true }).waitFor();
  const select = row.getByRole('combobox', { name: 'Traveler for ' + email, exact: true });
  const summary = other.locator('#summary');
  await summary.getByText('Your traveler is unresolved.', { exact: true }).waitFor();
  assert.equal(await select.inputValue(), '');
  assert.deepEqual(await select.locator('option').allTextContents(),
    ['No linked traveler', 'Traveler 1 · Alex', 'Traveler 2 · Alex', 'Traveler 3 · Private passenger']);
  // The guest changes the itinerary after the owner opened the picker.
  await other.getByRole('button', { name: 'Add activity for day 1' }).click();
  await other.getByLabel('Activity name').fill('Guest walk');
  await other.getByRole('button', { name: 'Save activity' }).click();
  await other.getByText('Guest walk', { exact: true }).waitFor();
  for (const i of [1, 0, null]) {
    const participant = i === null ? null : trip.participants[i];
    await select.selectOption(participant?.id ?? '');
    if (i === 1) {
      await host.locator('#language').selectOption('es');
      const translated = row.getByRole('combobox', { name: 'Viajero de ' + email, exact: true });
      assert.equal(await translated.inputValue(), participant.id);
      assert.equal(await translated.locator('option:checked').innerText(), 'Viajero 2 · Alex');
      assert.ok(await control('Guardar viajero de ' + email).isEnabled());
      await host.locator('#language').selectOption('en');
      assert.equal(await select.inputValue(), participant.id);
    }
    await control('Save traveler for ' + email).click();
    const label = participant ? 'Traveler ' + (i + 1) + ' · Alex' : 'Traveler unresolved';
    await row.getByText(label, { exact: true }).first().waitFor();
    await summary.getByText(participant ? 'Your traveler · ' + label : 'Your traveler is unresolved.', { exact: true }).waitFor();
    assert.equal(await select.inputValue(), participant?.id ?? '');
    await control('Change access for ' + email).click();
    await control('Preview guest view').click();
    const preview = host.getByRole('region', { name: 'Guest preview' });
    await preview.getByText(participant ? 'Your traveler · ' + label : 'Your traveler is unresolved.', { exact: true }).waitFor();
    assert.doesNotMatch(await preview.innerText(), /@|Private passenger/);
    await control('Cancel').click();
    assert.doesNotMatch(await other.locator('body').innerText(), /@|Private passenger/);
    for (const page of [host, other]) assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  // A real roster change must invalidate the stale picker. The invitation
  // itself has not changed since it was unlinked.
  const loaded = await owner.json({ action: 'load', tripId: trip.tripId });
  const next = updateTrip(loaded.trip, { participants: ['Alex', 'Private passenger'] });
  await owner.json({ action: 'save', trip: next, expectedRevision: loaded.trip.revision });
  await select.selectOption(trip.participants[0].id);
  await control('Save traveler for ' + email).click();
  await host.getByText(/traveler list or invitation changed/i).waitFor();
  await control('Refresh access').click();
  await row.getByText('Traveler unresolved', { exact: true }).waitFor();
  assert.equal(await select.inputValue(), '');
  assert.equal(await select.locator('option').count(), 3);
  await control('Remove ' + email).click();
  await control('Confirm removal').click();
  await other.getByText('Access ended', { exact: true }).waitFor();
  assert.doesNotMatch(await other.locator('body').innerText(), /Alex|Harbor/);
});

test('two guests on the same trip see only their own explicit traveler and cannot forge another account', async t => {
  const { client, ownerUid, guest, outsider, advance } = await setup(t);
  const owner = client();
  await owner.login(ownerUid);
  const { trip } = await owner.json({ action: 'save', expectedRevision: null,
    trip: createTrip({ title: 'Weekend', participants: ['East', 'West'] }) });
  const { tripId } = trip;
  const manage = input => owner.json({ action: 'invitations', tripId, input });
  const accounts = [guest, outsider], visitors = [client(), client()];
  for (const [i, uid] of accounts.entries()) {
    const email = address(uid);
    const { members, rosterVersion } = await manage({ action: 'invite', role: 'viewer', email });
    const row = members.find(row => row.email === email);
    await manage({ action: 'link', email, expectedVersion: row.version,
      expectedRosterVersion: rosterVersion, participantId: trip.participants[i].id });
  }
  advance();
  for (const [i, person] of trip.participants.entries()) {
    const visitor = visitors[i];
    assert.equal((await visitor.login(accounts[i])).status, 204);
    await visitor.json({ action: 'select', tripId });
    const send = body => visitor.send('/shared/api', body);
    const result = await (await send({ action: 'load' })).json();
    assert.deepEqual(result.traveler, { ...person, number: i + 1 });
    const json = JSON.stringify(result);
    assert.ok(!json.includes(trip.participants[1 - i].id));
    assert.ok(!json.includes(trip.participants[1 - i].name));
    for (const uid of [...accounts, ownerUid]) assert.ok(!json.includes(uid));
    assert.equal((await send({ action: 'watch', scope: result.scope, input: { revision: trip.revision,
      role: 'viewer', travelerVersion: result.travelerVersion, uid: accounts[1 - i] } })).status, 422);
    const wrong = await send({ action: 'load', participantId: trip.participants[1 - i].id });
    assert.equal(wrong.status, 422);
  }
});

for (const name of ['Alex', '', 'Guest']) {
  test('deleting the first indistinguishable traveler requires an explicit new link for ' + (name || 'blank names'), async t => {
    const { client, ownerUid, guest, advance } = await setup(t);
    const owner = client(), visitor = client();
    await owner.login(ownerUid);
    const { trip } = await owner.json({ action: 'save', expectedRevision: null,
      trip: createTrip({ title: 'Duplicate travelers', participants: [name, name] }) });
    const { tripId } = trip;
    const email = address(guest);
    const request = input => ({ action: 'invitations', tripId, input });
    const manage = input => owner.json(request(input));
    const initial = await manage({ action: 'invite', email, role: 'viewer' });
    const link = listing => ({ action: 'link', email, participantId: listing.travelers[0].id,
      expectedRosterVersion: listing.rosterVersion, expectedVersion: listing.members[0].version });
    const previous = await manage(link(initial));
    advance();
    await visitor.login(guest);
    await visitor.json({ action: 'select', tripId });
    const load = async () => (await (await visitor.send('/shared/api', { action: 'load' })).json()).traveler;
    assert.deepEqual(await load(), initial.travelers[0]);
    const reduced = updateTrip(trip, { participants: [name] });
    assert.equal(reduced.participants[0].id, trip.participants[0].id);
    await owner.json({ action: 'save', trip: reduced, expectedRevision: trip.revision });
    assert.equal(await load(), null);
    const current = await manage({ action: 'list' });
    assert.equal(current.members[0].participantId, null);
    assert.notEqual(current.members[0].version, previous.members[0].version);
    assert.notEqual(current.rosterVersion, previous.rosterVersion);
    assert.equal((await owner.api(request({ ...link(current), expectedRosterVersion: previous.rosterVersion }))).status, 409);
    assert.equal((await owner.api(request(link(previous)))).status, 409);
    await manage(link(current));
    assert.deepEqual(await load(), current.travelers[0]);
  });
}

test('removing the first duplicate in the planner clears both open views until the owner explicitly relinks', async t => {
  const assets = await buildClient(fileURLToPath(new URL('../../', import.meta.url)), { hosted: true });
  const { client, ownerUid, guest, advance } = await setup(t, assets);
  const owner = client(), visitor = client();
  await owner.login(ownerUid);
  const { trip } = await owner.json({ action: 'save', expectedRevision: null,
    trip: createTrip({ title: 'Duplicate visitors', relativeDays: 1, participants: ['Alex', 'Alex'] }) });
  const tripId = trip.tripId, email = address(guest);
  const manage = input => owner.json({ action: 'invitations', tripId, input });
  const invitation = await manage({ action: 'invite', role: 'viewer', email });
  await manage({ action: 'link', email, participantId: trip.participants[0].id,
    expectedVersion: invitation.members[0].version, expectedRosterVersion: invitation.rosterVersion });
  advance();
  await visitor.login(guest);
  await visitor.json({ action: 'select', tripId });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const host = await browser.newPage(), other = await browser.newPage();
  for (const page of [host, other]) page.setDefaultTimeout(7000);
  await routeSession(host, owner);
  await routeSession(other, visitor);
  await host.goto(origin + '/planner/#trip=' + tripId);
  await other.goto(origin + '/shared/');
  const linked = other.getByText('Your traveler · Traveler 1 · Alex', { exact: true });
  await linked.waitFor();
  const click = name => host.getByRole('button', { name, exact: true }).click();
  await click('Edit trip');
  const field = host.getByLabel('Travelers', { exact: true });
  assert.equal(await field.inputValue(), 'Alex, Alex');
  await field.focus();
  await field.evaluate(node => node.setSelectionRange(0, 6));
  await host.keyboard.press('Backspace');
  assert.equal(await field.inputValue(), 'Alex');
  await click('Save changes');
  await other.getByText('Your traveler is unresolved.', { exact: true }).waitFor();
  assert.equal(await linked.count(), 0);
  await click('Manage access');
  const row = host.locator('#trip-invitations article');
  await row.getByText('Traveler unresolved', { exact: true }).waitFor();
  const select = row.getByRole('combobox', { name: 'Traveler for ' + email });
  assert.equal(await select.inputValue(), '');
  await select.selectOption(trip.participants[0].id);
  assert.equal((await manage({ action: 'list' })).members[0].participantId, null);
  await click('Save traveler for ' + email);
  await linked.waitFor();
});

test('inconsistent guest records cannot change traveler links or end the owner session', async t => {
  const { client, ownerUid, guest, tripId, registry, advance } = await setup(t);
  const owner = client(), visitor = client();
  await owner.login(ownerUid);
  const email = address(guest);
  const request = input => ({ action: 'invitations', tripId, input });
  const listing = await owner.json(request({ action: 'invite', email, role: 'viewer' }));
  const expectedRosterVersion = listing.rosterVersion;
  const linked = await owner.json(request({ action: 'link', email, expectedRosterVersion,
    expectedVersion: listing.members[0].version, participantId: listing.travelers[0].id }));
  const expectedVersion = linked.members[0].version;
  const input = { action: 'link', email, expectedRosterVersion, expectedVersion, participantId: null };
  const entry = registry.collection('googleGuests').doc(guest);
  const member = registry.collection('members').doc(guest);
  const pending = (await entry.get()).data();
  advance();
  assert.equal((await visitor.login(guest)).status, 204);
  const active = (await entry.get()).data(), membership = (await member.get()).data();
  const { scope } = await (await owner.send('/shared/api', { action: 'load' })).json();
  const invalid = { spending: 1, reservations: false };
  for (const [row, grant] of [
    [{ ...active, permissions: invalid }, membership],
    [active, { ...membership, permissions: invalid }],
    [active, { ...membership, permissions: { spending: true, reservations: false } }],
    [active, { ...membership, role: 'editor' }],
    [active, null],
    [pending, membership],
    [{ ...pending, permissions: invalid }, null],
  ]) {
    await entry.set(row);
    if (grant) await member.set(grant);
    else await member.delete();
    assert.equal((await owner.api(request(input))).status, 409);
    assert.equal((await owner.send('/shared/api', { action: 'extension', scope,
      input: { name: 'invitations', input } })).status, 409);
    assert.equal((await owner.send('/shared/api', { action: 'load', scope })).status, 200);
    assert.deepEqual((await entry.get()).data(), row);
    assert.deepEqual((await member.get()).data(), grant ?? undefined);
  }
});

for (const view of ['shared', 'planner']) test('a blocked guest can be repaired after a stale traveler save in ' + view, async t => {
  const assets = await buildClient(fileURLToPath(new URL('../../', import.meta.url)), { hosted: true });
  const { client, ownerUid, guest, tripId, registry, advance } = await setup(t, assets);
  const owner = client(), visitor = client();
  await owner.login(ownerUid);
  const email = address(guest);
  const manage = input => owner.json({ action: 'invitations', tripId, input });
  const listing = await manage({ action: 'invite', email, role: 'viewer' });
  advance();
  assert.equal((await visitor.login(guest)).status, 204);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(7000);
  await routeSession(page, owner);
  await page.goto(origin + (view === 'shared' ? '/shared/' : '/planner/#trip=' + tripId));
  const button = name => page.getByRole('button', { name, exact: true });
  await button('Manage access').click();
  const panel = page.locator('#trip-invitations');
  const row = panel.locator('article');
  const select = row.getByRole('combobox', { name: 'Traveler for ' + email, exact: true });
  await select.selectOption(listing.travelers[0].id);
  await registry.collection('googleGuests').doc(guest).update({ permissions: { spending: 1, reservations: false } });
  const save = page.waitForResponse(response => {
    const request = response.request();
    if (request.method() !== 'POST') return false;
    const { input } = request.postDataJSON();
    return input?.action === 'link' || input?.input?.action === 'link';
  });
  await button('Save traveler for ' + email).click();
  assert.equal((await save).status(), 409);
  await panel.getByText(/traveler list or invitation changed/i).waitFor();
  await button('Refresh access').click();
  await row.getByText(/Access blocked/).waitFor();
  await row.getByText(/repair access/i).waitFor();
  assert.equal(await select.count(), 0);
  assert.ok(await button('Remove ' + email).isEnabled());
  await button('Change access for ' + email).click();
  await button('Save access').click();
  await panel.getByText(/Access updated/).waitFor();
  assert.equal(await select.inputValue(), '');
  assert.equal((await manage({ action: 'list' })).members[0].participantId, null);
});

test('an inconsistent guest role blocks a repair without affecting owner access', async t => {
  const { client, ownerUid, guest, tripId, registry, advance } = await setup(t);
  const owner = client(), visitor = client();
  await owner.login(ownerUid);
  const email = address(guest);
  const initial = await owner.json({ action: 'invitations', tripId, input: { action: 'invite', email, role: 'viewer' } });
  advance();
  await visitor.login(guest);
  const { scope } = await (await owner.send('/shared/api', { action: 'load' })).json();
  const member = registry.collection('members').doc(guest);
  await member.delete();
  const input = { action: 'update', email, expectedVersion: initial.members[0].version,
    role: 'editor', permissions: { spending: false, reservations: false } };
  assert.equal((await owner.send('/shared/api', { action: 'extension', scope,
    input: { name: 'invitations', input } })).status, 409);
  assert.equal((await member.get()).exists, false);
  const result = await owner.json({ action: 'invitations', tripId, input: { action: 'revoke', email } });
  assert.deepEqual(result.members, []);
});

test('repairing a divergent membership preserves the explicit traveler and rejects blocked link changes', async t => {
  const { client, ownerUid, guest, tripId, registry, advance } = await setup(t);
  const owner = client(), visitor = client();
  await owner.login(ownerUid);
  const email = address(guest);
  const request = input => ({ action: 'invitations', tripId, input });
  const manage = input => owner.json(request(input));
  const permissions = { spending: true, reservations: false };
  const rights = { email, role: 'editor', permissions };
  const initial = await manage({ action: 'invite', ...rights });
  const [traveler] = initial.travelers;
  const link = { action: 'link', email, expectedRosterVersion: initial.rosterVersion };
  const linked = await manage({ ...link, expectedVersion: initial.members[0].version, participantId: traveler.id });
  advance();
  assert.equal((await visitor.login(guest)).status, 204);
  const load = async () => (await visitor.send('/shared/api', { action: 'load' })).json();
  assert.deepEqual((await load()).traveler, traveler);
  await registry.collection('members').doc(guest).update({ role: 'viewer' });
  const { members: [blocked] } = await manage({ action: 'list' });
  assert.equal(blocked.blocked, true);
  assert.equal(blocked.participantId, traveler.id);
  assert.equal((await owner.api(request({ ...link, expectedVersion: blocked.version, participantId: null }))).status, 409);
  const preview = expectedVersion => request({ action: 'preview', ...rights, expectedVersion });
  assert.equal((await owner.api(preview(linked.members[0].version))).status, 409);
  const review = await owner.json(preview(blocked.version));
  assert.deepEqual(review.traveler, traveler);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(7000);
  await routeSession(page, owner);
  await page.goto(origin + '/shared/');
  const button = name => page.getByRole('button', { name, exact: true });
  await button('Manage access').click();
  const row = page.locator('#trip-invitations article');
  await row.getByText(/Access blocked/).waitFor();
  const picker = row.getByRole('combobox', { name: 'Traveler for ' + email, exact: true });
  assert.equal(await picker.count(), 0);
  await button('Change access for ' + email).click();
  await button('Preview guest view').click();
  await page.getByRole('region', { name: 'Guest preview' }).getByText(/Your traveler · Traveler 1/).waitFor();
  await button('Save access').click();
  await row.getByText(/Active/).waitFor();
  assert.equal(await picker.inputValue(), traveler.id);
  const [fixed] = (await manage({ action: 'list' })).members;
  const unchanged = await manage({ action: 'update', ...rights, expectedVersion: fixed.version });
  assert.deepEqual(unchanged.members[0], fixed);
  assert.deepEqual(unchanged.travelers, initial.travelers);
  assert.equal(unchanged.rosterVersion, initial.rosterVersion);
  assert.equal((await visitor.login(guest)).status, 204);
  assert.deepEqual((await load()).traveler, traveler);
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

test('the install surface is public and independent of the session while planner data stays private', async t => {
  const assets = await buildClient(fileURLToPath(new URL('../../', import.meta.url)), { hosted: true });
  const { client, ownerUid, tripId } = await setup(t, assets);
  const owner = client();
  const resource = async path => {
    const response = await owner.send(path);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('set-cookie'), null);
    assert.match(response.headers.get('cache-control'), /no-store/);
    return response;
  };
  const manifest = await resource('/app.webmanifest');
  assert.match(manifest.headers.get('content-type'), /application\/manifest\+json/);
  const data = await manifest.json();
  assert.equal(data.start_url, '/');
  assert.equal(data.scope, '/');
  assert.equal(data.id, '/');
  assert.equal(data.display, 'standalone');
  assert.equal(data.name, 'Travel Planner');
  assert.deepEqual(data.icons.map(x => x.sizes), ['192x192', '512x512']);
  for (const size of [180, 192, 512]) {
    const path = size === 180 ? '/app-180.png' : data.icons.find(x => x.sizes === size+'x'+size).src;
    const response = await resource(path);
    assert.equal(response.headers.get('content-type'), 'image/png');
    const png = Buffer.from(await response.arrayBuffer());
    assert.equal(png.subarray(1, 4).toString(), 'PNG');
    assert.equal(png.readUInt32BE(16), size);
    assert.equal(png.readUInt32BE(20), size);
  }
  const worker = await (await resource('/install-worker.js')).text();
  assert.ok(!worker.includes(tripId));
  assert.equal((await owner.send('/planner/')).status, 401);
  assert.equal((await owner.login(ownerUid)).status, 204);
  const doc = await owner.send('/planner/');
  assert.match(doc.headers.get('content-security-policy'), /worker-src 'self'/);
  const html = await doc.text();
  assert.match(html, /rel="manifest" href="\/app.webmanifest"/);
  assert.match(html, /rel="apple-touch-icon" href="\/app-180.png"/);
  assert.match(html, /src="\/install.js"/);
  assert.equal(await (await resource('/install-worker.js')).text(), worker);
  assert.equal((await owner.send('/logout', {})).status, 204);
  assert.equal((await owner.send('/planner/app.js')).status, 401);
  assert.deepEqual(await (await resource('/app.webmanifest')).json(), data);
  for (const path of ['/app-48.png', '/app.webmanifest?test', '/install-worker.js/extra']) {
    assert.equal((await owner.send(path)).status, 404);
  }
});

for (const engine of [chromium, webkit]) {
  test(engine.name() + ' shows the install guide on sign-in and in the loaded owner library', async t => {
    const { createGoogleLogin } = await import('../google-login.mjs');
    const { buildGoogleLogin } = await import('../../scripts/build-google-login.mjs');
    const root = fileURLToPath(new URL('../../', import.meta.url));
    const proxy = { script: buildGoogleLogin(root), loginPage: createGoogleLogin({ projectId, apiKey: randomBytes(27).toString('base64url'),
      authDomain: projectId + '.firebaseapp.com', planner: true }) };
    const { client, ownerUid } = await setup(t, await buildClient(root, { hosted: true }), proxy);
    const owner = proxy.identity = client();
    const browser = await engine.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 320, height: 700 }, hasTouch: true });
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.name));
    // The bundled client initializes in the browser. No popup, provider
    // connection or real sign-in is needed for the discoverability check.
    await page.context().route('**/*', route => new URL(route.request().url()).origin === proxy.origin
      ? route.continue() : route.abort());
    const guide = async () => {
      const summary = page.getByText('Install Travel Planner', { exact: true });
      await summary.waitFor();
      await page.evaluate(() => {
        const event = new Event('beforeinstallprompt', { cancelable: true });
        event.prompt = async () => {};
        event.userChoice = Promise.resolve({ outcome: 'dismissed' });
        window.dispatchEvent(event);
      });
      const install = page.getByRole('button', { name: 'Install app', exact: true });
      assert.ok(await install.isVisible());
      await page.locator('#language').selectOption('es');
      await page.getByText('Instalar Travel Planner', { exact: true }).waitFor();
      const spanish = page.getByRole('button', { name: 'Instalar aplicación', exact: true });
      assert.ok(await spanish.isVisible());
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.locator('#language').selectOption('en');
      await install.waitFor();
      assert.equal(await summary.evaluate(node => node.parentElement.open), false);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await install.tap();
      assert.ok(await install.isHidden());
      await summary.tap();
      const details = page.locator('details[open]').filter({ has: summary });
      const instructions = await details.innerText();
      assert.match(instructions, /Safari.*Add to Home Screen.*Open as Web App/);
      assert.match(instructions, /Chrome.*Install app/);
      await page.locator('#language').selectOption('es');
      const translated = page.locator('details[open]').filter({ hasText: 'Instalar Travel Planner' });
      assert.match(await translated.innerText(), /Safari.*Compartir.*Chrome.*Instalar aplicación/);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.locator('#language').selectOption('en');
      await summary.waitFor();
    };
    await page.goto(proxy.origin + '/');
    await guide();
    const signIn = page.getByRole('button', { name: 'Continue with Google', exact: true });
    assert.equal(await signIn.isEnabled(), true);
    assert.equal((await owner.login(ownerUid)).status, 204);
    await page.goto(proxy.origin + '/planner/');
    await page.getByRole('heading', { level: 1, name: 'My trips' }).waitFor();
    await page.getByRole('button', { name: 'Original trip' }).waitFor();
    await guide();
    assert.deepEqual(errors, []);
    assert.deepEqual(await page.evaluate(() => caches.keys()), []);
  });
}

test('standalone launch keeps a deep link and rechecks expiry, sign-out and guest revocation', async t => {
  const { createGoogleLogin } = await import('../google-login.mjs');
  const assets = await buildClient(fileURLToPath(new URL('../../', import.meta.url)), { hosted: true });
  const apiKey = randomBytes(27).toString('base64url');
  const proxy = { loginPage: createGoogleLogin({ projectId, apiKey,
    authDomain: projectId + '.firebaseapp.com', planner: true }) };
  const { client, ownerUid, guest, tripId, advance } = await setup(t, assets, proxy);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 800 } });
  page.setDefaultTimeout(9000);
  await page.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }));
  const errors = [];
  page.on('pageerror', error => errors.push(error.name));
  const owner = proxy.identity = client();
  const home = proxy.origin + '/', link = home + 'planner/#trip=' + tripId;
  const signedOut = async () => {
    await page.getByRole('button', { name: 'Continue with Google' }).waitFor();
    assert.doesNotMatch(await page.locator('body').innerText(), /Original trip|My trips/);
  };
  await page.goto(link);
  await signedOut();
  await page.waitForFunction(() => navigator.serviceWorker.controller);
  assert.equal(page.url(), home + '#trip=' + tripId);
  assert.equal((await owner.login(ownerUid)).status, 204);
  await page.reload();
  await page.getByRole('heading', { name: 'Original trip', level: 1 }).waitFor();
  assert.equal(page.url(), link);
  assert.equal(await page.getByText('Install Travel Planner').isVisible(), false);
  // A saved link must go through authorization again, even after
  // reconnecting from the installed app while the session expires.
  proxy.disconnected = true;
  assert.equal((await page.reload()).status(), 503);
  assert.equal(page.url(), link);
  assert.doesNotMatch(await page.locator('body').innerText(), /Original trip|My trips/);
  assert.ok(!(await page.content()).includes(tripId));
  advance(1800001);
  proxy.disconnected = false;
  await page.getByRole('button', { name: 'Try again' }).click();
  await signedOut();
  assert.equal(page.url(), home + '#trip=' + tripId);
  assert.deepEqual(await page.evaluate(() => caches.keys()), []);
  await owner.login(ownerUid);
  await page.goto(home);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await signedOut();
  await page.goto(link);
  await signedOut();
  await owner.login(ownerUid);
  await owner.json({ action: 'invitations', tripId, input: { action: 'invite', email: address(guest), role: 'viewer' } });
  advance();
  proxy.identity = client();
  assert.equal((await proxy.identity.login(guest)).status, 204);
  await page.goto(home);
  await page.getByRole('heading', { name: 'Shared with me' }).waitFor();
  await owner.json({ action: 'invitations', tripId, input: { action: 'revoke', email: address(guest) } });
  await page.goto(home);
  await signedOut();
  assert.deepEqual(await page.evaluate(() => caches.keys()), []);
  assert.deepEqual(errors, []);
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

async function deviceCase(t, proxy) {
  if (proxy) proxy.loginPage = {
    html: '<!doctype html><html lang="en"><head><title>Sign in</title></head><body><main><h1>Sign in</h1></main></body></html>',
    csp: "default-src 'none'; script-src 'self'; connect-src 'self'",
  };
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const { client, ownerUid, guest, outsider, advance } = await setup(t, await buildClient(root, { hosted: true }), proxy);
  const owner = client(), editor = client(), viewer = client();
  await owner.login(ownerUid);
  let trip = createTrip({ title: 'Coast', startDate: '2039-01-10', endDate: '2039-01-12', currency: 'EUR' });
  const names = ['Seaside', 'Pier', 'Third day secret'];
  for (const day of trip.days) trip = addVisit(trip, day.dayId, {
    name: names[day.offset], location: 'Beach', note: 'Private reminder', time: '10:00', timeZone: 'UTC',
  });
  trip = addExpense(trip, trip.days[0].dayId, { description: 'Private expense', amountMinor: 781 });
  trip = (await owner.json({ action: 'save', trip, expectedRevision: null })).trip;
  const { tripId } = trip;
  const member = input => owner.json({ action: 'invitations', tripId, input });
  await member({ action: 'invite', email: address(guest), role: 'editor' });
  await member({ action: 'invite', email: address(outsider), role: 'viewer' });
  advance();
  for (const [session, uid] of [[editor, guest], [viewer, outsider]]) {
    await session.login(uid);
    await session.json({ action: 'select', tripId });
  }
  if (proxy) proxy.identity = editor;
  return { owner, ownerUid, guest, outsider, editor, viewer, trip, advance, member,
    revoke: () => member({ action: 'revoke', email: address(guest) }),
    load: async () => (await owner.json({ action: 'load', tripId })).trip };
}

test('device days commit one atomic, scoped completion batch and never authorize a stale receipt after revocation', async t => {
  const { editor, viewer, trip, load, revoke } = await deviceCase(t);
  const shared = (session, input) => session.send('/shared/api', input);
  const { scope } = await (await shared(editor, { action: 'load' })).json();
  const operation = { type: 'completeOffline', completions: trip.days.slice(0, 2).map(day =>
    ({ visitId: day.visits[0].visitId, actualDate: day.date })) };
  const body = { action: 'apply', scope, input: { base: baseOf(trip), operation, key: randomUUID() } };
  const readOnly = await (await shared(viewer, { action: 'load' })).json();
  assert.equal((await shared(viewer, { ...body, scope: readOnly.scope })).status, 403);
  for (const completions of [[], Array(31).fill(operation.completions[0]), [operation.completions[0], operation.completions[0]],
    [operation.completions[0], { ...operation.completions[1], visitId: 'foreign' }],
    [{ ...operation.completions[0], note: 'forged' }], [{ ...operation.completions[0], actualDate: '2039-02-31' }]]) {
    assert.equal((await shared(editor, { ...body, input: { ...body.input, operation: { ...operation, completions } } })).status, 422);
    assert.deepEqual(await load(), trip);
  }
  const first = await shared(editor, body);
  assert.equal(first.status, 200);
  assert.equal((await first.json()).replayed, false);
  assert.equal((await (await shared(editor, body)).json()).replayed, true);
  const latest = await load();
  assert.equal(latest.revision, trip.revision + 1);
  assert.equal(latest.factsRevision, trip.factsRevision + 2);
  assert.equal(latest.visitFacts.length, 2);
  assert.deepEqual(latest.expenses, trip.expenses);
  const stale = await shared(editor, { ...body, input: { ...body.input, key: randomUUID() } });
  assert.equal(stale.status, 409);
  assert.deepEqual(await stale.json(), { reason: 'uncommitted' });
  const collision = await shared(editor, { ...body, input: { ...body.input, base: baseOf(latest) } });
  assert.equal(collision.status, 409);
  assert.deepEqual(await collision.json(), {});
  const invalid = await shared(editor, { ...body, input: { ...body.input, base: baseOf(latest), key: randomUUID() } });
  assert.equal(invalid.status, 422);
  assert.deepEqual(await invalid.json(), { reason: 'uncommitted' });
  await revoke();
  assert.equal((await shared(editor, body)).status, 401);
  assert.deepEqual(await load(), latest);
});

const daysKey = 'travel-planner:selected-days:v2';
async function keepTwo(page, proxy) {
  page.setDefaultTimeout(7500);
  await page.goto(proxy.origin + '/shared/');
  await page.getByText('Keep days on this device', { exact: true }).click();
  await page.getByRole('checkbox', { name: /^Day 1 ·/ }).check();
  await page.getByRole('checkbox', { name: /^Day 2 ·/ }).check();
  await page.getByRole('button', { name: 'Save selected days' }).click();
  await page.getByText(/2 saved days/).first().waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const saved = await page.evaluate(key => localStorage.getItem(key), daysKey);
  assert.match(saved, /Seaside/);
  assert.match(saved, /Pier/);
  assert.doesNotMatch(saved, /Third day|Private reminder|Private expense|2039-01-12|expenses|reservations|traveler|scopeToken/);
  const keys = await page.evaluate(async () => (await (await caches.open('travel-planner-reader-v2')).keys())
    .map(request => new URL(request.url).pathname));
  assert.ok(keys.includes('/shared/saved.html'));
  assert.ok(keys.every(path => /^\/shared\/(?:saved[.]html|style[.]css|(?:client|offline|saved|(?:ui|domain)\/today|i18n\/(?:language|shared|domain))[.]mjs)$/.test(path)));
}

for (const engine of [chromium, webkit]) test(engine.name() + ' device days reopen offline, queue a visit and recover a lost commit once', async t => {
  const proxy = {};
  const { load, trip } = await deviceCase(t, proxy);
  const profile = mkdtempSync(join(tmpdir(), 'device-reader-'));
  const launch = () => engine.launchPersistentContext(profile, { viewport: { width: 320, height: 750 }, hasTouch: true });
  let context = await launch();
  t.after(async () => { await context.close(); rmSync(profile, { recursive: true, force: true }); });
  const errors = [];
  const open = async () => {
    const page = await context.newPage();
    page.setDefaultTimeout(8500);
    page.on('pageerror', error => errors.push(error.name));
    return page;
  };
  const first = await open();
  await keepTwo(first, proxy);
  await first.locator('#language').selectOption('es');
  await first.getByText(/2 días guardados/).first().waitFor();
  await first.close();
  if (engine === chromium) {
    await context.close();
    context = await launch();
  }
  proxy.disconnected = true;
  const page = await open();
  const url = proxy.origin + '/';
  await page.goto(url);
  await page.getByRole('heading', { name: 'Seaside', exact: true }).waitFor();
  await page.getByRole('heading', { name: 'Pier', exact: true }).waitFor();
  assert.equal(await page.locator('html').getAttribute('lang'), 'es');
  assert.doesNotMatch(await page.locator('body').innerText(), /Third day|Private reminder|Private expense/);
  await page.locator('#language').selectOption('en');
  await page.getByRole('button', { name: 'Complete Seaside' }).tap();
  await page.getByText('Waiting to sync', { exact: true }).waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const read = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)), daysKey);
  const queued = await read();
  assert.equal((await load()).revision, trip.revision);
  proxy.disconnected = false;
  proxy.dropFirstApply = true;
  await page.getByRole('button', { name: 'Sync now' }).tap();
  await page.getByText(/could not confirm/).waitFor();
  assert.deepEqual((await read()).pending, queued.pending);
  assert.equal((await load()).revision, trip.revision + 1);
  await page.reload();
  await page.getByText('Waiting to sync', { exact: true }).waitFor();
  proxy.disconnected = false;
  await page.getByRole('button', { name: 'Sync now' }).tap();
  await page.getByText('Visits confirmed', { exact: true }).waitFor();
  assert.equal((await read()).pending, null);
  const current = await load();
  assert.equal(current.revision, trip.revision + 1);
  assert.equal(current.visitFacts.length, 1);
  assert.equal(current.visitFacts[0].visitId, trip.days[0].visits[0].visitId);
  await page.getByRole('button', { name: 'Remove saved days' }).tap();
  await page.getByText('Saved days removed', { exact: true }).waitFor();
  assert.equal(await read(), null);
  assert.deepEqual(errors, []);
});

for (const outcome of ['conflict', 'revoked', 'expired', 'sign out', 'removed', 'viewer']) {
  test('device days recheck limits after ' + outcome, async t => {
    const proxy = {};
    const { owner, ownerUid, guest, editor, viewer, trip, load, revoke, advance } = await deviceCase(t, proxy);
    if (outcome === 'viewer') proxy.identity = viewer;
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 320, height: 700 } });
    await keepTwo(page, proxy);
    const read = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)), daysKey);
    if (outcome === 'sign out') {
      await page.goto(proxy.origin + '/planner/');
      await page.getByRole('button', { name: 'Sign out' }).click();
      await page.waitForURL(proxy.origin + '/');
      assert.equal(await read(), null);
      return;
    }
    proxy.disconnected = true;
    await page.goto(proxy.origin + '/shared/saved.html');
    await page.getByRole('heading', { name: 'Pier' }).waitFor();
    if (outcome === 'viewer') {
      assert.equal(await page.getByRole('button', { name: /Complete/ }).count(), 0);
      return;
    }
    await page.getByRole('button', { name: 'Complete Seaside' }).click();
    await page.getByText('Waiting to sync', { exact: true }).waitFor();
    if (outcome === 'removed') {
      await page.evaluate(key => {
        const copy = JSON.parse(localStorage.getItem(key));
        copy.savedAt -= 86400000;
        localStorage.setItem(key, JSON.stringify(copy));
      }, daysKey);
      await page.getByText('Unsent visits expired. Check the live trip before recording them again.').waitFor();
      assert.doesNotMatch(await page.locator('body').innerText(), /Seaside|Pier/);
      assert.equal(await read(), null);
      return;
    }
    if (outcome === 'conflict') {
      await owner.json({ action: 'save', expectedRevision: trip.revision,
        trip: addExpense(trip, trip.days[0].dayId, { description: 'New payment', amountMinor: 100 }) });
    } else if (outcome === 'revoked') await revoke();
    else advance(31 * 60000);
    proxy.disconnected = false;
    await page.getByRole('button', { name: 'Sync now' }).click();
    if (outcome === 'conflict') {
      await page.getByText(/The trip changed/).waitFor();
      assert.ok((await read()).conflict);
      assert.equal(await page.getByRole('button', { name: 'Sync now' }).count(), 0);
      assert.equal((await load()).expenses.length, 2);
    } else if (outcome === 'expired') {
      await page.getByText('Sign in again to sync saved days. Your queued visits are still on this device.').waitFor();
      const pending = (await read()).pending;
      assert.ok(pending);
      await page.getByRole('heading', { name: 'Seaside' }).waitFor();
      await page.reload();
      await page.getByText('Sign in again to sync saved days. Your queued visits are still on this device.').waitFor();
      assert.deepEqual((await read()).pending, pending);
      await editor.login(guest);
      await owner.login(ownerUid);
      await page.goto(proxy.origin + '/');
      await page.getByText('Visits confirmed', { exact: true }).waitFor();
      assert.equal((await read()).pending, null);
      assert.equal((await load()).visitFacts.length, 1);
      return;
    } else {
      await page.getByText('Access ended. Saved days and unsent visits were removed.').waitFor();
      assert.equal(await read(), null);
      assert.doesNotMatch(await page.locator('body').innerText(), /Seaside|Pier/);
    }
    assert.deepEqual((await load()).visitFacts ?? [], []);
  });
}

test('device days refuse a foreign deep link and visibly reconcile from the installed online home page', async t => {
  const proxy = {};
  const { load, trip } = await deviceCase(t, proxy);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 700 } });
  await keepTwo(page, proxy);
  proxy.disconnected = true;
  await page.goto(proxy.origin + '/planner/#trip=unrelated');
  await page.getByText('No saved days for this link.').waitFor();
  assert.doesNotMatch(await page.locator('body').innerText(), /Coast|Seaside|Pier/);
  await page.goto(proxy.origin + '/shared/saved.html');
  await page.getByRole('button', { name: 'Complete Pier' }).click();
  await page.getByText('Waiting to sync', { exact: true }).waitFor();
  proxy.disconnected = false;
  await page.goto(proxy.origin + '/');
  await page.getByText('Visits confirmed', { exact: true }).waitFor();
  await page.getByRole('link', { name: 'Open saved days' }).waitFor();
  assert.equal((await load()).revision, trip.revision + 1);
  assert.equal((await load()).visitFacts[0].visitId, trip.days[1].visits[0].visitId);
  assert.equal(await page.evaluate(key => JSON.parse(localStorage.getItem(key)).pending, daysKey), null);
  await page.locator('#language').selectOption('es');
  await page.getByText('Visitas confirmadas', { exact: true }).waitFor();
  await page.getByRole('link', { name: 'Abrir días guardados' }).waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
});

test('reader logout closes the other shared tab even if disconnected without a broadcast channel', async t => {
  const proxy = {};
  await deviceCase(t, proxy);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 320, height: 700 } });
  await context.addInitScript(() => { delete window.BroadcastChannel; });
  const live = await context.newPage();
  await keepTwo(live, proxy);
  const reader = await context.newPage();
  reader.setDefaultTimeout(7000);
  proxy.disconnected = true;
  await reader.goto(proxy.origin + '/shared/saved.html');
  await reader.getByRole('button', { name: 'Sign out' }).click();
  await reader.getByText(/Sign out of the host again/).waitFor();
  assert.equal(await reader.evaluate(key => localStorage.getItem(key), daysKey), null);
  await live.getByText('Closed', { exact: true }).waitFor();
  assert.doesNotMatch(await live.locator('body').innerText(), /Coast|Seaside|Pier|Third day secret/);
});

async function queuedDevice(t) {
  const proxy = {};
  const fixture = await deviceCase(t, proxy);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 700 } });
  await keepTwo(page, proxy);
  proxy.disconnected = true;
  await page.goto(proxy.origin + '/shared/saved.html');
  await page.getByRole('button', { name: 'Complete Pier' }).click();
  await page.getByText('Waiting to sync', { exact: true }).waitFor();
  const read = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)), daysKey);
  const saved = await read();
  proxy.disconnected = false;
  return { ...fixture, proxy, page, read, saved };
}

test('saved access retains a queued trip across another selection and returns by explicit action only', async t => {
  const { page, proxy, load, read, saved, editor, owner, guest, advance } = await queuedDevice(t);
  proxy.forwardSelection = true;
  const other = await guestTrip(owner, 'Other coast');
  await owner.json({ action: 'invitations', tripId: other.tripId, input: { action: 'invite', role: 'editor', email: address(guest) } });
  advance();
  await editor.json({ action: 'select', tripId: other.tripId });
  await page.goto(proxy.origin + '/shared/');
  await page.getByRole('heading', { name: 'Other coast' }).waitFor();
  assert.deepEqual((await read()).pending, saved.pending);
  await page.goto(proxy.origin + '/planner/');
  await page.getByText('Another trip is selected. Open saved days to resume.').waitFor();
  assert.deepEqual((await read()).pending, saved.pending);
  // A hard refresh can bypass the controlling worker. Host mode must
  // still come from the protected page.
  await page.addInitScript(() => Object.defineProperty(navigator.serviceWorker, 'controller', { value: null }));
  await page.getByRole('link', { name: 'Open saved days' }).click();
  await page.getByRole('button', { name: 'Return to saved trip' }).waitFor();
  assert.doesNotMatch(await page.locator('body').innerText(), /Seaside|Pier|Other coast/);
  assert.deepEqual((await read()).pending, saved.pending);
  assert.deepEqual((await load()).visitFacts ?? [], []);
  await page.getByRole('button', { name: 'Return to saved trip' }).click();
  await page.getByText('Visits confirmed', { exact: true }).waitFor();
  assert.equal((await read()).pending, null);
  assert.equal((await load()).visitFacts.length, 1);
});

test('saved access visibly removes a previous account on the planner home without transferring its visits', async t => {
  const { page, proxy, read, owner, load } = await queuedDevice(t);
  proxy.identity = owner;
  await page.goto(proxy.origin + '/planner/');
  await page.getByText('Access ended. Saved days and unsent visits were removed.').waitFor();
  assert.equal(await read(), null);
  assert.deepEqual((await load()).visitFacts ?? [], []);
});

for (const committed of [false, true]) test('saved access reports a changed day on home after receipt · ' + committed, async t => {
  const { page, proxy, read, owner, load, editor, saved } = await queuedDevice(t);
  if (committed) {
    const response = await editor.send('/shared/api', { action: 'apply', scope: saved.snapshot.scope, input: saved.pending });
    assert.equal(response.status, 200);
  }
  await page.evaluate(({ key, committed }) => {
    const saved = JSON.parse(localStorage.getItem(key));
    if (committed) saved.sealed = true;
    else saved.pending = null;
    localStorage.setItem(key, JSON.stringify(saved));
  }, { key: daysKey, committed });
  const current = await load();
  const next = updateTrip(current, { startDate: '2039-02-10', endDate: '2039-02-12' });
  await owner.json({ action: 'save', trip: next, expectedRevision: current.revision });
  await page.goto(proxy.origin + '/planner/');
  const result = committed ? 'Visits confirmed. The saved dates changed, so the local copy was removed.'
    : 'The saved dates changed. The local copy was removed.';
  await page.getByText(result, { exact: true }).waitFor();
  assert.equal(await read(), null);
  assert.equal((await load()).visitFacts?.length ?? 0, Number(committed));
});

test('saved access reconnects an owner through the login page without exposing or replacing the saved queue', async t => {
  const proxy = { forwardSelection: true };
  const { owner, ownerUid, trip, advance, load } = await deviceCase(t, proxy);
  proxy.identity = owner;
  await owner.json({ action: 'select', tripId: trip.tripId });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 700 } });
  await keepTwo(page, proxy);
  proxy.disconnected = true;
  await page.goto(proxy.origin + '/shared/saved.html');
  await page.getByRole('button', { name: 'Complete Seaside' }).click();
  await page.getByText('Waiting to sync', { exact: true }).waitFor();
  const read = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)), daysKey);
  const original = await read();
  advance(31 * 60000);
  proxy.disconnected = false;
  await page.goto(proxy.origin + '/');
  await page.getByText(/Sign in again to sync/).waitFor();
  assert.deepEqual((await read()).pending, original.pending);
  assert.doesNotMatch(await page.locator('body').innerText(), /Coast|Seaside|Pier/);
  proxy.disconnected = true;
  await page.reload();
  await page.getByText(/Sign in again to sync/).waitFor();
  await page.getByRole('heading', { name: 'Pier' }).waitFor();
  await page.getByRole('button', { name: 'Complete Pier' }).click();
  await page.getByText('Visit queued on this device').waitFor();
  assert.equal((await read()).pending.operation.completions.length, 2);
  proxy.disconnected = false;
  await owner.login(ownerUid);
  await page.goto(proxy.origin + '/');
  await page.getByText(/Another trip is selected/).waitFor();
  await page.getByRole('link', { name: 'Open saved days' }).click();
  await page.getByRole('button', { name: 'Return to saved trip' }).click();
  await page.getByText('Visits confirmed', { exact: true }).waitFor();
  assert.equal((await read()).pending, null);
  assert.equal((await load()).revision, trip.revision + 1);
  assert.deepEqual((await load()).visitFacts.map(row => row.visitId).sort(),
    trip.days.slice(0, 2).map(day => day.visits[0].visitId).sort());
});

test('device refresh keeps selected days current without extending the age or retaining another day', async t => {
  const proxy = {};
  const { owner, trip } = await deviceCase(t, proxy);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 700 } });
  await keepTwo(page, proxy);
  const original = await page.evaluate(key => JSON.parse(localStorage.getItem(key)), daysKey);
  const updated = addExpense(trip, trip.days[0].dayId, { description: 'Later meal', amountMinor: 350 });
  await owner.json({ action: 'save', trip: updated, expectedRevision: trip.revision });
  await page.getByText('Revision 2', { exact: true }).waitFor();
  await page.waitForFunction(key => JSON.parse(localStorage.getItem(key)).snapshot.trip.revision === 2, daysKey);
  await page.getByRole('button', { name: 'Complete Seaside' }).click();
  await page.getByRole('button', { name: 'Confirm visit' }).click();
  await page.waitForFunction(key => JSON.parse(localStorage.getItem(key)).snapshot.trip.visitFacts.length === 1, daysKey);
  const refreshed = await page.evaluate(key => JSON.parse(localStorage.getItem(key)), daysKey);
  assert.equal(refreshed.savedAt, original.savedAt);
  assert.equal(refreshed.snapshot.trip.days.length, 2);
  assert.doesNotMatch(JSON.stringify(refreshed), /Third day|Later meal/);
  proxy.disconnected = true;
  await page.goto(proxy.origin + '/shared/saved.html');
  await page.getByText(/Completed on/).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Complete Seaside' }).count(), 0);
});

for (const confirm of [true, false]) test('review stale device visits explicitly before keeping the copy · ' + confirm, async t => {
  const { owner, trip, page, load, read } = await queuedDevice(t);
  const updated = addExpense(trip, trip.days[0].dayId, { description: 'Meal', amountMinor: 320 });
  await owner.json({ action: 'save', trip: updated, expectedRevision: trip.revision });
  await page.getByRole('button', { name: 'Sync now' }).click();
  await page.getByText('Needs review', { exact: true }).waitFor();
  assert.equal((await load()).revision, 2);
  if (confirm) {
    await page.getByRole('button', { name: 'Confirm visits on revision 2' }).click();
    await page.getByText('Visits confirmed', { exact: true }).waitFor();
  } else {
    await page.getByRole('button', { name: 'Discard queued visits' }).click();
    await page.getByRole('button', { name: 'Confirm discard' }).click();
    await page.getByText('Saved days checked', { exact: true }).waitFor();
  }
  const saved = await read();
  assert.equal(saved.pending, null);
  assert.equal(saved.snapshot.trip.days.length, 2);
  assert.equal((await load()).expenses.length, 2);
  assert.equal((await load()).visitFacts?.length ?? 0, Number(confirm));
});

test('saved access distinguishes expiration of a sent batch on the installed home screen', async t => {
  const { page, proxy, read, load } = await queuedDevice(t);
  proxy.dropFirstApply = true;
  await page.getByRole('button', { name: 'Sync now' }).click();
  await page.getByText(/could not confirm/).waitFor();
  assert.equal((await read()).sealed, true);
  await page.goto('about:blank');
  await page.addInitScript(key => {
    const raw = localStorage.getItem(key);
    if (!raw) return;
    const saved = JSON.parse(raw);
    saved.savedAt -= 86400000;
    localStorage.setItem(key, JSON.stringify(saved));
  }, daysKey);
  proxy.disconnected = false;
  await page.goto(proxy.origin + '/');
  await page.getByText('Saved days expired. Sent visits may already be saved. Check the live trip.').waitFor();
  assert.equal(await read(), null);
  assert.equal((await load()).visitFacts.length, 1);
});

for (const place of ['reader', 'planner']) test('offline edge warns after a committed visit and revocation on ' + place, async t => {
  const { page, proxy, read, load, revoke } = await queuedDevice(t);
  proxy.dropFirstApply = true;
  await page.getByRole('button', { name: 'Sync now' }).click();
  await page.getByText(/could not confirm/).waitFor();
  assert.equal((await read()).sealed, true);
  await revoke();
  proxy.disconnected = false;
  if (place === 'reader') await page.getByRole('button', { name: 'Sync now' }).click();
  else await page.goto(proxy.origin + '/planner/');
  await page.getByText('Access ended. Sent visits may already be saved on the trip.').waitFor();
  assert.equal(await read(), null);
  assert.equal((await load()).visitFacts.length, 1);
  await page.waitForFunction(async () => !await caches.has('travel-planner-reader-v2'));
  proxy.disconnected = true;
  await page.goto(proxy.origin + '/');
  await page.getByRole('heading', { name: 'You are offline' }).waitFor();
});

for (const reason of ['switch', 'missing']) test('offline edge signs out the actual session after ' + reason, async t => {
  const { page, proxy, editor, owner, read, guest, advance, load } = await queuedDevice(t);
  if (reason === 'switch') {
    const other = await guestTrip(owner, 'Other coast');
    await owner.json({ action: 'invitations', tripId: other.tripId, input: { action: 'invite', role: 'editor', email: address(guest) } });
    advance();
    await editor.json({ action: 'select', tripId: other.tripId });
    await page.getByRole('button', { name: 'Sync now' }).click();
    await page.getByRole('button', { name: 'Return to saved trip' }).waitFor();
  } else await page.getByRole('button', { name: 'Remove saved days' }).click();
  assert.equal((await editor.send('/shared/api', { action: 'load' })).status, 200);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.getByText('Signed out', { exact: true }).waitFor();
  assert.equal(await read(), null);
  assert.equal((await editor.send('/shared/api', { action: 'load' })).status, 401);
  assert.deepEqual((await load()).visitFacts ?? [], []);
});

test('offline edge expires the reader cache at login and reconnects the installed fallback', async t => {
  const { page, proxy, read, advance } = await queuedDevice(t);
  await page.goto('about:blank');
  advance(31 * 60000);
  await page.addInitScript(key => {
    const raw = localStorage.getItem(key);
    if (!raw) return;
    const copy = JSON.parse(raw);
    copy.savedAt -= 86400000;
    localStorage.setItem(key, JSON.stringify(copy));
  }, daysKey);
  await page.goto(proxy.origin + '/');
  await page.getByText('Unsent visits expired. Check the live trip before recording them again.').waitFor();
  assert.equal(await read(), null);
  await page.waitForFunction(async () => !await caches.has('travel-planner-reader-v2'));
  proxy.disconnected = true;
  await page.goto(proxy.origin + '/');
  await page.getByRole('heading', { name: 'You are offline' }).waitFor();
  proxy.disconnected = false;
  await page.evaluate(() => dispatchEvent(new Event('online')));
  await page.getByRole('heading', { name: 'Sign in' }).waitFor();
});

async function editDeviceGrant({ member, guest }, role, spending) {
  const { members } = await member({ action: 'list' });
  const email = address(guest);
  const { version } = members.find(row => row.email === email);
  return member({ action: 'update', email, role, expectedVersion: version, permissions: { spending, reservations: false } });
}

test('device grant keeps an unsent batch through editor permission changes and rechecks on explicit review', async t => {
  const device = await queuedDevice(t);
  const { page, proxy, read, editor, saved, guest, advance, load } = device;
  await editDeviceGrant(device, 'editor', true);
  await page.getByRole('button', { name: 'Sync now' }).click();
  await page.getByText(/Permissions changed. Sign in/).waitFor();
  assert.deepEqual((await read()).pending, saved.pending);
  assert.doesNotMatch(await page.locator('body').innerText(), /Seaside|Pier|Private expense/);
  advance();
  await editor.login(guest);
  await page.goto(proxy.origin + '/shared/');
  await page.getByText(/Permissions changed. Review/).waitFor();
  assert.equal((await load()).visitFacts?.length ?? 0, 0);
  await page.getByRole('link', { name: 'Open saved days' }).click();
  await page.getByRole('button', { name: 'Confirm visits on revision 1' }).waitFor();
  assert.deepEqual((await read()).pending, saved.pending);
  await page.getByRole('button', { name: 'Confirm visits on revision 1' }).click();
  await page.getByText('Visits confirmed', { exact: true }).waitFor();
  assert.equal((await read()).pending, null);
  assert.notEqual((await read()).snapshot.scope, saved.snapshot.scope);
  assert.equal((await load()).visitFacts.length, 1);
});

for (const change of ['role', 'reinvite']) test('device grant refuses old queue after editor access is lost and restored by ' + change, async t => {
  const device = await queuedDevice(t);
  const { page, proxy, editor, guest, member, revoke, advance, load, read } = device;
  await editDeviceGrant(device, 'editor', true);
  if (change === 'role') {
    await editDeviceGrant(device, 'viewer', false);
    await editDeviceGrant(device, 'editor', true);
  } else {
    await revoke();
    await member({ action: 'invite', role: 'editor', email: address(guest) });
  }
  advance();
  await editor.login(guest);
  await page.goto(proxy.origin + '/planner/');
  await page.getByText(/Access ended. Saved days/).waitFor();
  assert.equal(await read(), null);
  assert.equal((await load()).visitFacts?.length ?? 0, 0);
});

test('device grant explains the sign-in limit and disables completion during a live sync', async t => {
  const { page, read, load } = await queuedDevice(t);
  const loaded = Promise.withResolvers(), hold = Promise.withResolvers();
  await page.route('**/shared/api', async route => {
    if (route.request().postDataJSON().action === 'load') {
      loaded.resolve();
      await hold.promise;
    }
    await route.continue();
  });
  await page.getByRole('button', { name: 'Sync now' }).click();
  await loaded.promise;
  try {
    assert.equal(await page.getByRole('button', { name: 'Complete Seaside' }).count(), 0);
    assert.ok(await page.getByRole('button', { name: 'Sync now' }).isDisabled());
    assert.match(await page.locator('body').innerText(), /successful sign-in.*24 hours/);
  } finally { hold.resolve(); }
  await page.getByText('Visits confirmed', { exact: true }).waitFor();
  assert.equal((await read()).pending, null);
  assert.equal((await load()).visitFacts.length, 1);
});

for (const cause of ['selection', 'permissions']) test('offline return keeps the verified original days after ' + cause + ' and stops on revocation', async t => {
  const device = await queuedDevice(t);
  const { page, proxy, editor, owner, guest, read, saved, load, revoke, advance } = device;
  if (cause === 'selection') {
    const other = await guestTrip(owner, 'Other destination');
    await owner.json({ action: 'invitations', tripId: other.tripId, input: { action: 'invite', role: 'editor', email: address(guest) } });
    advance();
    await editor.json({ action: 'select', tripId: other.tripId });
  } else await editDeviceGrant(device, 'editor', true);
  await page.getByRole('button', { name: 'Sync now' }).click();
  await page.getByText(cause === 'selection' ? /Another trip is selected/ : /Permissions changed. Sign in/).waitFor();
  assert.doesNotMatch(await page.locator('body').innerText(), /Seaside|Pier|Other destination/);
  proxy.disconnected = true;
  await page.goto(proxy.origin + '/');
  await page.getByRole('button', { name: 'Complete Seaside' }).click();
  await page.getByText('Visit queued on this device', { exact: true }).waitFor();
  const stored = await read();
  assert.equal(stored.pending.key, saved.pending.key);
  assert.equal(stored.pending.operation.completions.length, 2);
  assert.equal(stored.snapshot.scope, saved.snapshot.scope);
  assert.doesNotMatch(await page.locator('body').innerText(), /Other destination|Third day secret|Private expense/);
  await revoke();
  proxy.disconnected = false;
  await page.getByRole('button', { name: 'Sync now' }).click();
  await page.getByText(/Access ended/).waitFor();
  assert.equal(await read(), null);
  assert.deepEqual((await load()).visitFacts ?? [], []);
});

test('offline return never unlocks a copy when the selected trip changes and its access probe fails', async t => {
  const { page, proxy, owner, read, load } = await queuedDevice(t);
  const other = await guestTrip(owner, 'Foreign destination');
  await owner.json({ action: 'select', tripId: other.tripId });
  proxy.identity = owner;
  await page.route('**/planner/api', route => route.abort());
  await page.getByRole('button', { name: 'Sync now' }).click();
  await page.getByText(/Another trip is selected/).waitFor();
  proxy.disconnected = true;
  await page.goto(proxy.origin + '/');
  await page.getByText(/Another trip is selected/).waitFor();
  assert.doesNotMatch(await page.locator('body').innerText(), /Seaside|Pier|Foreign destination/);
  assert.ok((await read()).pending);
  assert.deepEqual((await load()).visitFacts ?? [], []);
});

for (const screen of ['reader', 'login']) test('offline return reports clock reversal and protects queued data on ' + screen, async t => {
  const { page, proxy, read, advance, load } = await queuedDevice(t);
  await page.goto('about:blank');
  await page.addInitScript(key => {
    const saved = JSON.parse(localStorage.getItem(key));
    if (!saved) return;
    saved.savedAt += 3600000;
    localStorage.setItem(key, JSON.stringify(saved));
  }, daysKey);
  if (screen === 'login') advance(31 * 60000);
  else proxy.disconnected = true;
  await page.goto(proxy.origin + '/');
  await page.getByText(/clock moved back.*unsent visits/i).waitFor();
  assert.equal(await read(), null);
  assert.doesNotMatch(await page.locator('body').innerText(), /Seaside|Pier/);
  if (screen === 'reader') assert.deepEqual((await load()).visitFacts ?? [], []);
});

async function todayCase(t, proxy) {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const { client, ownerUid, guest, outsider, advance } = await setup(t, await buildClient(root, { hosted: true }), proxy);
  const owner = client(), editor = client(), viewer = client();
  await owner.login(ownerUid);
  let trip = createTrip({ title: 'Town break', startDate: '2030-03-01', endDate: '2030-03-02', currency: 'EUR' });
  const { dayId, date } = trip.days[0];
  for (const [index, name] of ['Plaza', 'Quay', 'Tower'].entries()) {
    trip = addVisit(trip, dayId, { name, location: index === 2 ? '' : 'Road ' + index, timeZone: 'Europe/Paris',
      time: '0' + (7 + index) + ':00', durationMinutes: 10, mode: 'walking', note: 'Owner note' });
  }
  const [first, next] = trip.days[0].visits;
  trip = configureRoute(trip, { days: [{ dayId, origin: 'Private origin' }],
    stops: [{ visitId: next.visitId, bufferMinutes: 5 }],
    legs: [{ dayId, fromId: first.visitId, toId: next.visitId, mode: 'walking', minutes: 20, estimateMinor: 8462 }] });
  trip = saveReservation(trip, { visitId: first.visitId, dayId, date, time: '07:15', timeZone: 'Europe/Paris',
    attendeeIds: [trip.participants[0].id], status: 'confirmed', deadline: '2030-02-01T11:30',
    amountMinor: 3900, depositMinor: 0, penaltyMinor: 0, feeMinor: 0, providerReference: 'Private code', paymentIds: [] });
  trip = addExpense(trip, dayId, { description: 'Breakfast', amountMinor: 715 });
  trip = addExpense(trip, trip.days[1].dayId, { description: 'Other day', amountMinor: 909 });
  trip = (await owner.json({ action: 'save', trip, expectedRevision: null })).trip;
  const { tripId } = trip;
  const grant = (uid, role, spending) => owner.json({ action: 'invitations', tripId,
    input: { action: 'invite', role, email: address(uid), permissions: { spending, reservations: false } } });
  await grant(guest, 'editor', false);
  await grant(outsider, 'viewer', true);
  advance();
  for (const [session, uid] of [[editor, guest], [viewer, outsider]]) {
    await session.login(uid);
    await session.json({ action: 'select', tripId });
  }
  if (proxy) proxy.identity = editor;
  return { owner, editor, viewer, tripId, load: async () => (await owner.json({ action: 'load', tripId })).trip };
}

test('Today respects booking and spending grants while the owner, viewer and editor follow three stops', async t => {
  const { owner, editor, viewer, tripId, load } = await todayCase(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const errors = [];
  const open = async (session, path = '/shared/') => {
    const page = await browser.newPage({ viewport: { width: 320, height: 720 }, hasTouch: true, timezoneId: 'Pacific/Honolulu' });
    page.setDefaultTimeout(7000);
    page.on('pageerror', error => errors.push(error.name));
    await page.clock.setFixedTime(new Date('2030-03-01T06:40Z'));
    await routeSession(page, session);
    await page.goto(origin + path);
    const card = page.getByRole('region', { name: 'Today', exact: true });
    await card.getByRole('heading', { name: 'Plaza' }).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    return { page, card };
  };
  const full = await open(owner, '/planner/#trip=' + tripId);
  const guest = await open(editor), readOnly = await open(viewer);
  const limited = await (await editor.send('/shared/api', { action: 'load' })).text();
  assert.doesNotMatch(limited, /Private origin|Owner note|Private code|07:15|:8462\b|Breakfast|amountMinor/);
  assert.match(await full.card.innerText(), /07:15/);
  assert.match(await full.card.innerText(), /7\.15/);
  assert.doesNotMatch(await full.card.innerText(), /9\.09|Private code|Private origin/);
  assert.match(await readOnly.card.innerText(), /7\.15/);
  assert.doesNotMatch(await guest.card.innerText(), /EUR|Day payments|07:15/);
  assert.match(await guest.card.innerText(), /Itinerary time only/);
  assert.doesNotMatch(await guest.card.innerText(), /min late|Leave now|Leave by/);
  assert.doesNotMatch(await readOnly.card.innerText(), /min late|Leave now|Leave by/);
  const firstStop = JSON.parse(limited).trip.days[0].visits[0];
  assert.doesNotMatch(JSON.stringify(firstStop), /booking|reserved|timing|protected|appointment/i);
  assert.equal(await readOnly.card.getByRole('button', { name: 'Mark visited' }).count(), 0);
  const first = Promise.withResolvers(), release = Promise.withResolvers();
  await guest.page.route('**/shared/api', async route => {
    if (route.request().postDataJSON()?.action === 'apply') {
      first.resolve();
      await release.promise;
    }
    await route.fallback();
  });
  const focused = () => guest.card.locator('h2').evaluate(node => node === document.activeElement);
  for (const next of ['Quay', 'Tower']) {
    const done = guest.card.getByRole('button', { name: 'Mark visited' });
    if (next === 'Quay') {
      await done.press('Enter');
      await first.promise;
      try { assert.ok(await focused(), 'Keep focus on Today during confirmation'); }
      finally { release.resolve(); }
    } else await done.tap();
    for (const panel of [guest.card, readOnly.card]) await panel.getByRole('heading', { name: next }).waitFor();
    assert.ok(await focused(), 'Keep focus on Today after completion');
    if (next === 'Quay') {
      assert.match(await guest.card.innerText(), /Itinerary departure estimate · 07:35/);
      assert.doesNotMatch(await guest.card.innerText(), /Leave now|Leave by|late/);
    }
    else assert.equal(await guest.card.getByRole('button', { name: /Maps/ }).count(), 0);
  }
  await guest.page.locator('#language').selectOption('es');
  const spanish = guest.page.getByRole('region', { name: 'Hoy', exact: true });
  await spanish.getByRole('button', { name: 'Marcar como visitada' }).tap();
  await spanish.getByText('Visitas de hoy completadas', { exact: true }).waitFor();
  await readOnly.card.getByText('Today’s visits complete', { exact: true }).waitFor();
  assert.equal((await load()).visitFacts.length, 3);
  assert.equal((await load()).expenses.length, 2);
  assert.deepEqual(errors, []);
});

test('Today advances an opted-in offline copy and reconnects once without exposing private summaries', async t => {
  const proxy = {};
  const { load } = await todayCase(t, proxy);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 720 }, hasTouch: true });
  page.setDefaultTimeout(7000);
  await page.clock.setFixedTime(new Date('2030-03-01T06:40Z'));
  await page.goto(proxy.origin + '/shared/');
  await page.getByText('Keep days on this device', { exact: true }).tap();
  await page.getByRole('checkbox', { name: /^Day 1 ·/ }).check();
  await page.getByRole('button', { name: 'Save selected days' }).tap();
  await page.getByRole('link', { name: 'Open saved days' }).waitFor();
  proxy.disconnected = true;
  await page.goto(proxy.origin + '/');
  const card = page.getByRole('region', { name: 'Today', exact: true });
  await card.getByRole('heading', { name: 'Plaza' }).waitFor();
  assert.doesNotMatch(await card.innerText(), /EUR|Google Maps|Day payments|Private origin|07:15/);
  await card.getByRole('button', { name: 'Mark visited' }).tap();
  await card.getByRole('heading', { name: 'Quay' }).waitFor();
  assert.match(await card.innerText(), /Itinerary departure estimate · 07:35/);
  assert.equal(await card.getByRole('status').innerText(), 'Next stop · visit queued for Plaza');
  assert.doesNotMatch(await card.innerText(), /Leave now|Leave by|min late/);
  assert.equal((await load()).revision, 1);
  proxy.disconnected = false;
  await page.getByRole('button', { name: 'Sync now' }).tap();
  await page.getByText('Visits confirmed', { exact: true }).waitFor();
  assert.equal((await load()).revision, 2);
  await card.getByRole('heading', { name: 'Quay' }).waitFor();
  assert.equal(await page.evaluate(() => navigator.onLine), true);
  assert.match(await card.innerText(), /Directions are available in the live trip/);
  assert.doesNotMatch(await card.innerText(), /Reconnect for directions|Google Maps/);
  assert.equal((await load()).visitFacts.length, 1);
  const saved = await page.evaluate(key => localStorage.getItem(key), daysKey);
  assert.doesNotMatch(saved, /Private origin|Owner note|Private code|07:15|:8462\b|Breakfast|amountMinor|Other day/);
});

for (const entry of ['reader', 'login']) test('reader safeguards preserve an unsent queue when a secondary identity check fails on ' + entry, async t => {
  const { page, proxy, read, saved, load } = await queuedDevice(t);
  proxy.identityUnavailable = true;
  if (entry === 'reader') await page.getByRole('button', { name: 'Sync now' }).click();
  else await page.goto(proxy.origin + '/');
  await page.getByText('Sign in again to sync saved days. Your queued visits are still on this device.').waitFor();
  assert.deepEqual((await read()).pending, saved.pending);
  assert.equal((await read()).sealed, false);
  assert.deepEqual((await load()).visitFacts ?? [], []);
  proxy.identityUnavailable = false;
  await page.goto(proxy.origin + '/shared/saved.html');
  await page.getByText('Visits confirmed', { exact: true }).waitFor();
  assert.equal((await load()).visitFacts.length, 1);
});

test('reader safeguards preserve the open picker, selected dates and a visible failure across live edits', async t => {
  const proxy = {};
  const { owner, load, trip } = await deviceCase(t, proxy);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 700 } });
  page.setDefaultTimeout(8000);
  await page.goto(proxy.origin + '/shared/');
  await page.getByText('Keep days on this device', { exact: true }).click();
  const first = page.getByRole('checkbox', { name: /^Day 1 ·/ });
  const second = page.getByRole('checkbox', { name: /^Day 2 ·/ });
  await first.check();
  await second.check();
  await second.focus();
  const change = async () => {
    const state = await load();
    const next = addExpense(state, trip.days[0].dayId, { description: 'Water', amountMinor: 135 });
    await owner.json({ action: 'save', trip: next, expectedRevision: state.revision });
    await page.getByText('Revision ' + (state.revision + 1), { exact: true }).waitFor({ timeout: 20000 });
  };
  await change();
  assert.equal(await first.count(), 1);
  assert.ok(await first.isChecked() && await second.isChecked());
  assert.ok(await second.evaluate(node => document.activeElement === node));
  await page.evaluate(() => {
    const original = navigator.serviceWorker.register.bind(navigator.serviceWorker);
    navigator.serviceWorker.register = async (...args) => {
      await new Promise(resolve => { window.finishReaderInstall = resolve; });
      return original(...args);
    };
  });
  const save = page.getByRole('button', { name: 'Save selected days' });
  await save.click();
  await page.waitForFunction(() => Boolean(window.finishReaderInstall));
  await change();
  assert.ok(await save.isDisabled());
  await page.evaluate(() => window.finishReaderInstall());
  const error = page.getByText(/Could not save these days/);
  await error.waitFor();
  assert.ok(await error.evaluate(node => document.activeElement === node));
  assert.ok(await first.isChecked() && await second.isChecked());
  assert.equal(await page.evaluate(key => localStorage.getItem(key), daysKey), null);
  await page.evaluate(() => delete navigator.serviceWorker.register);
  await save.click();
  await page.getByRole('link', { name: 'Open saved days' }).waitFor();
  assert.equal(await page.evaluate(key => JSON.parse(localStorage.getItem(key)).snapshot.trip.days.length, daysKey), 2);
});

test('Today upgrade keeps a queued visit through a cached v2 reader, refresh and offline restart', async t => {
  const proxy = {};
  const { load, owner } = await todayCase(t, proxy);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 720 }, hasTouch: true });
  page.setDefaultTimeout(7000);
  await page.clock.setFixedTime(new Date('2030-03-01T06:40Z'));
  await page.goto(proxy.origin + '/shared/');
  await page.getByText('Keep days on this device', { exact: true }).tap();
  await page.getByRole('checkbox', { name: /^Day 1 ·/ }).check();
  await page.getByRole('button', { name: 'Save selected days' }).tap();
  await page.getByRole('link', { name: 'Open saved days' }).waitFor();
  // Reproduce the previous reader's strict stop projection on every offline
  // launch. Extra fields cause its canonical comparison to drop the copy.
  await page.evaluate(async key => {
    const cache = await caches.open('travel-planner-reader-v2');
    const record = JSON.parse(localStorage.getItem(key));
    for (const stop of record.snapshot.trip.days[0].visits) {
      delete stop.lead;
      delete stop.zone;
    }
    localStorage.setItem(key, JSON.stringify(record));
    const legacy = `
      const record = JSON.parse(localStorage.getItem('${key}'));
      const expected = record.snapshot.trip.days[0].visits.map(({ visitId, name, location, time, timeZone, fixed }) =>
        ({ visitId, name, location, time, timeZone, fixed }));
      if (JSON.stringify(expected) !== JSON.stringify(record.snapshot.trip.days[0].visits)) localStorage.removeItem('${key}');
      document.documentElement.dataset.legacy = 'checked';`;
    const script = await cache.match('/shared/offline.mjs');
    await cache.put('/shared/offline.mjs', new Response(legacy + '\n' + await script.text(), {
      headers: { 'Content-Type': 'text/javascript' },
    }));
  }, daysKey);
  const trip = await load();
  const next = addExpense(trip, trip.days[0].dayId, { description: 'Water', amountMinor: 135 });
  await owner.json({ action: 'save', trip: next, expectedRevision: trip.revision });
  await page.waitForFunction(key => JSON.parse(localStorage.getItem(key))?.snapshot.trip.revision === 2, daysKey, { timeout: 20000 });
  proxy.disconnected = true;
  await page.goto(proxy.origin + '/');
  await page.waitForSelector('html[data-legacy=checked]');
  await page.locator('#mobile-today').getByRole('button', { name: 'Mark visited' }).tap();
  const read = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)), daysKey);
  await page.locator('#mobile-today').getByRole('heading', { name: 'Quay' }).waitFor();
  const { pending } = await read();
  assert.ok(pending?.key);
  await page.reload();
  await page.waitForSelector('html[data-legacy=checked]');
  assert.deepEqual((await read()).pending, pending);
  proxy.disconnected = false;
  await page.getByRole('button', { name: 'Sync now' }).tap();
  await page.getByText('Visits confirmed', { exact: true }).waitFor();
  assert.equal((await load()).visitFacts.length, 1);
  proxy.disconnected = true;
  await page.reload();
  await page.waitForSelector('html[data-legacy=checked]');
  assert.equal((await read()).pending, null);
  assert.equal((await read()).snapshot.trip.revision, 3);
});

test('receipt review preserves a read-only selection after permission changes and drops it after reinvitation', async t => {
  const proxy = {};
  const { viewer, outsider, trip, member, advance, owner, load } = await deviceCase(t, proxy);
  proxy.identity = viewer;
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 700 } });
  await keepTwo(page, proxy);
  const read = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)), daysKey);
  const initial = await read();
  const grant = { member, guest: outsider };
  await editDeviceGrant(grant, 'viewer', true);
  await page.goto(proxy.origin + '/');
  await page.getByText(/Permissions changed. Sign in/).waitFor();
  assert.equal((await read()).savedAt, initial.savedAt);
  const updated = addExpense(trip, trip.days[0].dayId, { description: 'Water', amountMinor: 100 });
  await owner.json({ action: 'save', trip: updated, expectedRevision: trip.revision });
  for (const entry of ['/shared/', '/shared/saved.html']) {
    advance();
    await viewer.login(outsider);
    await viewer.json({ action: 'select', tripId: trip.tripId });
    await page.goto(proxy.origin + entry);
    await page.waitForFunction(key => {
      const saved = JSON.parse(localStorage.getItem(key));
      return saved?.snapshot.trip.revision === 2 && !saved.paused;
    }, daysKey);
    const saved = await read();
    assert.equal(saved.selection, initial.selection);
    assert.equal(saved.savedAt, initial.savedAt);
    assert.equal(saved.snapshot.role, 'viewer');
    assert.doesNotMatch(JSON.stringify(saved), /Private expense|Water|Third day|Private reminder/);
    assert.equal(await page.getByRole('button', { name: 'Complete Pier' }).count(), 0);
    if (entry === '/shared/') await editDeviceGrant(grant, 'viewer', false);
  }
  await member({ action: 'revoke', email: address(outsider) });
  await member({ action: 'invite', email: address(outsider), role: 'viewer' });
  advance();
  await viewer.login(outsider);
  await page.goto(proxy.origin + '/');
  await page.getByText(/Access ended. Saved days/).waitFor();
  assert.equal(await read(), null);
  assert.equal((await load()).visitFacts?.length ?? 0, 0);
});

for (const result of ['confirmed-removed', 'confirmed', 'conflict']) test('receipt review announces the shared result · ' + result, async t => {
  const { page, proxy, read, owner, load, editor, saved } = await queuedDevice(t);
  if (result === 'confirmed-removed') {
    const replay = await editor.send('/shared/api', { action: 'apply', scope: saved.snapshot.scope, input: saved.pending });
    assert.equal(replay.status, 200);
    await page.evaluate(key => {
      const record = JSON.parse(localStorage.getItem(key));
      localStorage.setItem(key, JSON.stringify({ ...record, sealed: true }));
    }, daysKey);
    const previous = await load();
    const trip = updateTrip(previous, { startDate: '2039-02-10', endDate: '2039-02-12' });
    await owner.json({ action: 'save', trip, expectedRevision: previous.revision });
  } else if (result === 'conflict') {
    const before = await load();
    const trip = addExpense(before, before.days[0].dayId, { description: 'Water', amountMinor: 100 });
    await owner.json({ action: 'save', trip, expectedRevision: before.revision });
  }
  await page.goto(proxy.origin + '/shared/');
  const message = result === 'confirmed-removed' ? 'Visits confirmed. The saved dates changed, so the local copy was removed.'
    : result === 'conflict' ? 'The trip changed. Review your saved visits before removing this copy.' : 'Visits confirmed';
  await page.locator('.device-days').getByRole('status').filter({ hasText: message }).waitFor();
  const record = await read();
  if (result === 'confirmed-removed') assert.equal(record, null);
  else if (result === 'conflict') assert.deepEqual(record.pending, saved.pending);
  else assert.equal(record.pending, null);
  assert.equal((await load()).visitFacts?.length ?? 0, Number(result !== 'conflict'));
});

test('receipt review allows explicit confirmation after a real interleaved owner edit rejects a sealed batch', async t => {
  const { page, saved, read, owner, load, trip } = await queuedDevice(t);
  const submissions = [];
  await page.route('**/shared/api', async route => {
    const body = route.request().postDataJSON();
    if (body.action === 'apply') {
      submissions.push(body.input);
      if (submissions.length === 1) {
        const changed = addExpense(trip, trip.days[0].dayId, { description: 'Water', amountMinor: 100 });
        await owner.json({ action: 'save', trip: changed, expectedRevision: trip.revision });
      }
    }
    await route.continue();
  });
  await page.getByRole('button', { name: 'Sync now' }).click();
  await page.getByText('Needs review', { exact: true }).waitFor();
  assert.equal((await read()).sealed, false);
  assert.deepEqual((await read()).pending, saved.pending);
  await page.getByRole('button', { name: 'Check latest trip' }).click();
  const approve = page.getByRole('button', { name: 'Confirm visits on revision 2' });
  await approve.waitFor();
  assert.equal((await load()).visitFacts?.length ?? 0, 0);
  assert.equal(submissions.length, 1);
  await approve.click();
  await page.getByText('Visits confirmed', { exact: true }).waitFor();
  assert.equal((await load()).visitFacts.length, 1);
  assert.equal(submissions.length, 2);
  assert.notEqual(submissions[0].key, submissions[1].key);
  assert.deepEqual(submissions[0].operation, submissions[1].operation);
  assert.equal(submissions[1].base.revision, 2);
});

for (const status of [401, 403]) test('absent selection after a failed first save never announces a date change · ' + status, async t => {
  const proxy = {};
  await deviceCase(t, proxy);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 700 } });
  page.setDefaultTimeout(9000);
  await page.goto(proxy.origin + '/shared/');
  await page.getByText('Keep days on this device', { exact: true }).click();
  await page.getByRole('checkbox', { name: /^Day 1 ·/ }).check();
  let checks = 0;
  await page.route('**/shared/api', async route => {
    if (route.request().postDataJSON().action !== 'load') return route.continue();
    checks++;
    await route.fulfill({ status, json: {} });
  });
  await page.getByRole('button', { name: 'Save selected days' }).click();
  const alert = page.locator('.device-days').getByRole('alert').filter({ hasText: 'Could not save these days' });
  await alert.waitFor();
  assert.ok(await alert.evaluate(node => document.activeElement === node));
  assert.equal(checks, 1);
  assert.equal(await page.evaluate(key => localStorage.getItem(key), daysKey), null);
  assert.equal(await page.locator('.device-days').getByRole('status').count(), 0);
  assert.doesNotMatch(await page.locator('.device-days').innerText(), /dates changed|local copy was removed/);
});

test('Today recovers a local storage failure without warning of an uncertain server commit', async t => {
  const proxy = {};
  const { load } = await todayCase(t, proxy);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 720 }, hasTouch: true });
  page.setDefaultTimeout(6000);
  await page.clock.setFixedTime(new Date('2030-03-01T06:40Z'));
  await page.goto(proxy.origin + '/shared/');
  await page.getByText('Keep days on this device', { exact: true }).tap();
  await page.getByRole('checkbox', { name: /^Day 1 ·/ }).check();
  await page.getByRole('button', { name: 'Save selected days' }).tap();
  await page.getByRole('link', { name: 'Open saved days' }).waitFor();
  proxy.disconnected = true;
  await page.goto(proxy.origin + '/');
  const card = page.locator('#mobile-today');
  await card.getByRole('heading', { name: 'Plaza' }).waitFor();
  await page.evaluate(key => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (name, value) {
      if (name === key) {
        Storage.prototype.setItem = set;
        throw new DOMException('Full', 'QuotaExceededError');
      }
      return set.call(this, name, value);
    };
  }, daysKey);
  const mark = card.getByRole('button', { name: 'Mark visited' });
  await mark.tap();
  await page.getByText('Visit was not queued. Check storage, the saved days and the 30-visit limit.').waitFor();
  assert.doesNotMatch(await page.locator('body').innerText(), /Visit not confirmed/);
  assert.equal(await page.evaluate(key => JSON.parse(localStorage.getItem(key)).pending, daysKey), null);
  assert.ok(await mark.isEnabled());
  await mark.tap();
  await card.getByRole('heading', { name: 'Quay' }).waitFor();
  assert.equal((await load()).revision, 1);
  proxy.disconnected = false;
  await page.getByRole('button', { name: 'Sync now' }).tap();
  await page.getByText('Visits confirmed', { exact: true }).waitFor();
  assert.equal((await load()).visitFacts.length, 1);
});

for (const entry of ['/', '/planner/', '/shared/']) test('Today drops orphan timing entries on ' + entry, async t => {
  const proxy = {};
  await deviceCase(t, proxy);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(6500);
  const keys = [daysKey + ':approach', 'travel-planner:single-day:v1:approach'];
  await page.addInitScript(keys => {
    for (const key of keys) localStorage.setItem(key, 'old estimate');
  }, keys);
  await page.goto(proxy.origin + entry);
  await page.waitForFunction(keys => keys.every(key => localStorage.getItem(key) === null), keys);
});

for (const count of [1, 2]) test('saved count agrees in English and Spanish on both offline surfaces · ' + count, async t => {
  const proxy = {};
  await deviceCase(t, proxy);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 700 } });
  page.setDefaultTimeout(6000);
  await page.goto(proxy.origin + '/shared/');
  await page.getByText('Keep days on this device', { exact: true }).click();
  await page.getByRole('checkbox', { name: /^Day 1 ·/ }).check();
  if (count === 2) await page.getByRole('checkbox', { name: /^Day 2 ·/ }).check();
  await page.getByRole('button', { name: 'Save selected days' }).click();
  const english = count === 1 ? /^1 saved day · \d+ min ago · Expires .+/ : /^2 saved days · \d+ min ago · Expires .+/;
  const spanish = count === 1 ? /^1 día guardado · Hace \d+ min · Vence el .+/ : /^2 días guardados · Hace \d+ min · Vence el .+/;
  const age = page.locator('.device-days small').first();
  await page.getByRole('link', { name: 'Open saved days' }).waitFor();
  assert.match(await age.innerText(), english);
  await page.locator('#language').selectOption('es');
  assert.match(await age.innerText(), spanish);
  proxy.disconnected = true;
  await page.goto(proxy.origin + '/shared/saved.html');
  const saved = page.locator('#saved-age');
  await saved.waitFor();
  assert.match(await saved.innerText(), spanish);
  await page.locator('#language').selectOption('en');
  assert.match(await saved.innerText(), english);
});

test('Today omits a cleared origin from the shared and saved departure estimates', async t => {
  const proxy = {};
  const { owner, trip, editor } = await deviceCase(t, proxy);
  const { tripId, days: [{ dayId, visits: [first] }] } = trip;
  const save = async updated => (await owner.json({ action: 'save', expectedRevision: updated.revision, trip: updated })).trip;
  const view = async () => (await (await editor.send('/shared/api', { action: 'load' })).json()).trip;
  const routed = await save(configureRoute(trip, { days: [{ dayId, origin: 'Private point' }],
    legs: [{ dayId, fromId: null, toId: first.visitId, minutes: 20, mode: 'walking' }] }));
  assert.equal((await view()).days[0].visits[0].lead, 20);
  await save(configureRoute(routed, { days: [{ dayId, origin: '' }], legs: routed.routeData.legs }));
  const shared = await view();
  assert.equal(shared.days[0].visits[0].lead, undefined);
  assert.doesNotMatch(JSON.stringify(shared), /Private point|routeData/);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 720 } });
  await page.clock.setFixedTime(new Date('2039-01-10T08:00Z'));
  await keepTwo(page, proxy);
  proxy.disconnected = true;
  await page.goto(proxy.origin + '/');
  const card = page.locator('#mobile-today');
  await card.getByRole('heading', { name: 'Seaside' }).waitFor();
  assert.doesNotMatch(await card.innerText(), /09:40|Private point|departure estimate/);
  assert.equal((await owner.json({ action: 'load', tripId })).trip.routeData.legs.length, 1);
});

test('Today checks pending visits against the displayed saved day when dates differ or the clock advances', async t => {
  const proxy = {};
  await deviceCase(t, proxy);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 720 } });
  await page.clock.setFixedTime(new Date('2039-01-10T23:59Z'));
  await keepTwo(page, proxy);
  proxy.disconnected = true;
  await page.goto(proxy.origin + '/');
  const card = page.locator('#mobile-today');
  await card.getByRole('heading', { name: 'Seaside' }).waitFor();
  await page.getByLabel('Actual date for Pier').fill('2039-01-10');
  await page.getByRole('button', { name: 'Complete Pier', exact: true }).click();
  await page.getByText('Visit queued on this device', { exact: true }).waitFor();
  assert.equal(await card.getByRole('status').innerText(), 'Next stop');
  assert.doesNotMatch(await card.innerText(), /queued/i);
  await page.clock.setFixedTime(new Date('2039-01-11T00:01Z'));
  await card.evaluate(node => node.dispatchEvent(new Event('minute')));
  assert.match(await card.getByRole('status').innerText(), /Visits queued/);
});

for (const finished of [false, true]) test('Today ignores day one’s queue on day two when ' +
  (finished ? 'visits are confirmed' : 'the next stop is pending'), async t => {
  const proxy = {};
  const { owner, trip } = await deviceCase(t, proxy);
  if (finished) {
    const day = trip.days[1];
    const updated = confirmVisit(trip, day.visits[0].visitId, { actualDate: day.date });
    await owner.json({ action: 'save', trip: updated, expectedRevision: trip.revision });
  }
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 720 } });
  await page.clock.setFixedTime(new Date('2039-01-10T18:00Z'));
  await keepTwo(page, proxy);
  proxy.disconnected = true;
  await page.goto(proxy.origin + '/');
  const card = page.locator('#mobile-today');
  await page.getByRole('button', { name: 'Complete Seaside', exact: true }).click();
  await page.getByText('Visit queued on this device', { exact: true }).waitFor();
  assert.match(await card.innerText(), /Visits queued/);
  await page.clock.setFixedTime(new Date('2039-01-11T08:00Z'));
  await page.reload();
  await page.getByText('Waiting to sync', { exact: true }).waitFor();
  assert.equal(await card.getByRole('status').innerText(), finished ? 'Today’s visits complete' : 'Next stop');
  if (!finished) await card.getByRole('heading', { name: 'Pier' }).waitFor();
  assert.doesNotMatch(await card.innerText(), /queued|sync|Seaside/i);
});

test('Today distinguishes sign-in, a sealed batch and a confirmed day in the saved reader', async t => {
  const proxy = {};
  const { load } = await deviceCase(t, proxy);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 720 } });
  await page.clock.setFixedTime(new Date('2039-01-11T08:00Z'));
  await keepTwo(page, proxy);
  proxy.disconnected = true;
  await page.goto(proxy.origin + '/');
  const card = page.locator('#mobile-today');
  await card.getByRole('heading', { name: 'Pier' }).waitFor();
  await card.getByRole('button', { name: 'Mark visited' }).click();
  await page.getByText('Visit queued on this device', { exact: true }).waitFor();
  assert.match(await card.innerText(), /Visits queued/);
  proxy.disconnected = false;
  proxy.identityUnavailable = true;
  const sync = () => page.getByRole('button', { name: 'Sync now' }).click();
  await sync();
  await page.getByRole('link', { name: 'Sign in to sync' }).waitFor();
  assert.match(await card.innerText(), /Sign in to sync/);
  assert.doesNotMatch(await card.innerText(), /Reconnect|complete/i);
  await page.locator('#language').selectOption('es');
  assert.equal(await card.getByRole('status').innerText(), messages['Visits queued. Sign in to sync.']);
  await page.locator('#language').selectOption('en');
  proxy.identityUnavailable = false;
  await page.evaluate(() => {
    const request = window.fetch;
    window.fetch = async (...args) => {
      if (args[1]?.body && JSON.parse(args[1].body).action === 'apply') {
        await new Promise(resolve => { window.releaseApply = resolve; });
      }
      return request(...args);
    };
  });
  await sync();
  await page.waitForFunction(() => window.releaseApply);
  try {
    assert.equal(await page.evaluate(key => JSON.parse(localStorage.getItem(key)).sealed, daysKey), true);
    assert.match(await card.innerText(), /Waiting for confirmation/);
    assert.doesNotMatch(await card.innerText(), /Reconnect|Sign in|complete/i);
  } finally { await page.evaluate(() => window.releaseApply()); }
  await page.getByText('Visits confirmed', { exact: true }).waitFor();
  await card.getByText('Today’s visits complete').waitFor();
  assert.equal((await load()).visitFacts.length, 1);
});
