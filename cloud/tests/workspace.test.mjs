import { owner as ownerMessages } from '../../src/i18n/owner.mjs';
import { exportHeader } from '../../tests/import-calendar-fixture.mjs';
import { planner as plannerMessages } from '../../src/i18n/planner.mjs';
import assert from 'node:assert/strict';
import { redactedRecap } from '../../src/domain/travel-stats.mjs';
import { oceanRoute } from '../../tests/map-fixture.mjs';
import { shared as sharedMessages } from '../../src/i18n/shared.mjs';
import { threePayments } from '../../tests/settlement-fixture.mjs';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
import { setPlanning } from '../../src/domain/ideas.mjs';
import { gallery, now as evening } from '../../tests/delay-fixture.mjs';
import { forecastTarget, weatherStops } from '../../src/domain/weather.mjs';
import { confirmVisit, editVisit, moveVisit } from '../../src/domain/visits.mjs';
import { makeProposal } from '../../src/domain/proposals.mjs';
import { configureRoute } from '../../src/domain/routes.mjs';
import { recordRefund, saveReservation } from '../../src/domain/reservations.mjs';
import { setForecastSettings } from '../../src/domain/forecast.mjs';
import { ledgerSummary, recordSettlement } from '../../src/domain/ledger.mjs';
import { previewCharge, approveCharge } from '../../src/domain/reconciliation.mjs';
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

async function setup(t, assets = new Map([['index.html', 'Owner planner'], ['app.js', 'planner']]), browser = null, { disabled = false } = {}) {
  const app = initializeApp({ projectId }, randomUUID());
  const db = getFirestore(app);
  const ownerUid = randomUUID(), guest = randomUUID(), outsider = randomUUID();
  const pilot = createTrip({ title: 'Original trip', relativeDays: 2 });
  const tripId = pilot.tripId;
  let clock = Date.now();
  const now = () => clock;
  const verify = async uid => {
    if (browser?.accountError && uid === guest) throw Object.assign(new Error(), { code: browser.accountError });
    return {
      uid, email: address(uid), email_verified: true, auth_time: Math.floor(clock / 1000),
      exp: Math.floor(clock / 1000) + 3600,
      firebase: { sign_in_provider: 'google.com', identities: { 'google.com': [uid] } },
    };
  };
  const auth = { verifyIdToken: verify, getUserByEmail: async email => ({ uid: email === address(outsider) ? outsider : guest, email }) };
  const access = createEmulatorAccess({ app, now, verifyIdToken: async (uid, checkRevoked) => {
    if (browser?.identityUnavailable && uid === guest && checkRevoked) throw new Error('Identity service unavailable');
    return verify(uid);
  } });
  const sessions = createPilotSessions({ db, key: randomBytes(32), now });
  assets.set('guest.html', readFileSync(new URL('../guest.html', import.meta.url)));
  assets.set('guest.js', readFileSync(new URL('../guest.mjs', import.meta.url)));
  const google = createWorkspace({ db, auth, access, ownerUid, tripId, now, assets, draftSecret: randomBytes(32) });
  const { publicKey, privateKey } = await generateKeyPair('ES256');
  const remote = { db, issuer: 'https://issuer.invalid', jwks: { keys: [await exportJWK(publicKey)] },
    bindingKey: randomBytes(32), exchangeKey: randomBytes(32).toString('base64url'), createConsent: createPilotConsent };
  const cleanupSecret = randomBytes(32).toString('base64url');
  const site = createPilotHost({ origin, remote: disabled ? undefined : remote, access, sessions, cleanupSecret, tripId, allowedUids: [ownerUid], verify,
    google: { ...google, script: browser?.script ?? 'void 0' }, now, loginPage: browser?.loginPage ?? { html: 'Sign in', csp: "default-src 'none'" } });
  await site.plans.migrate(ownerUid, pilot);
  const server = createServer((req, res) => {
    req.headers.host = 'trips.invalid';
    // A loopback browser cannot set the HTTPS-only synthetic session cookie.
    // Forward only that fixture's credentials from the dedicated local origin.
    if (browser && /(?:Chrome|AppleWebKit)\//.test(req.headers['user-agent'])) {
      if (browser.disconnected) return req.socket.destroy();
      if (browser.unavailable && req.url === '/shared/api') return res.writeHead(503).end();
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
  const assistant = loopbackAssistant(server, privateKey, remote);
  return { client, ownerUid, guest, outsider, tripId, registry, sweep, cleanupSecret, assistant, ownerDoc: db.doc('plannerPrivate/' + ownerUid),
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
      for (const key of ['content-type', 'content-security-policy', 'referrer-policy']) {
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
      permissions: { spending: true, reservations: false, spendingVersion: 2 } } });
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
      permissions: { spending: true, reservations: false, spendingVersion: 2 } } });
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
        for (const key of ['content-type', 'content-security-policy', 'referrer-policy']) {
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
  await guestPage.locator('#draft [name=amount]').fill('14,25');
  await choice.selectOption('en');
  assert.equal(await guestPage.locator('#draft [name=amount]').inputValue(), '14.25');
  assert.equal(await guestPage.locator('#draft input').first().inputValue(), description);
  await choice.selectOption('es');
  assert.equal(await guestPage.locator('#draft [name=amount]').inputValue(), '14,25');
  const payer = guestPage.getByRole('combobox', { name: shared['Paid by'], exact: true });
  assert.equal(await payer.inputValue(), '');
  await payer.selectOption({ index: 1 });
  await guestPage.getByRole('button', { name: shared['Review expense'], exact: true }).tap();
  await guestPage.locator('#draft').getByText(description, { exact: true }).waitFor();
  assert.equal((await owner.json({ action: 'load', tripId })).trip.expenses.length, 0);
  await fits(guestPage);
  await guestPage.getByRole('button', { name: shared['Save expense'], exact: true }).tap();
  await guestPage.locator('#plan').getByText(description, { exact: true }).waitFor();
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
    const deletionDialog = page.getByRole('dialog', { name: 'Delete trip?', exact: true });
    await deletionDialog.getByText(/^Move this trip,.*Guests lose access immediately.*within 30 days/).waitFor();
    await deletionDialog.getByText('The journal moves to Trash with this trip. Restore both within 30 days. Trip backups exclude journal entries.',
      { exact: true }).waitFor();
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
  const rights = { spending: true, reservations: false, spendingVersion: 2 };
  const change = (trip, expectedVersion, permissions, role = 'editor') => manage(trip,
    { action: 'update', role, email, expectedVersion, permissions });
  const { members: [allowed] } = await change(a, limited.version, rights);
  await select(a);
  const paid = await data();
  assert.equal(paid.trip.expenses[0].description, 'Ferry ticket');
  assert.equal(paid.trip.reservations, undefined);
  assert.deepEqual((await manage(a, { action: 'preview', role: 'editor', permissions: rights })).trip, paid.trip);
  const payment = expense(paid.trip);
  const { operation } = await data('reviewExpense', paid.scope, {
    base: payment.base, dayId: payment.operation.dayId, travelerVersion: paid.travelerVersion,
    expense: { expenseId: payment.operation.expense.expenseId, description: 'Lunch', amount: '15.13',
      payerId: paid.trip.travelers[0].id, split: 'payer', shares: [], beneficiaryIds: [], reimburse: false },
  });
  payment.operation = operation;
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
  assert.deepEqual(await preview.getByRole('heading', { level: 2 }).allTextContents(),
    ['Harbor visit', 'Shared spending']);
  const previewText = await preview.innerText();
  assert.match(previewText, /Harbor visit[\s\S]*Your traveler[\s\S]*Shared spending/);
  assert.doesNotMatch(previewText, privateValues);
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
  const privateChanges = async () => (await owner.json({ action: 'history', tripId,
    input: { topic: 'private', before: null } })).entries.filter(row => row.revision !== null);
  const changed = await save(trip, updateTrip(trip, { participants: ['Second'] }));
  assert.equal(changed.participants[0].id, trip.participants[0].id);
  const firstRemoval = (await privateChanges())[0];
  assert.equal(firstRemoval.revision, changed.revision);
  assert.deepEqual(firstRemoval.changes, [
    { item: 'details', operation: 'edited' }, { item: 'access', operation: 'unlinked' },
  ]);
  assert.equal(await load(), null);
  const again = await save(changed, { ...trip, revision: changed.revision });
  assert.equal(await load(), null);
  const roster = await manage({ action: 'list' });
  assert.equal(roster.members[0].participantId, null);
  await link(roster, again.participants[1].id);
  assert.equal((await load()).name, 'Second');
  const gone = await save(again, updateTrip(again, { participants: ['First'] }));
  assert.equal(await load(), null);
  const rows = await privateChanges();
  assert.deepEqual(rows.map(row => row.revision), [gone.revision, again.revision, changed.revision]);
  assert.deepEqual(rows[0].changes, firstRemoval.changes);
  assert.deepEqual(rows[1].changes, [{ item: 'details', operation: 'edited' }]);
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

test('a linked payer can review a three-way split and recover one lost reply in two browser sessions', async t => {
  const { client, ownerUid, guest, advance } = await setup(t);
  const owner = client(), visitor = client();
  await owner.login(ownerUid);
  const { trip } = await owner.json({ action: 'save', expectedRevision: null, trip: createTrip({
    title: 'Market', currency: 'JPY', participants: ['Alex', 'Alex', 'Lee'],
    startDate: '2034-05-06', endDate: '2034-05-07',
  }) });
  const email = address(guest), tripId = trip.tripId;
  const manage = input => owner.json({ action: 'invitations', tripId, input });
  const grant = await manage({ action: 'invite', role: 'editor', email,
    permissions: { spending: true, reservations: false, spendingVersion: 2 } });
  await manage({ action: 'link', email, expectedVersion: grant.members[0].version,
    expectedRosterVersion: grant.rosterVersion, participantId: trip.participants[1].id });
  advance();
  await visitor.login(guest);
  for (const session of [owner, visitor]) await session.json({ action: 'select', tripId });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const host = await browser.newPage({ viewport: { width: 320, height: 740 } });
  const page = await browser.newPage({ viewport: { width: 360, height: 740 } });
  const attempts = [], errors = [];
  await routeSession(host, owner);
  await routeSession(page, visitor, (data, response) => {
    if (data?.action !== 'apply') return false;
    attempts.push(data.input);
    return attempts.length === 1 && response.status === 200;
  });
  for (const device of [page, host]) {
    device.setDefaultTimeout(7000);
    device.on('pageerror', error => errors.push(error.name));
    await device.goto(origin + '/shared/');
    await device.getByRole('heading', { name: 'Market', level: 1 }).waitFor();
  }
  const button = name => page.getByRole('button', { name, exact: true });
  await button('Add expense for day 1').click();
  const payer = page.getByRole('combobox', { name: 'Paid by' });
  assert.equal(await payer.count(), 1);
  assert.equal(await payer.inputValue(), trip.participants[1].id);
  await page.getByLabel('Description', { exact: true }).fill('Lunch');
  await page.getByLabel('Amount', { exact: true }).fill('101');
  await page.getByRole('combobox', { name: 'Split' }).selectOption('equal');
  for (const person of ['1 · Alex', '2 · Alex', '3 · Lee']) await page.getByLabel('Share with Traveler ' + person).check();
  await page.getByLabel('Track reimbursements').check();
  await button('Review expense').click();
  await button('Save expense').waitFor();
  assert.equal(attempts.length, 0);
  assert.match(await page.locator('#draft').innerText(), /Paid by · Traveler 2 · Alex/);
  await button('Save expense').click();
  await page.getByText(/Pending · waiting/).waitFor();
  await host.getByText('Lunch', { exact: true }).waitFor();
  await page.getByText('Revision 2', { exact: true }).waitFor();
  assert.equal(attempts.length, 2);
  assert.deepEqual(attempts[0], attempts[1]);
  for (const device of [page, host]) {
    await device.reload();
    await device.getByText('Lunch', { exact: true }).waitFor();
    const summary = await device.locator('#summary').innerText();
    assert.match(summary, /Forecast.*101/);
    assert.match(summary, /Traveler 1 · Alex owes Traveler 2 · Alex.*34/);
    assert.match(summary, /Traveler 3 · Lee owes Traveler 2 · Alex.*33/);
    assert.equal(await device.getByText('Lunch', { exact: true }).count(), 1);
    assert.ok(await device.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  const saved = (await owner.json({ action: 'load', tripId })).trip;
  assert.equal(saved.expenses.length, 1);
  assert.equal(saved.expenses[0].payerId, trip.participants[1].id);
  assert.deepEqual(saved.expenses[0].allocations.map(a => a.amountMinor), [34, 34, 33]);
  assert.deepEqual(errors, []);
});

test('stale payment reviews cannot charge a removed traveler or survive link and permission changes', async t => {
  const { client, ownerUid, guest, advance } = await setup(t);
  const owner = client(), visitor = client();
  await owner.login(ownerUid);
  const { trip } = await owner.json({ action: 'save', expectedRevision: null, trip: createTrip({
    title: 'Museum', currency: 'EUR', participants: ['One', 'Two', 'Three'],
    startDate: '2034-05-06', endDate: '2034-05-07',
  }) });
  const email = address(guest), tripId = trip.tripId;
  const manage = input => owner.json({ action: 'invitations', tripId, input });
  const link = async participantId => {
    const { members: [member], rosterVersion } = await manage({ action: 'list' });
    await manage({ action: 'link', email, participantId,
      expectedVersion: member.version, expectedRosterVersion: rosterVersion });
  };
  await manage({ action: 'invite', role: 'editor', email, permissions: { spending: true, reservations: false, spendingVersion: 2 } });
  const [first, second] = trip.participants;
  await link(second.id);
  advance();
  await visitor.login(guest);
  await visitor.json({ action: 'select', tripId });
  const api = (action, scope, input) => visitor.send('/shared/api', { action, scope, input });
  const load = async () => (await api('load')).json();
  const initial = await load();
  const draft = { base: baseOf(trip), dayId: trip.days[0].dayId, travelerVersion: initial.travelerVersion,
    expense: { expenseId: 'early', description: 'Admission', amount: '8', payerId: second.id,
      split: 'payer', shares: [], beneficiaryIds: [], reimburse: false } };
  const review = async input => {
    const result = await api('reviewExpense', initial.scope, input);
    assert.equal(result.status, 200);
    return { key: randomUUID(), base: input.base, operation: (await result.json()).operation };
  };
  const firstReview = await review(draft);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 760 } });
  page.setDefaultTimeout(7000);
  await routeSession(page, visitor);
  await page.goto(origin + '/shared/');
  const press = name => page.getByRole('button', { name, exact: true }).click();
  await press('Add expense for day 1');
  await page.getByLabel('Amount', { exact: true }).fill('8');
  await page.getByLabel('Description').fill('Admission');
  await press('Review expense');
  await page.getByRole('button', { name: 'Save expense' }).waitFor();
  await link(null);
  await page.getByText(/The trip or traveler link changed/).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Save expense' }).count(), 0);
  await press('Review latest travelers');
  const payer = page.getByRole('combobox', { name: 'Paid by' });
  assert.equal(await payer.inputValue(), '');
  assert.equal(await page.getByLabel('Description').inputValue(), 'Admission');
  assert.equal((await api('reviewExpense', initial.scope, draft)).status, 409);
  assert.equal((await api('apply', initial.scope, firstReview)).status, 409);
  const version = (await load()).travelerVersion;
  const next = await review({ ...draft, travelerVersion: version });
  await payer.selectOption(second.id);
  await press('Review expense');
  await page.getByRole('button', { name: 'Save expense' }).waitFor();
  const { trip: smaller } = await owner.json({ action: 'save', expectedRevision: trip.revision,
    trip: updateTrip(trip, { participants: ['One', 'Three'] }) });
  assert.equal((await api('apply', initial.scope, next)).status, 409);
  await press('Review latest travelers');
  assert.equal(await payer.inputValue(), '');
  assert.equal(await payer.locator('option', { hasText: 'Two' }).count(), 0);
  const last = await review({ ...draft, travelerVersion: version, base: baseOf(smaller),
    expense: { ...draft.expense, payerId: first.id } });
  await manage({ action: 'revoke', email });
  await page.getByText('Access ended', { exact: true }).waitFor();
  assert.doesNotMatch(await page.locator('body').innerText(), /Admission|One|Museum/);
  assert.ok([401, 403].includes((await api('apply', initial.scope, last)).status));
  assert.deepEqual((await owner.json({ action: 'load', tripId })).trip.expenses, []);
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
    [active, { ...membership, permissions: { spending: true, reservations: false, spendingVersion: 2 } }],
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
  const permissions = { spending: true, reservations: false, spendingVersion: 2 };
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

test('a repaired guest keeps the selected payer and needs a fresh payment review', async t => {
  const { client, ownerUid, guest, tripId, registry, advance } = await setup(t);
  const owner = client(), visitor = client();
  await owner.login(ownerUid);
  const source = (await owner.json({ action: 'load', tripId })).trip;
  const { trip } = await owner.json({ action: 'save', expectedRevision: source.revision, trip: updateTrip(source, {
    participants: ['Alex', 'Alex'], currency: 'EUR', startDate: '2035-06-12', endDate: '2035-06-13',
  }) });
  const manage = input => owner.json({ action: 'invitations', tripId, input });
  const email = address(guest);
  const rights = { email, role: 'editor', permissions: { spending: true, reservations: false, spendingVersion: 2 } };
  const initial = await manage({ action: 'invite', ...rights });
  const payer = initial.travelers[1];
  await manage({ action: 'link', email, participantId: payer.id,
    expectedVersion: initial.members[0].version, expectedRosterVersion: initial.rosterVersion });
  advance();
  assert.equal((await visitor.login(guest)).status, 204);
  const request = (action, scope, input) => visitor.send('/shared/api', { action, scope, input });
  const load = async () => (await request('load')).json();
  const review = async current => {
    const base = baseOf(trip);
    const result = await request('reviewExpense', current.scope, {
      dayId: trip.days[0].dayId, base, travelerVersion: current.travelerVersion,
      expense: { expenseId: 'admission', amount: '12.35', description: 'Admission', payerId: current.traveler.id,
        split: 'payer', shares: [], beneficiaryIds: [], reimburse: false },
    });
    assert.equal(result.status, 200);
    return { key: 'admission-review', base, operation: (await result.json()).operation };
  };
  const before = await load();
  assert.deepEqual(before.traveler, payer);
  const prior = await review(before);
  await registry.collection('members').doc(guest).update({ permissions: { spending: false, reservations: false } });
  const [blocked] = (await manage({ action: 'list' })).members;
  assert.ok(blocked.blocked);
  assert.ok([401, 403].includes((await request('apply', before.scope, prior)).status));
  const [fixed] = (await manage({ action: 'update', ...rights, expectedVersion: blocked.version })).members;
  assert.ok(!fixed.blocked);
  assert.equal(fixed.participantId, payer.id);
  assert.equal((await visitor.login(guest)).status, 204);
  const after = await load();
  assert.deepEqual(after.traveler, payer);
  assert.notEqual(after.scope, before.scope);
  assert.equal((await request('apply', after.scope, prior)).status, 409);
  assert.deepEqual((await load()).trip.expenses, []);
  const fresh = await review(after);
  assert.notEqual(fresh.operation.review, prior.operation.review);
  for (const replayed of [false, true]) {
    const result = await request('apply', after.scope, fresh);
    assert.equal(result.status, 200);
    assert.equal((await result.json()).replayed, replayed);
  }
  const saved = (await owner.json({ action: 'load', tripId })).trip.expenses;
  assert.deepEqual(saved.map(item => [item.payerId, item.amountMinor]), [[payer.id, 1235]]);
});

test('the owner preview and spending guest agree before and after private booking and forecast changes', async t => {
  const { client, ownerUid, guest, advance } = await setup(t);
  const owner = client(), visitor = client();
  await owner.login(ownerUid);
  const original = await guestTrip(owner, 'Port');
  const { tripId, days: [{ dayId, date, visits: [{ visitId }] }] } = original;
  const save = async trip => (await owner.json({ action: 'save', trip, expectedRevision: trip.revision })).trip;
  const paid = await save(addExpense(original, dayId, { description: 'Harbor', amountMinor: 10000,
    plannedItemId: visitId, isDeposit: true }));
  const manage = input => owner.json({ action: 'invitations', tripId, input });
  const rights = { role: 'viewer', permissions: { spending: true, reservations: false, spendingVersion: 2 } };
  await manage({ action: 'invite', email: address(guest), ...rights });
  advance();
  assert.equal((await visitor.login(guest)).status, 204);
  await visitor.json({ action: 'select', tripId });
  const projection = async () => {
    const guestView = await (await visitor.send('/shared/api', { action: 'load' })).json();
    const preview = await manage({ action: 'preview', ...rights });
    assert.deepEqual(guestView.trip, preview.trip);
    assert.doesNotMatch(JSON.stringify(preview), /refund|reservation|Sensitive code|cashAvailable|closedDay|:4000/);
    return preview.trip;
  };
  const before = await projection();
  assert.equal(before.spending.paidMinor, 18237);
  const adjusted = recordRefund(paid, paid.reservations[0].reservationId, {
    expenseId: paid.expenses[1].expenseId, date, amountMinor: 4000 });
  const saved = await save(setForecastSettings(adjusted, { cashAvailableMinor: 52000, closedDayIds: [dayId] }));
  assert.equal(ledgerSummary(saved).spentMinor, 14237);
  const after = await projection();
  assert.deepEqual(after.spending, before.spending);
  assert.deepEqual(after.expenses, before.expenses);
});

test('shared schedule with Google invitations updates the full owner planner without replacing private records', async t => {
  const { client, ownerUid, guest, advance } = await setup(t);
  const owner = client(), editor = client();
  await owner.login(ownerUid);
  const original = createTrip({ title: 'Lighthouse', startDate: '2034-04-08', endDate: '2034-04-09',
    currency: 'EUR', planning: { stage: 'Planning', notes: 'Private notebook', timeWindow: '', archived: false } });
  const initial = addVisit(original, original.days[0].dayId,
    { name: 'Beacon', note: 'Private route', estimateMinor: 9321, location: 'Cliff', time: '10:00', timeZone: 'UTC' });
  const { trip } = await owner.json({ action: 'save', trip: initial, expectedRevision: null });
  const { tripId } = trip;
  await owner.json({ action: 'invitations', tripId, input: { action: 'invite', email: address(guest), role: 'editor' } });
  advance();
  await editor.login(guest);
  await editor.json({ action: 'select', tripId });
  const send = async (action, scope, input) => {
    const response = await editor.send('/shared/api', { action, scope, input });
    assert.equal(response.status, 200);
    const value = await response.json();
    // A random UUID or review digest can contain the same four digits.
    // Keep checking the private amount as a number or a textual value.
    assert.doesNotMatch(JSON.stringify(value), /Private notebook|Private route|(?<![\da-f-])9321(?![\da-f-])|estimateMinor|planning|participant|@/);
    return value;
  };
  const { scope } = await send('load');
  const [source, destination] = trip.days;
  const [visit] = source.visits;
  const changes = { time: '13:40', durationMinutes: 45, mode: 'bus', location: 'Hill', city: 'Bay' };
  const base = baseOf(trip);
  const { operation } = await send('reviewSchedule', scope, { base, visitId: visit.visitId, dayId: destination.dayId, changes });
  const request = { key: 'reschedule', operation: { ...operation, confirmed: true }, base };
  assert.equal((await send('apply', scope, request)).trip.revision, trip.revision + 1);
  assert.equal((await send('apply', scope, request)).replayed, true);
  assert.equal((await editor.api({ action: 'save', trip, expectedRevision: trip.revision + 1 })).status, 403);
  const { trip: saved } = await owner.json({ action: 'load', tripId });
  assert.equal(saved.revision, trip.revision + 1);
  assert.deepEqual(saved.planning, trip.planning);
  assert.deepEqual(saved.days[0].visits, []);
  assert.deepEqual(saved.days[1].visits, [{ ...visit, ...changes }]);
  assert.equal((await owner.json({ action: 'list' })).trips.find(row => row.tripId === tripId).revision, saved.revision);
});

test('three split payments survive owner settlement, lost reply, reopening both views and reversal', async t => {
  const assets = await buildClient(fileURLToPath(new URL('../../', import.meta.url)), { hosted: true });
  const { client, ownerUid, guest, advance } = await setup(t, assets);
  const owner = client(), visitor = client();
  await owner.login(ownerUid);
  const { trip } = await owner.json({ action: 'save', trip: threePayments(), expectedRevision: null });
  const { tripId } = trip;
  const invite = permissions => ({ action: 'invitations', tripId, input: { action: 'invite', email: address(guest),
    role: 'editor', permissions } });
  const spending = { spending: true, reservations: false };
  assert.equal((await owner.api(invite(spending))).status, 422);
  await owner.json(invite({ ...spending, spendingVersion: 2 }));
  advance();
  await visitor.login(guest);
  for (const session of [owner, visitor]) await session.json({ action: 'select', tripId });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const open = () => browser.newPage({ viewport: { width: 360, height: 760 }, hasTouch: true });
  const planner = await open(), shared = await open(), other = await open();
  const errors = [], writes = [];
  for (const page of [planner, shared, other]) {
    page.setDefaultTimeout(6000);
    page.on('pageerror', e => errors.push(e.name));
  }
  await routeSession(planner, owner);
  await routeSession(other, visitor);
  await routeSession(shared, owner, (data, result) => {
    if (data?.input?.operation?.type !== 'settlement') return false;
    writes.push(data.input);
    return writes.length === 1 && result.status === 200;
  });
  await planner.goto(origin + '/planner/#trip=' + tripId);
  for (const page of [shared, other]) await page.goto(origin + '/shared/');
  const button = (page, name) => page.getByRole('button', { name, exact: true });
  const tap = (page, name) => button(page, name).tap();
  const plan = page => page.getByText(/Traveler 3 · Sam owes Traveler 1 · Alex.*3\.00/).first();
  for (const page of [planner, shared, other]) await plan(page).waitFor();
  assert.equal(await button(other, /^Record settlement/).count(), 0);
  await other.getByText(/before refunds and settlements/i).waitFor();
  await tap(shared, /^Record settlement/);
  const menu = shared.locator('#language');
  await menu.selectOption('es');
  const amount = shared.getByLabel('Importe del pago entre viajeros');
  assert.equal(await amount.inputValue(), '3,00');
  await amount.fill('2.00');
  await menu.selectOption('en');
  await tap(shared, 'Confirm settlement');
  await shared.locator('#draft [role=alert]').waitFor();
  assert.equal(writes.length, 0);
  assert.equal(await shared.getByLabel('Settlement amount').getAttribute('aria-invalid'), 'true');
  await shared.getByLabel('Settlement amount').fill('3.01');
  await tap(shared, 'Confirm settlement');
  await shared.getByText(/outstanding balance/).waitFor();
  assert.equal(writes.length, 0);
  await shared.getByLabel('Settlement amount').fill('3.00');
  await tap(shared, 'Confirm settlement');
  await shared.getByText('All tracked balances are settled.', { exact: true }).waitFor();
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[0], writes[1]);
  for (const page of [planner, shared]) {
    await page.reload();
    await page.getByText('All tracked balances are settled.', { exact: true }).waitFor();
    assert.equal(await button(page, /^Reverse settlement/).count(), 1);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  await other.reload();
  await plan(other).waitFor();
  assert.equal(await button(other, /^Reverse settlement/).count(), 0);
  await tap(planner, /^Reverse settlement/);
  await tap(planner, 'Confirm reversal');
  for (const page of [planner, shared]) await plan(page).waitFor();
  const saved = (await owner.json({ action: 'load', tripId })).trip;
  assert.equal(saved.settlements.length, 1);
  assert.ok(saved.settlements[0].reversed);
  assert.deepEqual(saved.expenses, trip.expenses);
  assert.equal(ledgerSummary(saved).spentMinor, 1800);
  assert.deepEqual(errors, []);
});

test('a stale settlement cannot be silently reapplied in the shared owner view', async t => {
  const { client, ownerUid } = await setup(t);
  const owner = client();
  await owner.login(ownerUid);
  const { trip } = await owner.json({ action: 'save', trip: threePayments(), expectedRevision: null });
  const { tripId } = trip;
  await owner.json({ action: 'select', tripId });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 720 } });
  page.setDefaultTimeout(6000);
  await routeSession(page, owner);
  await page.goto(origin + '/shared/');
  const control = name => page.getByRole('button', { name, exact: true });
  await control(/^Record settlement/).click();
  const { scope, trip: shared } = await (await owner.send('/shared/api', { action: 'load' })).json();
  const settlement = { ...shared.balances.plan[0], amountMinor: 100, settlementId: 'other-tab', currency: 'EUR' };
  const result = await owner.send('/shared/api', { action: 'apply', scope, input: {
    key: 'other-tab', base: baseOf(trip), operation: { type: 'settlement', settlement },
  } });
  assert.equal(result.status, 200);
  await page.getByText('Cancel this draft and review the latest balances.').waitFor();
  assert.ok(await control('Confirm settlement').isDisabled());
  assert.equal(await control('Compare with latest').count(), 0);
  await control('Cancel draft').click();
  await page.getByText(/Traveler 3 · Sam owes Traveler 1 · Alex.*2\.00/).waitFor();
  await control(/^Reverse settlement/).click();
  await control('Confirm reversal').click();
  await page.getByText(/Traveler 3 · Sam owes Traveler 1 · Alex.*3\.00/).waitFor();
  const saved = (await owner.json({ action: 'load', tripId })).trip;
  assert.equal(saved.settlements.length, 1);
  assert.ok(saved.settlements[0].reversed);
  assert.deepEqual(saved.expenses, trip.expenses);
});

test('owner settlement actions distinguish duplicate names and repeated amounts in both views', async t => {
  const assets = await buildClient(fileURLToPath(new URL('../../', import.meta.url)), { hosted: true });
  const { client, ownerUid } = await setup(t, assets);
  const owner = client();
  await owner.login(ownerUid);
  const source = threePayments(true);
  const { tripId, participants: [first, , payer] } = source;
  const { trip } = await owner.json({ action: 'save', trip: source, expectedRevision: null });
  await owner.json({ action: 'select', tripId });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const open = () => browser.newPage({ viewport: { width: 320, height: 760 } });
  const planner = await open(), shared = await open();
  for (const page of [planner, shared]) {
    page.setDefaultTimeout(6000);
    await routeSession(page, owner);
  }
  await planner.goto(origin + '/planner/#trip=' + tripId);
  await shared.goto(origin + '/shared/');
  for (const page of [planner, shared]) {
    await page.getByText('Settlement plan', { exact: true }).waitFor();
    for (const recipient of [1, 2]) {
      const name = new RegExp('^Record settlement · Traveler 3 · Sam owes Traveler ' + recipient + ' · Alex.*EUR.*1[.]00');
      assert.equal(await page.getByRole('button', { name }).count(), 1);
    }
  }
  let current = trip;
  for (const settlementId of ['first-part', 'second-part']) {
    const next = recordSettlement(current, { fromId: payer.id, toId: first.id, currency: 'EUR', settlementId, amountMinor: 50 });
    current = (await owner.json({ action: 'save', trip: next, expectedRevision: current.revision })).trip;
  }
  for (const page of [planner, shared]) {
    await page.reload();
    await page.getByText('Settlement history', { exact: true }).waitFor();
    for (const position of [1, 2]) {
      const name = new RegExp('^Reverse settlement · ' + position + ' · Traveler 3 · Sam paid Traveler 1 · Alex.*EUR.*0[.]50');
      assert.equal(await page.getByRole('button', { name }).count(), 1);
    }
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
});

for (const role of ['viewer', 'editor']) test('guest preview mirrors the read-only controls for an actual ' + role, async t => {
  const assets = await buildClient(fileURLToPath(new URL('../../', import.meta.url)), { hosted: true });
  const { client, ownerUid, guest, advance } = await setup(t, assets);
  const owner = client(), visitor = client();
  await owner.login(ownerUid);
  const { trip } = await owner.json({ action: 'save', expectedRevision: null, trip: pilotCases().dinner });
  const { tripId } = trip;
  const email = address(guest);
  const permissions = { spending: true, reservations: true, spendingVersion: 2 };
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
      .filter(text => /^(Edit schedule |Rename |Move |Complete |Add activity|Add expense|Compare after a delay|Undo )/.test(text)).sort());
  const actual = await labels(page);
  assert.deepEqual(await labels(preview), actual);
  for (const line of await page.locator('#plan article > small').allTextContents()) {
    if (line) assert.ok(await preview.getByText(line, { exact: true }).count(), line);
  }
  assert.equal(await preview.locator('button:enabled, input:enabled').count(), 0);
  assert.equal(await preview.getByLabel('Review proposal file').count(), role === 'editor' ? 1 : 0);
  if (role === 'editor') {
    for (const action of ['Undo last edit', 'Compare after a delay on day 1', 'Add expense for day 1', 'Edit schedule Overlook', 'Move Overlook']) {
      assert.ok(actual.includes(action), action);
    }
  } else assert.deepEqual(actual, []);
  for (const tab of [host, page]) await tab.locator('#language').selectOption('es');
  const translated = host.getByRole('region', { name: sharedMessages['Guest preview'] });
  await translated.waitFor();
  const schedule = { name: sharedMessages['Edit schedule {0}'].replace('{0}', 'Overlook'), exact: true };
  for (const root of [page, translated]) {
    assert.equal(await root.getByRole('button', schedule).count(), role === 'editor' ? 1 : 0);
  }
  if (role === 'editor') {
    assert.ok(await page.getByRole('button', schedule).isEnabled());
    assert.ok(await translated.getByRole('button', schedule).isDisabled());
  }
  for (const line of await page.locator('#plan article > small').allTextContents()) {
    if (line) assert.ok(await translated.getByText(line, { exact: true }).count(), line);
  }
  assert.ok(await host.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
});

test('two roles in the trip history stay ordered after reload and lose older payment details on a permission downgrade', async t => {
  const assets = await buildClient(fileURLToPath(new URL('../../', import.meta.url)), { hosted: true });
  const { client, ownerUid, guest, advance } = await setup(t, assets);
  const owner = client(), visitor = client();
  await owner.login(ownerUid);
  const initial = await guestTrip(owner, 'Weekend');
  const { tripId } = initial;
  const email = address(guest);
  const invite = input => owner.json({ action: 'invitations', tripId, input });
  const permissions = { spending: true, reservations: false, spendingVersion: 2 };
  await invite({ action: 'invite', email, role: 'editor', permissions });
  advance();
  const login = async () => {
    assert.equal((await visitor.login(guest)).status, 204);
    await visitor.json({ action: 'select', tripId });
    return (await visitor.send('/shared/api', { action: 'load' })).json();
  };
  const { scope } = await login();
  const read = (scope, input = { topic: 'all', before: null }) => visitor.send('/shared/api', { action: 'history', scope, input });
  assert.equal((await read(undefined)).status, 403);
  assert.equal((await read(scope, { topic: 'all', before: null, tripId })).status, 422);
  const query = { action: 'history', tripId, input: { topic: 'private', before: null } };
  assert.equal((await visitor.api(query)).status, 403);
  const { members: [{ version }] } = await invite({ action: 'list' });
  await invite({ action: 'update', email, role: 'editor', permissions, expectedVersion: version });
  assert.deepEqual((await owner.json(query)).entries.map(entry => entry.changes[0].operation), ['joined', 'invited']);

  const browser = await chromium.launch();
  t.after(() => browser.close());
  const phone = () => browser.newPage({ hasTouch: true, viewport: { width: 320, height: 740 } });
  const planner = await phone(), shared = await phone();
  const errors = [];
  for (const tab of [planner, shared]) {
    tab.setDefaultTimeout(7000);
    tab.on('pageerror', error => errors.push(error.name));
  }
  await routeSession(planner, owner);
  await routeSession(shared, visitor);
  const button = (page, name) => page.getByRole('button', { name, exact: true });
  const panel = page => page.getByRole('region', { name: 'Trip history' });
  await shared.goto(origin + '/shared/');
  await button(shared, 'Rename Park').tap();
  await shared.getByLabel('Activity name').fill('Park renamed');
  await button(shared, 'Save activity').tap();
  await button(shared, 'Rename Park renamed').waitFor();
  let { trip } = await owner.json({ action: 'load', tripId });
  assert.equal(trip.revision, 2);
  for (let index = 0; index < 9; index++) {
    const paid = addExpense(trip, trip.days[0].dayId, { description: 'Unpublished receipt', amountMinor: 565 });
    trip = (await owner.json({ action: 'save', trip: paid, expectedRevision: trip.revision })).trip;
  }
  const before = await (await read(scope)).json();
  assert.equal(before.entries.length, 8);
  assert.ok(before.next);
  assert.doesNotMatch(JSON.stringify(before), /@|Sensitive code|Unpublished|amount|membership|access|private|reservation/i);
  await planner.goto(origin + '/planner/#trip=' + tripId);
  for (const page of [planner, shared]) {
    await page.reload();
    await button(page, 'Change history').tap();
    const list = panel(page);
    await list.getByText('Revision 11 · Owner', { exact: true }).waitFor();
    assert.equal(await list.locator('time').count(), 8);
    assert.match(await list.innerText(), /Payment 10/);
    await button(page, 'Older changes').tap();
    await list.getByText('Revision 2 · Editor', { exact: true }).waitFor();
    assert.match(await list.innerText(), /Day 1 · Stop 2/);
    const olderPage = await list.locator('li > strong').allTextContents();
    await page.locator('#language').selectOption('es');
    const translated = page.getByRole('region', { name: sharedMessages['Trip history'] });
    const editor = sharedMessages['Revision {0} · {1}'].replace('{0}', '2').replace('{1}', sharedMessages.Editor);
    await translated.getByText(editor, { exact: true }).waitFor();
    assert.equal(await translated.getByLabel(sharedMessages['Filter changes']).inputValue(), 'all');
    assert.ok((await translated.innerText()).includes(sharedMessages['Stop {0}'].replace('{0}', '2')));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.locator('#language').selectOption('en');
    assert.deepEqual(await list.locator('li > strong').allTextContents(), olderPage);
    await list.getByLabel('Filter changes').selectOption('itinerary');
    await list.getByText('Revision 1 · Owner', { exact: true }).waitFor();
    assert.equal(await list.locator('time').count(), 2);
    await list.getByLabel('Filter changes').selectOption('spending');
    await list.getByText('Revision 11 · Owner', { exact: true }).waitFor();
    assert.doesNotMatch(await list.innerText(), /@|Unpublished|Sensitive code|Ferry ticket|Park renamed|565/);
    if (page === shared) {
      await button(shared, 'Older changes').tap();
      await list.getByText('Revision 3 · Owner').waitFor();
      const filter = list.getByLabel('Filter changes');
      await filter.focus();
      const older = await list.innerText();
      await owner.json({ action: 'save', trip: { ...trip, title: 'Long weekend' }, expectedRevision: trip.revision });
      await shared.getByText('Revision 12', { exact: true }).waitFor();
      assert.equal(await list.innerText(), older);
      assert.equal(await filter.inputValue(), 'spending');
      assert.ok(await filter.evaluate(node => node === document.activeElement));
    }
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  await invite({ action: 'update', email, expectedVersion: version, role: 'viewer',
    permissions: { spending: false, reservations: false } });
  await shared.getByText('Access ended', { exact: true }).waitFor();
  assert.equal(await panel(shared).count(), 0);
  assert.ok([401, 403].includes((await read(scope)).status));
  const restricted = await login();
  assert.equal(restricted.role, 'viewer');
  assert.equal((await read(restricted.scope, { topic: 'all', before: before.next })).status, 409);
  assert.deepEqual((await (await read(restricted.scope, { topic: 'spending', before: null })).json()).entries, []);
  await shared.reload();
  await button(shared, 'Change history').tap();
  await panel(shared).getByText('Revision 2 · Editor', { exact: true }).waitFor();
  assert.deepEqual(await panel(shared).locator('li > strong').allTextContents(), [
    'Revision 12 · Owner', 'Revision 2 · Editor', 'Revision 1 · Owner',
  ]);
  assert.doesNotMatch(await panel(shared).innerText(), /Payment|spending|access|reservation|private/i);
  await invite({ action: 'revoke', email });
  await shared.getByText('Access ended', { exact: true }).waitFor();
  assert.ok([401, 403].includes((await read(restricted.scope)).status));
  assert.deepEqual((await owner.json(query)).entries.map(entry => entry.changes[0].operation),
    ['revoked', 'edited', 'joined', 'invited']);
  assert.deepEqual(errors, []);
});

async function restoreCase(t, assets, proxy) {
  const { client, ownerUid, guest, advance, registry } = await setup(t, assets, proxy);
  const owner = client(), visitor = client();
  await owner.login(ownerUid);
  const first = await guestTrip(owner, 'Harbor walk');
  const { tripId } = first;
  const invite = input => owner.json({ action: 'invitations', tripId, input });
  const email = address(guest);
  await invite({ action: 'invite', email, role: 'editor', permissions: { spending: true, reservations: false, spendingVersion: 2 } });
  advance();
  await visitor.login(guest);
  await visitor.json({ action: 'select', tripId });
  const shared = async () => (await visitor.send('/shared/api', { action: 'load' })).json();
  const { scope } = await shared();
  const edit = { key: randomUUID(), base: baseOf(first), operation: { type: 'edit',
    visitId: first.days[0].visits[1].visitId, changes: { name: 'Garden' } } };
  const apply = input => visitor.send('/shared/api', { action: 'apply', scope, input });
  assert.equal((await apply(edit)).status, 200);
  const load = async () => (await owner.json({ action: 'load', tripId })).trip;
  const save = async trip => (await owner.json({ action: 'save', trip, expectedRevision: trip.revision })).trip;
  const paid = await save(addExpense(await load(), first.days[0].dayId, { description: 'New ticket', amountMinor: 435 }));
  const list = { action: 'itineraries', tripId };
  const ref = registry.firestore.collection('tripAccess').doc(tripId);
  return { owner, visitor, tripId, first, paid, scope, shared, apply, edit, load, save, list, ref, advance, ownerUid, invite, email, guest,
    revoke: () => invite({ action: 'revoke', email }) };
}

test('itinerary restore cannot revive a cleared traveler link or older spending permissions', async t => {
  const { owner, visitor, tripId, paid, scope, shared, load, save, list, invite, email, guest, advance } = await restoreCase(t);
  const { members: [member], rosterVersion } = await invite({ action: 'list' });
  const participantId = paid.participants[0].id;
  await invite({ action: 'link', email, participantId, expectedVersion: member.version, expectedRosterVersion: rosterVersion });
  assert.equal((await shared()).traveler.id, participantId);
  const changed = await save(updateTrip(paid, { participants: ['Current traveler'] }));
  assert.equal(changed.participants[0].id, participantId);
  assert.equal((await shared()).traveler, null);
  const { members: [unlinked] } = await invite({ action: 'list' });
  const { versions: [{ id }] } = await owner.json(list);
  const target = { tripId, id, expectedRevision: changed.revision };
  const { review } = await owner.json({ action: 'previewItinerary', ...target });
  await invite({ action: 'update', email, role: 'viewer', expectedVersion: unlinked.version,
    permissions: { spending: false, reservations: false } });
  await owner.json({ action: 'restoreItinerary', ...target, review, key: randomUUID() });
  const restored = await load();
  assert.deepEqual(restored.participants, changed.participants);
  assert.deepEqual(restored.expenses, changed.expenses);
  assert.equal(restored.days[0].visits[1].name, 'Park');
  const history = current => visitor.send('/shared/api', { action: 'history', scope: current,
    input: { topic: 'all', before: null } });
  assert.ok([401, 403].includes((await history(scope)).status));
  advance();
  await visitor.login(guest);
  await visitor.json({ action: 'select', tripId });
  const current = await shared();
  assert.equal(current.role, 'viewer');
  assert.equal(current.traveler, null);
  assert.equal(current.trip.spending, undefined);
  assert.equal(current.trip.undo, null);
  const visible = await (await history(current.scope)).json();
  assert.deepEqual(visible.topics, ['all', 'itinerary']);
  assert.equal(visible.entries[0].changes[0].operation, 'restored');
  assert.doesNotMatch(JSON.stringify(visible), /payment|access|private|unlinked|Current traveler|participantId/);
});

test('itinerary restore checks the exact owner review, protects bookings and payments, and isolates stale, replayed and revoked sessions', async t => {
  const { owner, visitor, tripId, first, paid, shared, apply, edit, load, save, list, ref, revoke } = await restoreCase(t);
  const history = await owner.json(list);
  assert.deepEqual(history.versions.map(v => v.revision), [1]);
  assert.doesNotMatch(JSON.stringify(history), /Park|Garden|Private|Sensitive|ticket/);
  const compare = { action: 'previewItinerary', tripId, expectedRevision: paid.revision, id: history.versions[0].id };
  const preview = await owner.json(compare);
  assert.deepEqual(preview.changes.map(c => [c.before.name, c.after.name]), [['Garden', 'Park']]);
  assert.doesNotMatch(JSON.stringify(preview), /Private|Sensitive|ticket|Pier|amount/);
  assert.deepEqual(await load(), paid);
  const restore = { ...compare, action: 'restoreItinerary', review: preview.review, key: randomUUID() };
  for (const request of [list, compare, restore]) {
    assert.equal((await visitor.api(request)).status, 403);
    assert.equal((await owner.api({ ...request, trip: first })).status, 422);
  }
  assert.ok((await apply({ key: randomUUID(), base: baseOf(paid), operation: { type: 'restoreItinerary' } })).status >= 400);
  const wrong = await guestTrip(owner, 'Another trip');
  assert.equal((await owner.api({ ...compare, tripId: wrong.tripId, expectedRevision: wrong.revision })).status, 409);
  assert.equal((await owner.api({ ...restore, review: 'not-reviewed' })).status, 409);
  const later = await save(addExpense(paid, paid.days[0].dayId, { description: 'Late expense', amountMinor: 230 }));
  assert.equal((await owner.api(restore)).status, 409);
  assert.equal((await owner.api({ ...restore, expectedRevision: later.revision })).status, 409);
  const latest = await owner.json({ ...compare, expectedRevision: later.revision });
  const approved = { ...restore, review: latest.review, expectedRevision: later.revision };
  const attempts = await Promise.all([owner.json(approved), owner.json(approved)]);
  assert.deepEqual(attempts.map(row => row.replayed).sort(), [false, true]);
  assert.ok(attempts.every(row => row.revision === later.revision + 1));
  const current = await load();
  assert.equal(current.revision, later.revision + 1);
  assert.equal(current.routeRevision, later.routeRevision + 1);
  assert.equal(current.factsRevision, later.factsRevision);
  assert.notEqual(current.currentVersionId, first.currentVersionId);
  assert.deepEqual(current.days, first.days);
  assert.deepEqual(current.reservations, later.reservations);
  assert.deepEqual(current.expenses, later.expenses);
  assert.equal((await shared()).trip.revision, current.revision);
  assert.doesNotMatch(JSON.stringify(await shared()), /Garden|Sensitive|itineraries|Personal visit/);
  assert.equal((await apply(edit)).status, 200);
  assert.equal((await shared()).trip.days[0].visits[1].name, 'Park');
  const event = await owner.json({ action: 'history', tripId, input: { topic: 'itinerary', before: null } });
  assert.equal(event.entries[0].changes[0].operation, 'restored');
  assert.equal(event.entries[0].revision, current.revision);
  assert.equal((await ref.get()).get('guestUndoRevision'), null);
  assert.deepEqual((await owner.json(list)).versions.map(row => row.revision), [later.revision, first.revision]);
  assert.equal((await owner.api({ ...approved, review: 'changed' })).status, 409);
  await revoke();
  assert.equal((await visitor.api(approved)).status, 401);
  const moved = await save(moveVisit(current, first.days[0].visits[0].visitId, first.days[1].dayId, { confirmed: true }));
  assert.deepEqual(await owner.json({ ...compare, expectedRevision: moved.revision }), { reason: 'protected' });
  assert.equal((await owner.json(approved)).replayed, true);
  assert.deepEqual(await load(), moved);
  const membership = ref.collection('members').doc((await ref.get()).get('ownerUid'));
  await membership.delete();
  for (const request of [list, compare, approved]) assert.equal((await owner.api(request)).status, 403);
});

test('itinerary restore expires, rejects races and starts empty after Trash recovery', async t => {
  const { owner, tripId, paid, load, list, ref, advance, ownerUid } = await restoreCase(t);
  const compare = { action: 'previewItinerary', tripId, expectedRevision: paid.revision, id: (await owner.json(list)).versions[0].id };
  const input = { ...compare, action: 'restoreItinerary', review: (await owner.json(compare)).review, key: randomUUID() };
  const after = editVisit(paid, paid.days[0].visits[1].visitId, { name: 'Revised garden' });
  const responses = await Promise.all([owner.api(input), owner.api({ action: 'save', expectedRevision: paid.revision, trip: after })]);
  assert.deepEqual(responses.map(value => value.status).sort(), [200, 409]);
  const current = await load();
  assert.equal(current.revision, paid.revision + 1);
  assert.deepEqual(current.expenses, paid.expenses);
  const request = { ...compare, expectedRevision: current.revision, id: (await owner.json(list)).versions[0].id };
  const preview = await owner.json(request);
  assert.ok(preview.review);
  advance(30 * 86400000);
  await owner.login(ownerUid);
  assert.deepEqual((await owner.json(list)).versions, []);
  assert.equal((await owner.api({ ...request, action: 'restoreItinerary', key: randomUUID(), review: preview.review })).status, 409);
  await owner.json({ action: 'delete', tripId, expectedRevision: current.revision });
  assert.equal((await ref.get()).exists, false);
  assert.equal((await owner.api(input)).status, 403);
  const { entries: [row] } = await owner.json({ action: 'trash' });
  await owner.json({ action: 'restoreTrash', trashId: row.trashId });
  assert.deepEqual((await owner.json(list)).versions, []);
  assert.equal((await owner.api(input)).status, 409);
  assert.deepEqual((await load()).days, current.days);
});

for (const engine of [chromium, webkit]) test('itinerary restore on mobile ' + engine.name() + ' compares, cancels and retries one lost reply across two roles', async t => {
  const assets = await buildClient(fileURLToPath(new URL('../../', import.meta.url)), { hosted: true });
  const { owner, visitor, tripId, paid, load } = await restoreCase(t, assets);
  const browser = await engine.launch();
  t.after(() => browser.close());
  // The synthetic HTTPS bridge must see every request to inject the lost
  // restore response. WebKit can route requests outside page.route after a
  // worker claims this origin. The day settings test uses a real loopback worker.
  const open = () => browser.newPage({ viewport: { width: 320, height: 740 }, hasTouch: true,
    ...(engine === webkit && { serviceWorkers: 'block' }) });
  const planner = await open(), shared = await open();
  const errors = [], saves = [];
  for (const page of [planner, shared]) {
    page.setDefaultTimeout(7000);
    page.on('pageerror', error => errors.push(error.name));
  }
  await routeSession(planner, owner, (data, result) => {
    if (data?.action !== 'restoreItinerary') return false;
    saves.push(data);
    return saves.length === 1 && result.status === 200;
  });
  await routeSession(shared, visitor);
  const button = name => planner.getByRole('button', { name, exact: true });
  const dialog = planner.getByRole('dialog', { name: 'Itinerary versions' });
  const compare = async () => {
    await button('Itinerary versions').tap();
    await dialog.getByRole('button', { name: 'Compare revision 1' }).tap();
    await dialog.getByText('Garden', { exact: true }).waitFor();
    await dialog.getByText('Park', { exact: true }).waitFor();
    assert.doesNotMatch(await dialog.innerText(), /New ticket|Private notebook|Sensitive code/);
    assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth && node.offsetWidth <= innerWidth));
  };
  await shared.goto(origin + '/shared/');
  await shared.getByRole('button', { name: 'Rename Garden' }).waitFor();
  assert.equal(await shared.getByRole('button', { name: 'Itinerary versions' }).count(), 0);
  await planner.goto(origin + '/planner/#trip=' + tripId);
  await compare();
  await button('Cancel').tap();
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(saves.length, 0);
  assert.deepEqual(await load(), paid);
  await compare();
  await button('Restore as new revision').tap();
  await dialog.getByRole('alert').waitFor();
  await button('Retry same restore').tap();
  await dialog.waitFor({ state: 'hidden' });
  await planner.locator('strong[id^=activity-]').filter({ hasText: /^Park$/ }).waitFor();
  assert.equal(saves.length, 2);
  assert.deepEqual(saves[0], saves[1]);
  assert.equal((await load()).revision, paid.revision + 1);
  assert.deepEqual((await load()).expenses, paid.expenses);
  await shared.getByText('Revision 4', { exact: true }).waitFor();
  await shared.getByRole('button', { name: 'Rename Park' }).waitFor();
  await shared.getByText(/New ticket/).first().waitFor();
  await planner.reload();
  await button('Itinerary versions').tap();
  await dialog.getByRole('button', { name: 'Compare revision 3' }).waitFor();
  await planner.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  assert.ok(await button('Itinerary versions').evaluate(node => node === document.activeElement));
  await planner.locator('#language').selectOption('es');
  await button(ownerMessages['Itinerary versions']).tap();
  const translated = planner.getByRole('dialog', { name: ownerMessages['Itinerary versions'] });
  await button(ownerMessages['Compare revision {0}'].replace('{0}', '3')).tap();
  await translated.getByText('Park', { exact: true }).waitFor();
  await translated.getByText('Garden', { exact: true }).waitFor();
  await button(ownerMessages['Restore as new revision']).waitFor();
  assert.ok(await translated.evaluate(node => node.scrollWidth <= node.clientWidth && node.offsetWidth <= innerWidth));
  await planner.keyboard.press('Escape');
  await translated.waitFor({ state: 'hidden' });
  assert.equal(saves.length, 2);
  assert.deepEqual(errors, []);
});

test('itinerary restore requires a new comparison after an offline attempt meets a newer expense', async t => {
  const assets = await buildClient(fileURLToPath(new URL('../../', import.meta.url)), { hosted: true });
  const { owner, tripId, paid, load, save } = await restoreCase(t, assets);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 680 } });
  await routeSession(page, owner);
  const requests = [];
  const loading = Promise.withResolvers();
  const resume = Promise.withResolvers();
  t.after(() => resume.resolve());
  await page.route('**/planner/api', async route => {
    const body = route.request().postDataJSON();
    if (body.action === 'load' && requests.length === 2) {
      loading.resolve();
      await resume.promise;
    }
    if (body.action === 'restoreItinerary') {
      requests.push(body);
      if (requests.length === 1) return route.abort();
    }
    return route.fallback();
  });
  page.setDefaultTimeout(7000);
  await page.goto(origin + '/planner/#trip=' + tripId);
  const click = name => page.getByRole('button', { name, exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Itinerary versions' });
  await click('Itinerary versions');
  await click('Compare revision 1');
  await click('Restore as new revision');
  await dialog.getByText(/restore is unconfirmed/).waitFor();
  assert.deepEqual(await load(), paid);
  const updated = await save(addExpense(paid, paid.days[1].dayId, { description: 'New amount', amountMinor: 975 }));
  await click('Retry same restore');
  await dialog.getByText(/history changed/).waitFor();
  assert.deepEqual(requests[0], requests[1]);
  assert.equal(await dialog.getByRole('button', { name: /Retry|Restore as/ }).count(), 0);
  assert.deepEqual(await load(), updated);
  await click('Reload trip');
  await loading.promise;
  assert.equal(await page.getByRole('button', { name: 'Itinerary versions' }).isDisabled(), true);
  resume.resolve();
  await page.getByText('Garden', { exact: true }).first().waitFor();
  await click('Itinerary versions');
  await click('Compare revision 1');
  await dialog.getByText('Compare revision 4 with revision 1.').waitFor();
  await click('Restore as new revision');
  await dialog.waitFor({ state: 'hidden' });
  assert.notEqual(requests[2].key, requests[0].key);
  assert.equal((await load()).revision, updated.revision + 1);
  assert.deepEqual((await load()).expenses, updated.expenses);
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
  assert.deepEqual(data.icons.map(x => [x.sizes, x.purpose]),
    [['192x192', 'any'], ['512x512', 'any'], ['512x512', 'maskable']]);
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
    if (engine === chromium) {
      const devtools = await page.context().newCDPSession(page);
      const manifest = await devtools.send('Page.getAppManifest');
      assert.deepEqual(manifest.errors, []);
      assert.equal(JSON.parse(manifest.data).start_url, '/');
    }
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
  assert.equal(await page.getByText('Install Travel Planner').isVisible(), false);
  // A fresh browser tab has no installed display mode or previous worker.
  const guestTab = await browser.newPage({ viewport: { width: 320, height: 740 } });
  guestTab.setDefaultTimeout(8000);
  guestTab.on('pageerror', error => errors.push(error.name));
  await guestTab.goto(home + 'planner/');
  await guestTab.getByRole('heading', { name: 'Shared with me' }).waitFor();
  await guestTab.getByText('Install Travel Planner', { exact: true }).click();
  assert.match(await guestTab.locator('details[open]').innerText(), /Safari.*Chrome/);
  await guestTab.waitForFunction(() => navigator.serviceWorker.controller);
  const cdp = await guestTab.context().newCDPSession(guestTab);
  const manifest = await cdp.send('Page.getAppManifest');
  assert.deepEqual(manifest.errors, []);
  assert.equal(JSON.parse(manifest.data).start_url, '/');
  assert.deepEqual(await guestTab.evaluate(() => caches.keys()), []);
  await guestTab.close();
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

async function forecastClient(t, engine, serve, missing = false, clock = { time: '10:10', timeZone: 'Asia/Tokyo' }) {
  const assets = await buildClient(fileURLToPath(new URL('../../', import.meta.url)), { hosted: true });
  const { client, ownerUid, guest, advance } = await setup(t, assets);
  const owner = client(), visitor = client();
  await owner.login(ownerUid);
  let trip = createTrip({ title: 'Private itinerary', startDate: '2040-08-10', endDate: '2040-08-10' });
  const { dayId } = trip.days[0];
  for (const name of ['Harbor', 'Terrace']) {
    trip = addVisit(trip, dayId, { name, location: 'Private location', note: 'Private note', ...clock });
  }
  if (!missing) trip = configureRoute(trip, { stops: trip.days[0].visits.map(({ visitId }, i) => ({
    visitId, latitude: 35.678912 + i, longitude: 139.321057 + i,
  })) });
  trip = (await owner.json({ action: 'save', trip, expectedRevision: null })).trip;
  const { tripId } = trip;
  await owner.json({ action: 'invitations', tripId, input: { action: 'invite', role: 'viewer', email: address(guest) } });
  advance();
  await visitor.login(guest);
  await visitor.json({ action: 'select', tripId });
  const guestPage = await visitor.send('/planner/');
  assert.doesNotMatch(guestPage.headers.get('content-security-policy'), /open-meteo|tile\.openstreetmap/);
  const browser = await engine.launch();
  t.after(() => browser.close());
  // All forecast attempts must pass through the loopback interception fixture.
  const page = await browser.newPage({ viewport: { width: 320, height: 740 }, hasTouch: true,
    timezoneId: 'Pacific/Honolulu', serviceWorkers: 'block' });
  page.setDefaultTimeout(5400);
  const errors = [], requests = [];
  page.on('pageerror', error => errors.push(error.name));
  await page.clock.install({ time: new Date('2040-08-09T23:30:00Z') });
  await routeSession(page, owner);
  await page.route('https://api.open-meteo.com/**', async route => {
    const req = route.request();
    requests.push({ url: req.url(), headers: await req.allHeaders(), method: req.method() });
    await serve(route);
  });
  const home = await page.goto(origin + '/planner/#trip=' + tripId);
  await page.getByText('Weather & clothing', { exact: true }).tap();
  const panel = page.locator('#trip-weather');
  const forecast = panel.getByRole('region', { name: 'Optional forecast' });
  const tap = name => panel.getByRole('button', { name, exact: true }).tap();
  const allow = async () => {
    await tap('Review forecast request');
    await panel.getByRole('checkbox', { name: 'Allow one request to Open-Meteo' }).check();
    await tap('Get forecast');
  };
  const manual = async (hours = 0, choices = []) => {
    await tap('Add weather');
    await page.getByLabel('Forecast age (hours)').fill(String(hours));
    await page.getByLabel('Feels like (°C)').fill('24');
    await page.getByLabel('Wind (km/h)').fill('5');
    await page.getByLabel('Rain chance (%)').fill('10');
    for (const label of choices) await page.getByRole('dialog').getByLabel(label, { exact: true }).check();
    await page.getByRole('button', { name: 'Save weather', exact: true }).tap();
    await panel.getByText(hours >= 6 ? 'Last saved weather' : 'Fresh manual entry', { exact: true }).waitFor();
  };
  return { owner, visitor, trip, page, panel, forecast, tap, allow, manual, requests, errors, home };
}

const forecastHeaders = { 'Access-Control-Allow-Origin': '*' };
const forecastResponse = (route, sample = '2040-08-10T01:00Z', wind = 35, rain = 70) => route.fulfill({ headers: forecastHeaders, json: {
  utc_offset_seconds: 0, ignored: 'Untrusted provider text',
  hourly_units: { time: 'unixtime', apparent_temperature: '°C', wind_speed_10m: 'km/h', precipitation_probability: '%' },
  hourly: { time: [Date.parse(sample) / 1000], apparent_temperature: [8], wind_speed_10m: [wind],
    precipitation_probability: [rain] },
} });

for (const engine of [chromium, webkit]) {
  test(engine.name() + ' forecast status stays rendered and silent across an unchanged refresh', async t => {
    const { page, forecast, allow, manual, errors } = await forecastClient(t, engine, forecastResponse);
    const status = forecast.getByRole('status', { includeHidden: true });
    assert.notEqual(await status.evaluate(node => getComputedStyle(node).display), 'none');
    await allow();
    await forecast.getByText(/Warm coat/).waitFor();
    await status.evaluate(node => {
      window.forecastAnnouncements = 0;
      new MutationObserver(() => window.forecastAnnouncements++).observe(node, { childList: true, characterData: true, subtree: true });
    });
    await manual();
    await forecast.getByText(/Manual entry takes priority/).waitFor();
    assert.equal(await page.evaluate(() => window.forecastAnnouncements), 0);
    assert.deepEqual(errors, []);
  });

  test(engine.name() + ' forecast advice expires at the local period boundary within the UTC sample hour', async t => {
    const sample = '2040-08-10T00:00Z';
    const { page, forecast, allow, requests, errors } = await forecastClient(t, engine,
      route => forecastResponse(route, sample), false, { time: '05:50', timeZone: 'Asia/Kolkata' });
    await page.clock.setSystemTime(new Date('2040-08-10T00:05:20Z'));
    await allow();
    await forecast.getByText(/Warm coat/).waitFor();
    await page.clock.fastForward(24 * 60000);
    assert.match(await forecast.innerText(), /Warm coat/);
    await page.clock.fastForward(42000);
    assert.doesNotMatch(await forecast.innerText(), /Warm coat|Rain shell|Consider packing/);
    assert.match(await forecast.innerText(), /Feels like/);
    assert.equal(requests.length, 1);
    assert.deepEqual(errors, []);
  });
}

for (const engine of [chromium, webkit]) test(engine.name() + ' weather consent sends only one forecast and preserves a manual override', async t => {
  const { owner, trip, page, panel, forecast, tap, allow, manual, requests, errors, home } =
    await forecastClient(t, engine, forecastResponse);
  await forecast.waitFor();
  assert.match(home.headers()['content-security-policy'], /connect-src 'self' https:\/\/tile\.openstreetmap\.org https:\/\/api\.open-meteo\.com\/v1\/forecast;/);
  assert.equal(requests.length, 0);
  await tap('Review forecast request');
  assert.equal(await panel.getByRole('button', { name: 'Get forecast' }).isDisabled(), true);
  assert.match(await forecast.innerText(), /35\.68, 139\.32/);
  assert.match(await forecast.innerText(), /IP address/);
  await tap('Cancel request');
  assert.equal(requests.length, 0);
  await allow();
  await forecast.getByText(/Fetched 0 min ago/).waitFor();
  assert.match(await forecast.innerText(), /10:00.*Asia\/Tokyo/);
  assert.match(await forecast.innerText(), /Warm coat/);
  assert.match(await forecast.innerText(), /Rain shell/);
  assert.doesNotMatch(await forecast.innerText(), /Untrusted provider text/);
  assert.equal(await forecast.getByRole('link', { name: 'Open-Meteo', exact: true }).getAttribute('href'), 'https://open-meteo.com/');
  assert.equal(await forecast.getByRole('link', { name: 'CC BY 4.0' }).getAttribute('href'), 'https://creativecommons.org/licenses/by/4.0/');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.equal(requests.length, 1);
  const [{ url, method, headers }] = requests;
  assert.equal(method, 'GET');
  assert.equal(headers.cookie, undefined);
  assert.equal(headers.referer, undefined);
  assert.doesNotMatch(url, /Private|Harbor|Tokyo|678912|321057/);
  assert.equal(new URL(url).pathname, '/v1/forecast');
  assert.deepEqual((await owner.json({ action: 'private' })).entries, []);
  await page.clock.fastForward(5 * 60000);
  await forecast.getByText(/Fetched 5 min ago/).waitFor();
  await manual();
  assert.match(await forecast.innerText(), /Manual entry takes priority/);
  assert.doesNotMatch(await forecast.innerText(), /Warm coat|Rain shell/);
  assert.match(await panel.innerText(), /Light top/);
  await tap('Forget forecast');
  assert.doesNotMatch(await forecast.innerText(), /Fetched|35 km/);
  assert.match(await panel.innerText(), /Fresh manual entry/);
  const persisted = (await owner.json({ action: 'private' })).entries;
  assert.equal(persisted.length, 1);
  assert.equal(persisted[0].value[0].entry.feelsLike, 24);
  assert.doesNotMatch(JSON.stringify(persisted), /open-meteo|apparent_temperature|Untrusted provider text/);
  assert.equal((await owner.json({ action: 'load', tripId: trip.tripId })).trip.revision, trip.revision);
  await page.reload();
  await page.getByText('Weather & clothing', { exact: true }).tap();
  await panel.getByText('Fresh manual entry', { exact: true }).waitFor();
  await page.locator('#language').selectOption('es');
  await panel.getByRole('button', { name: 'Revisar solicitud del pronóstico' }).waitFor();
  assert.deepEqual(errors, []);
  assert.equal(requests.length, 1);
});

for (const engine of [chromium, webkit]) test(engine.name() + ' weather consent uses a fresh forecast for clothing only while manual advice is stale', async t => {
  const { page, panel, forecast, requests, errors, owner, trip, tap, allow, manual } =
    await forecastClient(t, engine, forecastResponse);
  await manual(12);
  await allow();
  await forecast.getByText(/Fetched 0 min ago/).waitFor();
  assert.match(await forecast.innerText(), /Warm coat/);
  assert.match(await forecast.innerText(), /slower pace/);
  assert.doesNotMatch(await forecast.innerText(), /Manual entry takes priority/);
  assert.match(await panel.innerText(), /Last saved weather/);
  await tap('Update weather');
  await page.getByLabel('Forecast age (hours)').fill('5.99');
  await page.getByRole('button', { name: 'Save weather', exact: true }).tap();
  await panel.getByText('Fresh manual entry', { exact: true }).waitFor();
  assert.match(await forecast.innerText(), /Manual entry takes priority/);
  assert.doesNotMatch(await forecast.innerText(), /Warm coat|slower pace/);
  await page.clock.fastForward(40000);
  await panel.getByText('Last saved weather', { exact: true }).waitFor();
  assert.match(await forecast.innerText(), /Warm coat/);
  assert.match(await forecast.innerText(), /Rain shell/);
  assert.doesNotMatch(await forecast.innerText(), /Manual entry takes priority/);
  const stored = (await owner.json({ action: 'private' })).entries;
  assert.equal(stored.length, 1);
  assert.equal(stored[0].value[0].entry.feelsLike, 24);
  assert.equal((await owner.json({ action: 'load', tripId: trip.tripId })).trip.revision, trip.revision);
  assert.equal(requests.length, 1);
  assert.deepEqual(errors, []);
});

for (const engine of [chromium, webkit]) {
  test(engine.name() + ' weather consent respects a stale entry’s packing and access choices without sharing them', async t => {
    const { page, panel, owner, trip, forecast, allow, manual, requests, errors } =
      await forecastClient(t, engine, route => forecastResponse(route, undefined, 5, 10));
    await manual(12, ['Warm layer', 'Warm coat', 'Rain shell', 'Prefer extra breaks', 'Need accessible stops']);
    const before = await owner.json({ action: 'private' });
    assert.equal(requests.length, 0);
    await allow();
    await forecast.getByText(/Fetched 0 min ago/).waitFor();
    const text = await forecast.innerText();
    assert.match(text, /Feels like 8 °C · Wind 5 km.h · Rain 10%/);
    assert.match(text, /From your bag · Warm layer, Warm coat/);
    assert.doesNotMatch(text, /Consider packing|Rain shell|Light top|Keep your preferred pace/);
    assert.match(text, /slower pace/);
    assert.match(text, /Check step-free access/);
    assert.equal(requests.length, 1);
    assert.doesNotMatch(JSON.stringify(requests), /Warm|Rain shell|accessible|breaks|packed|Private/i);
    assert.deepEqual(await owner.json({ action: 'private' }), before);
    assert.equal((await owner.json({ action: 'load', tripId: trip.tripId })).trip.revision, trip.revision);
    await panel.getByRole('combobox', { name: 'Weather stop' }).selectOption({ index: 1 });
    await allow();
    await forecast.getByText(/Fetched 0 min ago/).waitFor();
    assert.match(await forecast.innerText(), /Consider packing · Warm layer, Warm coat/);
    assert.match(await forecast.innerText(), /Keep your preferred pace/);
    assert.doesNotMatch(await forecast.innerText(), /From your bag|step-free/);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.equal(requests.length, 2);
    assert.deepEqual(errors, []);
  });

  test(engine.name() + ' weather consent carries opted-in trip preferences through manual expiry and removes them on opt-out', async t => {
    const { page, panel, owner, trip, forecast, tap, allow, manual, requests, errors } =
      await forecastClient(t, engine, route => forecastResponse(route, undefined, 5, 10));
    const prefs = { restWindows: 'Private lunch', accessibility: 'Private ramp', familySuggestions: true, interests: 'Hidden topic' };
    await owner.json({ action: 'putPrivate', key: 'trip-' + trip.tripId, value: prefs, revision: null });
    await page.reload();
    await page.getByText('Weather & clothing', { exact: true }).tap();
    await manual(5.99, ['Warm layer', 'Use trip preferences', 'Children are traveling']);
    await allow();
    await forecast.getByText(/Manual entry takes priority/).waitFor();
    assert.doesNotMatch(await forecast.innerText(), /Private|children|From your bag/);
    const forget = forecast.getByRole('button', { name: 'Forget forecast' });
    await forget.focus();
    await page.clock.fastForward(40000);
    await panel.getByText('Last saved weather', { exact: true }).waitFor();
    const text = await forecast.innerText();
    assert.match(text, /Rest · Private lunch/);
    assert.match(text, /Access · Private ramp/);
    assert.match(text, /Bring a spare layer for children/);
    assert.match(text, /slower pace/);
    assert.match(text, /From your bag · Warm layer/);
    assert.match(text, /Consider packing · Warm coat/);
    assert.doesNotMatch(text, /Hidden topic|Light top/);
    assert.ok(await forget.evaluate(node => node === document.activeElement));
    await tap('Update weather');
    await page.getByRole('dialog').getByLabel('Use trip preferences').uncheck();
    await page.getByRole('button', { name: 'Save weather' }).tap();
    await forecast.getByText('Keep your preferred pace.', { exact: true }).waitFor();
    assert.doesNotMatch(await forecast.innerText(), /step-free|children|Private|Hidden topic/);
    assert.match(await forecast.innerText(), /From your bag · Warm layer/);
    assert.equal(requests.length, 1);
    assert.doesNotMatch(JSON.stringify(requests), /lunch|ramp|Hidden|children|Warm|accessibility|restWindows/i);
    assert.deepEqual(errors, []);
  });
}

test('weather consent translates forecast advice but keeps private preference text in the owner panel', async t => {
  const { owner, visitor, trip, page, panel, tap, manual, requests, errors } =
    await forecastClient(t, chromium, route => forecastResponse(route, undefined, 5, 10));
  await owner.json({ action: 'putPrivate', key: 'trip-' + trip.tripId,
    value: { restWindows: 'Quiet lunch', familySuggestions: true }, revision: null });
  await page.reload();
  await page.getByText('Weather & clothing', { exact: true }).tap();
  await manual(12, ['Warm layer', 'Use trip preferences', 'Children are traveling']);
  await page.locator('#language').selectOption('es');
  const forecast = panel.getByRole('region', { name: ownerMessages['Optional forecast'] });
  await tap(ownerMessages['Review forecast request']);
  await forecast.getByRole('checkbox', { name: ownerMessages['Allow one request to Open-Meteo'] }).check();
  assert.equal(requests.length, 0);
  await tap(ownerMessages['Get forecast']);
  await forecast.getByRole('button', { name: ownerMessages['Forget forecast'] }).waitFor();
  const text = await forecast.innerText();
  assert.ok(text.includes(plannerMessages['From your bag · '] + plannerMessages['Warm layer']));
  assert.ok(text.includes(plannerMessages['Consider packing · '] + plannerMessages['Warm coat']));
  assert.ok(text.includes(plannerMessages['Rest'] + ' · Quiet lunch'));
  assert.ok(text.includes(plannerMessages['Bring a spare layer for children.']));
  const shared = await visitor.send('/shared/api', { action: 'load' });
  assert.equal(shared.status, 200);
  assert.doesNotMatch(await shared.text(), /Quiet lunch|restWindows|familySuggestions|Warm layer|packed/);
  assert.equal(requests.length, 1);
  assert.doesNotMatch(JSON.stringify(requests), /Quiet|lunch|restWindows|familySuggestions|Warm|packed/);
  assert.deepEqual(errors, []);
});

test('weather consent cancellation aborts an outstanding request and ignores its response', async t => {
  const hold = Promise.withResolvers();
  const { forecast, tap, allow, requests, panel, errors } = await forecastClient(t, chromium, async route => {
    await hold.promise;
    await forecastResponse(route).catch(() => {});
  });
  await allow();
  await tap('Revoke consent');
  hold.resolve();
  await forecast.getByText(/Consent revoked/).waitFor();
  await panel.getByRole('combobox', { name: 'Weather stop' }).selectOption({ index: 1 });
  await forecast.getByRole('button', { name: 'Review forecast request' }).waitFor();
  assert.equal(requests.length, 1);
  assert.doesNotMatch(await forecast.innerText(), /Warm coat|Rain shell|Fetched/);
  assert.deepEqual(errors, []);
});

for (const engine of [chromium, webkit]) test(engine.name() + ' weather consent stays focused across manual expiry and resets on stop change', async t => {
  const { page, panel, forecast, requests, errors, tap, manual } = await forecastClient(t, engine, forecastResponse);
  await manual(5);
  await tap('Review forecast request');
  const check = forecast.getByRole('checkbox', { name: 'Allow one request to Open-Meteo' });
  const confirm = forecast.getByRole('button', { name: 'Get forecast' });
  await check.check();
  await confirm.focus();
  await page.clock.fastForward(61 * 60000);
  await panel.getByText('Last saved weather', { exact: true }).waitFor();
  assert.equal(await confirm.count(), 1);
  assert.equal(await confirm.evaluate(node => node === document.activeElement), true);
  assert.equal(await check.isChecked(), true);
  assert.equal(await confirm.isEnabled(), true);
  await panel.getByRole('combobox', { name: 'Weather stop' }).selectOption({ index: 1 });
  await forecast.getByRole('button', { name: 'Review forecast request' }).waitFor();
  assert.equal(await check.count(), 0);
  await tap('Review forecast request');
  assert.equal(await check.isChecked(), false);
  assert.equal(await confirm.isDisabled(), true);
  await tap('Cancel request');
  await forecast.getByRole('button', { name: 'Review forecast request' }).waitFor();
  assert.equal(requests.length, 0);
  assert.deepEqual(errors, []);
});

for (const engine of [chromium, webkit]) test(engine.name() + ' weather consent keeps keyboard focus on tab return and advice expiry', async t => {
  const { page, panel, forecast, requests, errors, allow, manual } = await forecastClient(t, engine, forecastResponse);
  const focused = control => control.evaluate(node => node === document.activeElement);
  const resume = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  const forget = forecast.getByRole('button', { name: 'Forget forecast' });
  const review = forecast.getByRole('button', { name: 'Review forecast request' });
  const title = forecast.getByRole('heading', { name: 'Optional forecast' });
  await manual(5.99);
  await allow();
  await forget.focus();
  const advice = await forecast.getByText(/Manual entry takes priority/).elementHandle();
  await resume();
  assert.ok(await focused(forget));
  assert.ok(await advice.evaluate(node => node.isConnected));
  await page.clock.fastForward(40000);
  await panel.getByText('Last saved weather', { exact: true }).waitFor();
  assert.match(await forecast.innerText(), /Warm coat/);
  assert.ok(await focused(forget));
  await page.clock.fastForward(60 * 60000);
  await forecast.getByText(/Forecast expired/).waitFor();
  assert.ok(await focused(title));
  await review.focus();
  await resume();
  assert.ok(await focused(review));
  const picker = panel.getByRole('combobox', { name: 'Weather stop' });
  await picker.focus();
  await page.clock.setSystemTime(new Date('2040-08-10T02:01:00Z'));
  await resume();
  await forecast.getByText(/No forecast for this hour/).waitFor();
  assert.ok(await focused(picker));
  assert.doesNotMatch(await forecast.innerText(), /Request another forecast/);
  assert.equal(requests.length, 1);
  assert.deepEqual(errors, []);
});

for (const engine of [chromium, webkit]) test(engine.name() + ' weather consent rejects an expired review without suggesting a provider retry', async t => {
  const { page, forecast, requests, errors, tap, manual } = await forecastClient(t, engine, forecastResponse);
  await tap('Review forecast request');
  await page.clock.fastForward(151 * 60000);
  await forecast.getByRole('checkbox', { name: 'Allow one request to Open-Meteo' }).check();
  await tap('Get forecast');
  await forecast.getByText(/No forecast for this hour/).waitFor();
  assert.doesNotMatch(await forecast.innerText(), /Forecast unavailable|Try again/);
  assert.match(await forecast.innerText(), /No request was sent/);
  assert.ok(await forecast.getByRole('heading').evaluate(node => node === document.activeElement));
  await manual();
  assert.equal(requests.length, 0);
  assert.deepEqual(errors, []);
});

test('weather consent expiry hides advice without polling and manual input recovers after a rate limit', async t => {
  let limited = false;
  const { page, forecast, allow, requests, errors, manual } = await forecastClient(t, chromium, route =>
    limited ? route.fulfill({ status: 429, headers: forecastHeaders, body: '' }) : forecastResponse(route));
  await allow();
  await forecast.getByText(/Warm coat/).waitFor();
  await page.clock.fastForward(61 * 60000);
  await forecast.getByText(/Forecast expired/).waitFor();
  assert.doesNotMatch(await forecast.innerText(), /Warm coat|Rain shell/);
  assert.equal(requests.length, 1);
  limited = true;
  await allow();
  await forecast.getByText(/request limit/).waitFor();
  await manual();
  assert.equal(requests.length, 2);
  assert.deepEqual(errors, []);
});

test('weather consent never sends or borrows a forecast without saved coordinates', async t => {
  const { panel, requests } = await forecastClient(t, chromium, route => route.abort(), true);
  assert.match(await panel.innerText(), /Add coordinates/);
  assert.doesNotMatch(await panel.innerText(), /time zone|Add a date/);
  assert.equal(await panel.getByRole('button', { name: 'Review forecast request' }).count(), 0);
  assert.equal(requests.length, 0);
});

test('weather consent is dropped on a stop switch and a failed second request preserves the saved manual entry', async t => {
  const delayed = Promise.withResolvers();
  let calls = 0;
  const { page, panel, forecast, allow, manual, requests, errors } = await forecastClient(t, chromium, async route => {
    if (++calls === 1) {
      await delayed.promise;
      await forecastResponse(route).catch(() => {});
    } else await route.fulfill({ status: 503, headers: forecastHeaders, body: 'Untrusted location' });
  });
  await allow();
  await panel.getByRole('button', { name: 'Revoke consent' }).waitFor();
  await panel.getByRole('combobox', { name: 'Weather stop' }).selectOption({ index: 1 });
  delayed.resolve();
  await manual();
  await allow();
  await forecast.getByText(/Forecast unavailable/).waitFor();
  assert.equal(requests.length, 2);
  assert.match(requests[0].url, /latitude=35\.68/);
  assert.match(requests[1].url, /latitude=36\.68/);
  assert.doesNotMatch(await forecast.innerText(), /Warm coat|Fetched|Untrusted/);
  assert.match(await panel.innerText(), /Fresh manual entry/);
  await page.reload();
  await page.getByText('Weather & clothing', { exact: true }).tap();
  await panel.getByRole('combobox', { name: 'Weather stop' }).selectOption({ index: 1 });
  await panel.getByText('Fresh manual entry', { exact: true }).waitFor();
  assert.equal(requests.length, 2);
  assert.deepEqual(errors, []);
});

test('weather consent shares a conservative cooldown across stop and language changes when CORS hides Retry-After', async t => {
  const { page, panel, forecast, allow, requests, manual } = await forecastClient(t, chromium, route =>
    route.fulfill({ status: 429, headers: { ...forecastHeaders, 'Retry-After': '600' }, body: '' }));
  await allow();
  await forecast.getByText(/request limit/).waitFor();
  await page.locator('#language').selectOption('es');
  await panel.getByText(/límite de consultas/).waitFor();
  await page.locator('#language').selectOption('en');
  await panel.getByRole('combobox', { name: 'Weather stop' }).selectOption({ index: 1 });
  await page.clock.fastForward(11 * 60000);
  await forecast.getByText(/request limit/).waitFor();
  assert.equal(await panel.getByRole('button', { name: 'Review forecast request' }).count(), 0);
  await manual();
  await page.clock.fastForward(5 * 60000);
  await panel.getByRole('button', { name: 'Review forecast request' }).waitFor();
  assert.equal(requests.length, 1);
});

test('weather consent honors a longer exposed retry interval without polling the provider', async t => {
  const { page, panel, forecast, allow, requests } = await forecastClient(t, chromium, route =>
    route.fulfill({ status: 429, headers: { ...forecastHeaders, 'Retry-After': '1200',
      'Access-Control-Expose-Headers': 'Retry-After' }, body: '' }));
  await allow();
  await forecast.getByText(/request limit/).waitFor();
  await page.clock.fastForward(16 * 60000);
  assert.equal(await panel.getByRole('button', { name: 'Review forecast request' }).count(), 0);
  await page.clock.fastForward(5 * 60000);
  await panel.getByRole('button', { name: 'Review forecast request' }).waitFor();
  assert.equal(requests.length, 1);
});

test('weather consent cannot retry after one minute when the browser cannot read the provider wait', async t => {
  const { page, panel, forecast, allow, requests } = await forecastClient(t, chromium, route =>
    route.fulfill({ status: 429, headers: { ...forecastHeaders, 'Retry-After': '600' }, body: '' }));
  await allow();
  await forecast.getByText(/request limit/).waitFor();
  await page.clock.fastForward(2 * 60000);
  assert.equal(await panel.getByRole('button', { name: 'Review forecast request' }).count(), 0);
  assert.equal(requests.length, 1);
});

for (const [engine, state, leave, nested] of [
  [chromium, 'pending', 'library', false], [webkit, 'fresh', 'library', false],
  [chromium, 'pending', 'library', true], [webkit, 'pending', 'language', true],
  [chromium, 'fresh', 'language', true], [webkit, 'fresh', 'library', true],
  [chromium, 'limited', 'library', true],
]) {
  test(engine.name() + ' weather consent releases a ' + state + ' forecast on ' + leave
    + ' navigation · nested ' + nested, async t => {
    const held = Promise.withResolvers();
    t.after(() => held.resolve());
    const { page, owner, trip, panel, forecast, allow, requests, errors } = await forecastClient(t, engine, async route => {
      if (state === 'pending') await held.promise;
      if (state === 'limited') return route.fulfill({ status: 429, headers: forecastHeaders, body: '' });
      await forecastResponse(route).catch(() => {});
    });
    const review = forecast.getByRole('button', { name: 'Review forecast request' });
    await review.waitFor();
    if (nested) {
      // A layout wrapper can be removed with its panel still attached.
      await panel.locator('summary').tap();
      await page.waitForFunction(() => !document.querySelector('#trip-weather .forecast-request button'));
      await panel.evaluate(node => {
        const wrapper = document.createElement('section');
        node.before(wrapper);
        wrapper.append(node);
      });
      await panel.locator('summary').tap();
      await review.waitFor();
    }
    const old = await forecast.elementHandle();
    await page.evaluate(() => {
      const request = window.fetch;
      window.fetch = (url, options) => {
        if (String(url).startsWith('https://api.open-meteo.com/')) window.forecastSignal = options.signal;
        return request(url, options);
      };
    });
    await allow();
    if (state === 'pending') await forecast.getByRole('button', { name: 'Revoke consent' }).waitFor();
    if (state === 'fresh') await forecast.getByText(/Fetched 0 min ago/).waitFor();
    if (state === 'limited') await forecast.getByText(/request limit/).waitFor();
    assert.equal(await page.evaluate(() => window.forecastSignal.aborted), false);
    if (leave === 'library') {
      await page.getByRole('button', { name: 'My trips', exact: true }).tap();
      await page.getByRole('button', { name: trip.title, exact: true }).waitFor();
    } else await page.locator('#language').selectOption('es');
    assert.equal(await old.evaluate(node => node.isConnected), false);
    if (state === 'pending') assert.equal(await page.evaluate(() => window.forecastSignal.reason), 'revoked');
    const cleared = () => old.evaluate(node => node.querySelector('[role=status]').textContent === ''
      && !node.querySelector('button, a, input'));
    assert.ok(await cleared(), 'The old panel must release consent, forecast and cooldown UI immediately');
    held.resolve();
    if (leave === 'library') {
      await page.getByRole('button', { name: trip.title, exact: true }).tap();
      await page.getByText('Weather & clothing', { exact: true }).tap();
    } else await page.locator('#language').selectOption('en');
    await page.clock.fastForward(61000);
    if (state === 'limited') await forecast.getByText(/request limit/).waitFor();
    else await review.waitFor();
    assert.ok(await cleared(), 'A detached timer or late response cannot refill the old panel');
    assert.doesNotMatch(await forecast.innerText(), /Fetched|Warm coat|Rain shell|Revoke consent/);
    assert.equal(requests.length, 1);
    assert.deepEqual((await owner.json({ action: 'load', tripId: trip.tripId })).trip, trip);
    assert.deepEqual(errors, []);
  });
}

for (const engine of [chromium, webkit]) {
  test(engine.name() + ' weather consent waits fifteen minutes for an exposed malformed Retry-After', async t => {
    const { page, forecast, allow, requests, errors } = await forecastClient(t, engine, route =>
      route.fulfill({ status: 429, headers: { ...forecastHeaders, 'Retry-After': '1.5',
        'Access-Control-Expose-Headers': 'Retry-After' }, body: '' }));
    await allow();
    await forecast.getByText(/request limit/).waitFor();
    const review = forecast.getByRole('button', { name: 'Review forecast request' });
    await page.clock.fastForward(14 * 60000);
    assert.equal(await review.count(), 0);
    await page.clock.fastForward(2 * 60000);
    await review.waitFor();
    assert.equal(requests.length, 1);
    assert.deepEqual(errors, []);
  });
}

test('the geographic map requests only visible tiles after explicit consent and drops the street layer on error or disconnect', { timeout: 25000 }, async t => {
  const assets = await buildClient(fileURLToPath(new URL('../../', import.meta.url)), { hosted: true });
  const { client, ownerUid } = await setup(t, assets);
  const owner = client();
  await owner.login(ownerUid);
  const { trip } = await owner.json({ action: 'save', trip: oceanRoute(), expectedRevision: null });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  // Keep all tile attempts inside the synthetic HTTPS route handlers.
  const page = await browser.newPage({ viewport: { width: 360, height: 790 }, hasTouch: true, serviceWorkers: 'block' });
  page.setDefaultTimeout(5200);
  await routeSession(page, owner);
  const pageHeaders = await owner.send('/planner/');
  assert.match(pageHeaders.headers.get('content-security-policy'), /connect-src 'self' https:\/\/tile\.openstreetmap\.org https:\/\/api\.open-meteo\.com\/v1\/forecast;/);
  await page.addInitScript(() => {
    const original = window.fetch;
    window.policies = [];
    window.fetch = (url, options) => {
      if (String(url).startsWith('https://tile.openstreetmap.org/')) {
        const { credentials, redirect, referrerPolicy, cache } = options;
        window.policies.push([credentials, redirect, referrerPolicy, cache ?? 'default']);
      }
      return original(url, options);
    };
  });
  const errors = [], requests = [];
  let fail = false, hold;
  page.on('pageerror', error => errors.push(error.name));
  await page.context().addCookies([{ url: 'https://tile.openstreetmap.org/', name: 'unrelated', value: 'test',
    sameSite: 'None', secure: true }]);
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 256;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#e5d7bc';
    ctx.fillRect(0, 0, 256, 256);
    return canvas.toDataURL().split(',')[1];
  });
  await page.route('https://tile.openstreetmap.org/**', async route => {
    const req = route.request();
    requests.push({ url: req.url(), method: req.method(), headers: await req.allHeaders() });
    if (hold) {
      hold.started.resolve();
      await hold.response.promise;
    }
    await route.fulfill({ status: fail ? 503 : 200, contentType: 'image/png',
      headers: { 'Access-Control-Allow-Origin': '*' }, body: Buffer.from(png, 'base64') }).catch(() => {});
  });
  await page.goto(origin + '/planner/#trip=' + trip.tripId);
  const tap = name => page.getByRole('button', { name, exact: true }).tap();
  await tap('Geographic map');
  await tap('Zoom in');
  await tap('Fit route');
  const dialog = page.getByRole('dialog', { name: 'Route map' });
  const consent = dialog.getByRole('checkbox', { name: 'Allow street tiles for this map' });
  const start = dialog.getByRole('button', { name: 'Load street map' });
  assert.ok(await start.isDisabled());
  assert.match(await dialog.innerText(), /IP address/);
  assert.equal(requests.length, 0);
  await consent.check();
  assert.equal(requests.length, 0);
  await start.tap();
  await dialog.getByText('Street map active.', { exact: true }).waitFor();
  const credit = dialog.getByRole('link', { name: '© OpenStreetMap contributors' });
  assert.equal(await credit.getAttribute('href'), 'https://www.openstreetmap.org/copyright');
  assert.ok(requests.length > 0 && requests.length <= 9);
  assert.equal(new Set(requests.map(req => req.url)).size, requests.length);
  for (const req of requests) {
    assert.match(req.url, /^https:\/\/tile\.openstreetmap\.org\/\d+\/\d+\/\d+\.png$/);
    assert.equal(req.method, 'GET');
    assert.equal(req.headers.referer, origin + '/');
    assert.equal(req.headers.authorization, undefined);
    assert.equal(req.headers.cookie, undefined);
    assert.ok(!JSON.stringify(req).includes(trip.tripId));
    assert.doesNotMatch(JSON.stringify(req), /Private crossing|Market|Pier|Private journal|Private address/);
  }
  const policies = await page.evaluate(() => window.policies);
  assert.equal(policies.length, requests.length);
  for (const policy of policies) assert.deepEqual(policy, ['omit', 'error', 'origin', 'default']);
  await tap('Turn off street map');
  const count = requests.length;
  await tap('Zoom out');
  assert.equal(await consent.isChecked(), false);
  assert.equal(requests.length, count);
  fail = true;
  await consent.check();
  await start.tap();
  await dialog.getByText(/Street map unavailable/).waitFor();
  assert.equal(await consent.isChecked(), false);
  fail = false;
  await tap('Fit route');
  await consent.check();
  await start.tap();
  await dialog.getByText('Street map active.', { exact: true }).waitFor();
  await dialog.getByLabel('Map day').selectOption(trip.days[1].dayId);
  const active = dialog.getByText('Street map active.', { exact: true });
  await active.waitFor();
  await tap('Zoom out');
  const canvas = dialog.locator('canvas');
  await canvas.press('ArrowRight');
  await active.waitFor();
  await tap('2 stops near marker 1');
  const center = await dialog.locator('.map-center').textContent();
  const width = await canvas.evaluate(node => node.width);
  const prior = requests.length;
  await page.setViewportSize({ width: 790, height: 360 });
  await page.waitForFunction(size => document.querySelector('.map-frame canvas').width !== size, width);
  await active.waitFor();
  assert.equal(await dialog.locator('.map-center').textContent(), center);
  assert.match(await dialog.locator('.map-status').textContent(), /^Zoom 14 /);
  assert.equal(await dialog.locator('.map-marker[aria-pressed=true]').count(), 1);
  assert.equal(await dialog.locator('.map-picked button:focus').count(), 1);
  assert.ok(requests.length > prior);
  for (const req of requests.slice(prior)) assert.ok(new URL(req.url).pathname.startsWith('/14/'));
  await page.context().setOffline(true);
  await dialog.getByText(/Street map disconnected/).waitFor();
  assert.equal(await consent.isChecked(), false);
  const last = requests.length;
  await tap('2 stops near marker 1');
  await tap('Schematic map');
  await page.context().setOffline(false);
  await page.locator('#day-map').waitFor();
  await tap('Geographic map');
  assert.equal(await consent.isChecked(), false);
  assert.equal(requests.length, last);
  await dialog.getByLabel('Map day').selectOption(trip.days[2].dayId);
  await consent.check();
  assert.ok(await start.isDisabled());
  await dialog.getByLabel('Map day').selectOption(trip.days[0].dayId);
  hold = { started: Promise.withResolvers(), response: Promise.withResolvers() };
  await start.tap();
  await hold.started.promise;
  await page.keyboard.press('Escape');
  const closed = requests.length;
  assert.ok(closed <= last + 2);
  hold.response.resolve();
  await tap('Geographic map');
  assert.ok(!(await consent.isChecked()));
  await tap('Zoom out');
  await dialog.getByText(/Natural Earth/).waitFor();
  assert.equal(requests.length, closed);
  assert.deepEqual(errors, []);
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
  const history = await (await shared(editor, { action: 'history', scope, input: { topic: 'itinerary', before: null } })).json();
  const committed = history.entries.filter(row => row.revision === latest.revision);
  assert.equal(committed.length, 1);
  assert.equal(committed[0].author, 'editor');
  assert.deepEqual(committed[0].changes.filter(item => item.operation === 'completed').map(item => item.count), [2]);
  assert.doesNotMatch(JSON.stringify(history), /Private expense|Seaside|Private reminder/);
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
  const waiting = 'You can record more visits once the sent visits are confirmed. Reconnect and choose Sync now.';
  const spanish = 'Podrás registrar más visitas cuando se confirmen las enviadas. Vuelve a conectarte y elige Sincronizar ahora.';
  const stop = page.locator('article').filter({ has: page.getByRole('heading', { name: 'Pier', exact: true }) });
  const complete = stop.getByRole('button', { name: 'Complete Pier' });
  // A failed access check has not sent the batch. Keep the next stop editable.
  await page.getByRole('button', { name: 'Sync now' }).tap();
  await page.getByText(/could not confirm/).waitFor();
  assert.equal((await read()).sealed, false);
  assert.ok(await complete.isEnabled());
  assert.equal(await page.getByText(waiting, { exact: true }).count(), 0);
  await page.reload();
  await complete.waitFor();
  assert.deepEqual((await read()).pending, queued.pending);
  assert.equal(await page.getByText(waiting, { exact: true }).count(), 0);
  proxy.disconnected = false;
  proxy.dropFirstApply = true;
  await page.getByRole('button', { name: 'Sync now' }).tap();
  await page.getByText(/could not confirm/).waitFor();
  assert.deepEqual((await read()).pending, queued.pending);
  assert.equal((await read()).sealed, true);
  assert.equal((await load()).revision, trip.revision + 1);
  assert.ok(await stop.getByText(waiting, { exact: true }).isVisible());
  assert.equal(await page.getByText(waiting, { exact: true }).count(), 1);
  assert.equal(await stop.locator('button, input').count(), 0);
  await page.locator('#language').selectOption('es');
  await stop.getByText(spanish, { exact: true }).waitFor();
  await page.reload();
  await stop.getByText(spanish, { exact: true }).waitFor();
  assert.equal(await stop.locator('button, input').count(), 0);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.locator('#language').selectOption('en');
  await page.getByText('Waiting to sync', { exact: true }).waitFor();
  assert.ok(await stop.getByText(waiting, { exact: true }).isVisible());
  assert.deepEqual((await read()).pending, queued.pending);
  proxy.disconnected = false;
  await page.getByRole('button', { name: 'Sync now' }).tap();
  // The reader may wait for up to 8 seconds for access and 20 more
  // for the original write. Keep one tap and the exact receipt checks.
  try {
    await page.getByText('Visits confirmed', { exact: true }).waitFor({ timeout: 30000 });
  } catch (error) {
    const saved = await read();
    const status = await page.locator('#message').innerText();
    throw new Error('Receipt status ' + status + ', sealed ' + Boolean(saved?.sealed)
      + ', pending ' + Boolean(saved?.pending), { cause: error });
  }
  assert.equal((await read()).pending, null);
  assert.equal((await read()).sealed, false);
  assert.equal(await page.getByText(waiting, { exact: true }).count(), 0);
  assert.ok(await complete.isEnabled());
  const current = await load();
  assert.equal(current.revision, trip.revision + 1);
  assert.equal(current.visitFacts.length, 1);
  assert.equal(current.visitFacts[0].visitId, trip.days[0].visits[0].visitId);
  assert.deepEqual(redactedRecap(current), { confirmedVisits: 1, distinctPlaces: 1, visitDays: 1 });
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

async function queuedDevice(t, now) {
  const proxy = {};
  const fixture = await deviceCase(t, proxy);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 700 } });
  if (now) await page.clock.setFixedTime(new Date(now));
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
  } else {
    await page.getByRole('button', { name: 'Remove saved days' }).click();
    await page.getByRole('button', { name: 'Confirm removal' }).click();
    await page.getByText('Saved days removed', { exact: true }).waitFor();
    assert.equal(await read(), null);
  }
  assert.equal((await editor.send('/shared/api', { action: 'load' })).status, 200);
  if (reason === 'switch') page.once('dialog', prompt => prompt.accept());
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
  return member({ action: 'update', email, role, expectedVersion: version,
    permissions: { spending, reservations: false, ...(spending && { spendingVersion: 2 }) } });
}

test('sealed receipt fallback after a permission edit releases both days without another submission', async t => {
  const device = await queuedDevice(t);
  const { page, proxy, read, editor, saved, guest, advance, load } = device;
  proxy.dropFirstApply = true;
  await page.getByRole('button', { name: 'Sync now' }).click();
  await page.getByText(/could not confirm/).waitFor();
  const committed = await load();
  assert.equal(committed.visitFacts.length, 1);
  assert.equal((await read()).sealed, true);
  proxy.disconnected = false;
  await editDeviceGrant(device, 'editor', true);
  await page.getByRole('button', { name: 'Sync now' }).click();
  await page.getByText(/Permissions changed. Sign in/).waitFor();
  advance();
  await editor.login(guest);
  const writes = [];
  page.on('request', req => {
    if (req.url().endsWith('/shared/api') && req.postDataJSON()?.action === 'apply') writes.push('apply');
  });
  await page.goto(proxy.origin + '/shared/saved.html');
  await page.getByText(/Visits confirmed|Nothing was resubmitted/).first().waitFor();
  const fresh = await read();
  assert.equal(fresh.pending, null);
  assert.equal(fresh.sealed, false);
  assert.equal(fresh.conflict, false);
  assert.notEqual(fresh.snapshot.scope, saved.snapshot.scope);
  assert.ok(await page.getByRole('button', { name: 'Complete Seaside' }).isEnabled());
  assert.deepEqual(writes, []);
  assert.deepEqual(await load(), committed);
});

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
  const device = await queuedDevice(t, '2039-01-11T08:00Z');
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
  const card = page.locator('#mobile-today');
  const prompt = cause === 'permissions' ? 'Visits queued. Sign in to sync.' : 'Visits queued. Open the saved trip to sync.';
  await card.getByRole('status').waitFor();
  await page.getByRole('button', { name: 'Complete Seaside' }).waitFor();
  assert.equal(await card.getByRole('status').innerText(), prompt);
  if (cause === 'permissions') {
    assert.match(await page.locator('#message').innerText(), /Permissions changed. Sign in again/);
    assert.doesNotMatch(await page.locator('body').innerText(), /select this trip|Open the saved trip to sync/);
    await page.getByRole('link', { name: 'Sign in to sync' }).waitFor();
  }
  await page.locator('#language').selectOption('es');
  assert.equal(await card.getByRole('status').innerText(), sharedMessages[prompt]);
  await page.locator('#language').selectOption('en');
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

async function todayCase(t, proxy, firstMode = 'walking') {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const { client, ownerUid, guest, outsider, advance } = await setup(t, await buildClient(root, { hosted: true }), proxy);
  const owner = client(), editor = client(), viewer = client();
  await owner.login(ownerUid);
  let trip = createTrip({ title: 'Town break', startDate: '2030-03-01', endDate: '2030-03-02', currency: 'EUR' });
  const { dayId, date } = trip.days[0];
  for (const [index, name] of ['Plaza', 'Quay', 'Tower'].entries()) {
    trip = addVisit(trip, dayId, { name, location: index === 2 ? '' : 'Road ' + index, timeZone: 'Europe/Paris',
      time: '0' + (7 + index) + ':00', durationMinutes: 10, mode: index === 0 ? firstMode : 'walking', note: 'Owner note' });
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
    input: { action: 'invite', role, email: address(uid),
      permissions: { spending, reservations: false, ...(spending && { spendingVersion: 2 }) } } });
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

for (const [engine, timezoneId, instant] of [
  [chromium, 'Pacific/Honolulu', '2030-03-01T08:00Z'],
  [webkit, 'Pacific/Kiritimati', '2030-03-01T14:00Z'],
]) test('Today keeps the first visit clock in the shared and saved itinerary on ' + timezoneId, async t => {
  const proxy = {};
  const { owner, editor, load } = await todayCase(t, proxy);
  const original = await load();
  const [first, second] = original.days[0].visits;
  let trip = editVisit(original, second.visitId, { timeZone: '' });
  trip = confirmVisit(trip, first.visitId, { actualDate: trip.startDate });
  await owner.json({ action: 'save', trip, expectedRevision: original.revision });
  const view = await (await editor.send('/shared/api', { action: 'load' })).json();
  assert.equal(view.trip.days[0].visits[1].zone, 'Europe/Paris');
  assert.doesNotMatch(JSON.stringify(view), /Private origin|Owner note|07:15/);
  const browser = await engine.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 730 }, timezoneId });
  page.setDefaultTimeout(6000);
  await page.clock.setFixedTime(new Date(instant));
  await page.goto(proxy.origin + '/shared/');
  const card = page.locator('#mobile-today');
  const check = async () => {
    await card.getByRole('heading', { name: 'Quay' }).waitFor();
    assert.match(await card.innerText(), /Europe\/Paris/);
    assert.ok(await card.getByRole('button', { name: 'Mark visited' }).isEnabled());
  };
  await check();
  await page.getByText('Keep days on this device', { exact: true }).click();
  await page.getByRole('checkbox', { name: /^Day 1 ·/ }).check();
  await page.getByRole('button', { name: 'Save selected days' }).click();
  await page.getByRole('link', { name: 'Open saved days' }).waitFor();
  proxy.disconnected = true;
  await page.goto(proxy.origin + '/');
  // A dropped socket can leave the browser online. Let the reader finish
  // its eight-second access check before timing the stop assertions.
  await page.locator('#reader #mobile-today').waitFor({ timeout: 12000 });
  await check();
  assert.equal((await load()).visitFacts.length, 1);
});

for (const result of ['conflict', 'invalid', 'response lost']) {
  test('Today handles a hosted planner visit save · ' + result, async t => {
    const { owner, tripId, load } = await todayCase(t);
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 320, height: 720 }, hasTouch: true });
    page.setDefaultTimeout(6000);
    await page.clock.setFixedTime(new Date('2030-03-01T06:40Z'));
    await routeSession(page, owner, data => data?.action === 'save' && result === 'response lost');
    await page.goto(origin + '/planner/#trip=' + tripId);
    const card = page.locator('#mobile-today');
    await card.getByRole('heading', { name: 'Plaza' }).waitFor();
    if (result === 'conflict') {
      const trip = await load();
      await owner.json({ action: 'save', trip: updateTrip(trip, { title: 'Another title' }), expectedRevision: trip.revision });
    }
    if (result === 'invalid') {
      await page.route(origin + '/planner/api', route => route.request().postDataJSON().action === 'save'
        ? route.fulfill({ status: 422, json: {} }) : route.fallback(), { times: 1 });
    }
    const mark = card.locator('#today-done');
    await mark.tap();
    const alert = card.getByRole('alert');
    await alert.waitFor();
    assert.equal(await mark.isEnabled(), false);
    const message = result === 'conflict' ? 'This trip changed elsewhere. Reopen the trip and try again.'
      : result === 'invalid' ? 'The planner could not accept this change. Check the details and try again.'
      : 'Visit not confirmed. Reopen the trip to check before trying again.';
    assert.equal(await alert.innerText(), message);
    assert.equal((await load()).visitFacts?.length ?? 0, result === 'response lost' ? 1 : 0);
    const reload = card.getByRole('button', { name: 'Reload trip' });
    await reload.tap();
    await reload.waitFor({ state: 'hidden' });
    if (result !== 'response lost') {
      await card.getByRole('heading', { name: 'Plaza' }).waitFor();
      if (result === 'conflict') await page.getByRole('heading', { name: 'Another title', level: 1 }).waitFor();
      await mark.tap();
    }
    await card.getByRole('heading', { name: 'Quay' }).waitFor();
    assert.equal((await load()).visitFacts.length, 1);
  });
}

test('Today respects booking and spending grants while the owner, viewer and editor follow three stops', async t => {
  const { owner, editor, viewer, tripId, load } = await todayCase(t);
  const initial = await load();
  const { dayId, date } = initial.days[0];
  const payerId = initial.participants[0].id;
  const { expenseId } = initial.expenses[0];
  const item = initial.reservations[0];
  const linked = saveReservation(initial, { ...item, paymentIds: [expenseId] });
  const refunded = recordRefund(linked, item.reservationId, { expenseId, date, amountMinor: 170 });
  const pending = previewCharge(refunded, { expenseId: randomUUID(),
    entry: { entryId: randomUUID(), kind: 'authorization', currency: 'EUR', date,
      subtotalMinor: 2490, tipMinor: 0, rate: '1', rateDate: '' },
    payment: { dayId, description: 'Private hold', payerId, budgetOwnerId: payerId } });
  const held = approveCharge(refunded, pending, { confirmed: true });
  await owner.json({ action: 'save', trip: held, expectedRevision: initial.revision });
  const saved = await load();
  assert.equal(saved.reservations[0].refunds[0].amountMinor, 170);
  assert.equal(saved.reconciliation[0].pending.description, 'Private hold');
  assert.deepEqual(saved.expenses, initial.expenses);
  assert.equal(ledgerSummary(saved).spentMinor, 715 + 909 - 170);
  const spending = await (await viewer.send('/shared/api', { action: 'load' })).json();
  assert.deepEqual(spending.trip.expenses.map(row => row.amountMinor), [715, 909]);
  assert.doesNotMatch(JSON.stringify(spending), /Private hold|reconciliation|refunds|subtotalMinor/);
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
  for (const panel of [full.card, readOnly.card]) {
    assert.doesNotMatch(await panel.innerText(), /5\.45|24\.90|Private hold/);
  }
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
      // No reservation access. Only the 20 minutes of travel may be inferred.
      assert.match(await guest.card.innerText(), /Itinerary departure estimate · 07:40/);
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

test('Today shows a completed trip with unfinished stops in the planner, shared views and saved reader', async t => {
  const proxy = {};
  const { owner, editor, viewer, tripId, load } = await todayCase(t, proxy);
  const initial = await load();
  const planning = { stage: 'Completed', notes: 'Private notes', timeWindow: 'Private window', archived: false };
  const trip = updateTrip(initial, { planning });
  await owner.json({ action: 'save', trip, expectedRevision: initial.revision });
  await owner.json({ action: 'select', tripId });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 720 }, hasTouch: true });
  page.setDefaultTimeout(6500);
  await page.clock.setFixedTime(new Date('2030-03-01T06:40Z'));
  const card = page.locator('#mobile-today');
  async function check() {
    assert.equal(await card.getByRole('status').innerText(), 'This trip is complete.');
    assert.equal(await card.getByRole('button').count(), 0);
  }
  proxy.identity = owner;
  await page.goto(proxy.origin + '/planner/#trip=' + tripId);
  await check();
  for (const identity of [owner, viewer, editor]) {
    proxy.identity = identity;
    const view = await (await identity.send('/shared/api', { action: 'load' })).json();
    assert.equal(view.trip.revision, initial.revision + 1);
    assert.doesNotMatch(JSON.stringify(view.trip), /planning|Private notes|Private window/);
    await page.goto(proxy.origin + '/shared/');
    await check();
  }
  await page.getByText('Keep days on this device', { exact: true }).tap();
  await page.getByRole('checkbox', { name: /^Day 1 ·/ }).check();
  await page.getByRole('button', { name: 'Save selected days' }).tap();
  await page.getByRole('link', { name: 'Open saved days' }).waitFor();
  proxy.disconnected = true;
  await page.goto(proxy.origin + '/');
  await page.locator('#reader #mobile-today').waitFor({ timeout: 12000 });
  await check();
  await page.locator('#language').selectOption('es');
  await card.getByText(sharedMessages['This trip is complete.'], { exact: true }).waitFor();
  assert.deepEqual((await load()).visitFacts ?? [], []);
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
  assert.match(await card.innerText(), /Itinerary departure estimate · 07:40/);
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

test('Today identifies an omitted date in the saved reader in both languages', async t => {
  const proxy = {};
  await deviceCase(t, proxy);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 720 }, hasTouch: true });
  page.setDefaultTimeout(6500);
  await page.clock.setFixedTime(new Date('2039-01-09T12:00Z'));
  await page.goto(proxy.origin + '/shared/');
  const card = page.locator('#mobile-today');
  const status = card.getByRole('status');
  await card.getByText('No stops scheduled for today.', { exact: true }).waitFor();
  await page.clock.setFixedTime(new Date('2039-01-10T12:00Z'));
  await card.dispatchEvent('minute');
  await card.getByRole('heading', { name: 'Seaside' }).waitFor();
  await page.getByText('Keep days on this device', { exact: true }).tap();
  await page.getByRole('checkbox', { name: /^Day 2 ·/ }).check();
  await page.getByRole('button', { name: 'Save selected days' }).tap();
  await page.getByRole('link', { name: 'Open saved days' }).waitFor();
  proxy.disconnected = true;
  await page.goto(proxy.origin + '/shared/saved.html');
  const message = 'This copy doesn’t include today. Open the live trip to check for stops.';
  assert.equal(await status.innerText(), message);
  await page.locator('#language').selectOption('es');
  assert.equal(await status.innerText(), sharedMessages[message]);
  assert.doesNotMatch(await page.locator('body').innerText(), /Seaside|Third day secret/);
  assert.equal(await card.getByRole('button').count(), 0);
  assert.ok(await card.evaluate(node => node.scrollWidth <= node.clientWidth));
  await page.clock.setFixedTime(new Date('2039-01-11T08:00Z'));
  await card.dispatchEvent('minute');
  await card.getByRole('heading', { name: 'Pier' }).waitFor();
  assert.equal(await status.innerText(), sharedMessages['Next stop']);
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
  assert.equal(await card.getByRole('status').innerText(), sharedMessages['Visits queued. Sign in to sync.']);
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

test('one planner revision privately groups only the traveler links it actually cleared', async t => {
  const { client, ownerUid, guest, outsider, advance } = await setup(t);
  const owner = client(), visitor = client();
  await owner.login(ownerUid);
  const { trip } = await owner.json({ action: 'save', expectedRevision: null,
    trip: createTrip({ title: 'Weekend', participants: ['First', 'Second', 'Third'] }) });
  const { tripId } = trip;
  const manage = input => owner.json({ action: 'invitations', tripId, input });
  for (const [index, identity] of [guest, outsider].entries()) {
    const email = address(identity);
    const listing = await manage({ action: 'invite', email, role: 'viewer' });
    const member = listing.members.find(row => row.email === email);
    await manage({ action: 'link', email, participantId: trip.participants[index].id,
      expectedVersion: member.version, expectedRosterVersion: listing.rosterVersion });
  }
  advance();
  await visitor.login(guest);
  await visitor.json({ action: 'select', tripId });
  const { scope } = await (await visitor.send('/shared/api', { action: 'load' })).json();
  const renamed = updateTrip(trip, { title: 'Day trip', participants: ['A', 'B', 'C'] });
  const request = { action: 'save', trip: renamed, expectedRevision: trip.revision };
  const saved = (await owner.json(request)).trip;
  assert.equal((await owner.api(request)).status, 409);
  const roster = await manage({ action: 'list' });
  assert.deepEqual(roster.members.map(row => row.participantId), [null, null]);
  const input = { topic: 'all', before: null };
  const history = await owner.json({ action: 'history', tripId, input });
  const rows = history.entries.filter(entry => entry.revision === saved.revision);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].changes, [
    { item: 'trip', operation: 'edited' }, { item: 'details', operation: 'edited' },
    { item: 'access', operation: 'unlinked', count: 2 },
  ]);
  assert.doesNotMatch(JSON.stringify(history), /First|Second|Third|@|participantId|travelerId/);
  const visible = await (await visitor.send('/shared/api', { action: 'history', scope, input })).json();
  assert.deepEqual(visible.entries[0].changes, [{ item: 'trip', operation: 'edited' }]);
  assert.doesNotMatch(JSON.stringify(visible), /access|unlinked|details|private/);
});

for (const outcome of ['applied', 'conflict', 'interrupted', 'day change']) {
  test('destination poll preserves the decision after ' + outcome, async t => {
    const assets = await buildClient(fileURLToPath(new URL('../../', import.meta.url)), { hosted: true });
    const { client, ownerUid } = await setup(t, assets);
    const owner = client();
    assert.equal((await owner.login(ownerUid)).status, 204);
    const original = await guestTrip(owner, 'Two days');
    const { tripId } = original;
    const poll = input => owner.json({ action: 'poll', tripId, input });
    const label = 'Portland, Oregon';
    const { poll: { id } } = await poll({ op: 'open', kind: 'destination', previous: null,
      key: crypto.randomUUID(), confirmed: true, expectedRevision: original.revision, labels: [label, 'Paris'] });
    await poll({ op: 'vote', id, choice: 0, version: 0 });
    await poll({ op: 'close', id });
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage();
    const click = name => page.getByRole('button', { name, exact: true }).click();
    const load = async () => (await owner.json({ action: 'load', tripId })).trip;
    page.setDefaultTimeout(5000);
    await routeSession(page, owner);
    await page.goto(origin + '/planner/#trip=' + tripId);
    await click('Group poll');
    await click('Review outcome');
    if (outcome === 'applied') {
      await click('Apply to trip');
      await page.getByText('Applied in revision 2.', { exact: true }).waitFor();
      const expected = [...original.destinations, label];
      assert.deepEqual((await load()).destinations, expected);
      await click('Edit trip');
      await page.getByLabel('Trip name').fill('Updated name');
      await click('Save changes');
      await page.getByRole('heading', { level: 1, name: 'Updated name' }).waitFor();
      assert.deepEqual((await load()).destinations, expected);
      return;
    }
    const started = Promise.withResolvers(), release = Promise.withResolvers();
    t.after(() => release.resolve());
    await page.route('**/*', async route => {
      const body = route.request().method() === 'POST' && route.request().postDataJSON();
      if (body?.action !== 'poll' || body.input.op !== 'apply') return route.fallback();
      started.resolve();
      await release.promise;
      if (outcome === 'interrupted') return route.abort();
      return route.fulfill({ status: 409, json: {} });
    });
    await click('Apply to trip');
    await started.promise;
    await page.locator('select[name=day]').selectOption('1');
    if (outcome === 'day change') {
      release.resolve();
      await page.locator('#group-poll [role=alert]').filter({ hasText: /poll or trip changed/ }).waitFor();
      assert.equal(await page.locator('select[name=day]').inputValue(), '1');
      assert.ok(await page.locator('#earlier-save').isHidden());
      assert.deepEqual(await load(), original);
      return;
    }
    await click('My trips');
    await page.locator('#workspace #group-poll').waitFor({ state: 'detached' });
    release.resolve();
    await page.locator('#earlier-save').waitFor();
    assert.equal(await page.locator('#group-poll').count(), 0);
    assert.deepEqual(await load(), original);
  });
}

for (const engine of [chromium, webkit]) {
  test('group poll on mobile ' + engine.name() + ' keeps public choices separate, counts changed votes and needs final approval', async t => {
    const assets = await buildClient(fileURLToPath(new URL('../../', import.meta.url)), { hosted: true });
    const { client, ownerUid, guest, advance } = await setup(t, assets);
    const owner = client(), traveler = client();
    await owner.login(ownerUid);
    const original = await guestTrip(owner, 'Two days');
    const { tripId } = original;
    const invite = input => owner.json({ action: 'invitations', tripId, input });
    await invite({ action: 'invite', email: address(guest), role: 'viewer' });
    advance();
    assert.equal((await traveler.login(guest)).status, 204);
    await traveler.json({ action: 'select', tripId });
    const browser = await engine.launch();
    t.after(() => browser.close());
    // WebKit workers can bypass the test's synthetic per-role session
    // bridge. Real workers run separately against the loopback host.
    const phone = () => browser.newPage({ hasTouch: true, viewport: { width: 320, height: 740 },
      ...(engine === webkit && { serviceWorkers: 'block' }) });
    const planner = await phone(), shared = await phone();
    const errors = [];
    for (const page of [planner, shared]) {
      page.setDefaultTimeout(5000);
      page.on('pageerror', error => errors.push(error.name));
    }
    await routeSession(planner, owner);
    await routeSession(shared, traveler);
    await planner.goto(origin + '/planner/#trip=' + tripId);
    const tap = (page, name) => page.getByRole('button', { name, exact: true }).tap();
    const open = label => planner.getByLabel(label, { exact: true });
    const load = async () => (await owner.json({ action: 'load', tripId })).trip;
    await tap(planner, 'Group poll');
    await tap(planner, 'New poll');
    await planner.getByRole('combobox', { name: 'Poll topic', exact: true }).selectOption('activity');
    await open('Option 1').fill('Gallery');
    await open('Option 2').fill('Café walk');
    await planner.locator('#language').selectOption('es');
    assert.equal(await open(sharedMessages['Option {0}'].replace('{0}', '2')).inputValue(), 'Café walk');
    await planner.locator('#language').selectOption('en');
    await open('These choices are safe to share with everyone on this trip.').check();
    await tap(planner, 'Open poll');
    await planner.getByRole('radio', { name: 'Gallery', exact: true }).waitFor();
    await shared.goto(origin + '/shared/');
    await tap(shared, 'Group poll');
    const poll = shared.locator('#group-poll');
    await poll.getByRole('radio', { name: 'Gallery', exact: true }).check();
    assert.equal(await poll.getByRole('button', { name: /Open poll|Close poll|Review outcome/ }).count(), 0);
    await shared.locator('#language').selectOption('es');
    assert.ok(await poll.getByRole('radio', { name: 'Gallery', exact: true }).isChecked());
    await tap(shared, sharedMessages['Save vote']);
    await poll.getByText(sharedMessages['Vote saved.'], { exact: true }).waitFor();
    await poll.getByRole('radio', { name: 'Café walk', exact: true }).check();
    await tap(shared, sharedMessages['Change vote']);
    await poll.getByText(sharedMessages['Your vote · {0}'].replace('{0}', 'Café walk'), { exact: true }).waitFor();
    assert.doesNotMatch(await poll.innerText(), /Private|Sensitive|Ferry ticket|amount|@/);
    for (const page of [planner, shared]) {
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
    await tap(planner, 'Refresh poll');
    await planner.getByText('Leading · Café walk', { exact: true }).waitFor();
    await planner.getByRole('radio', { name: 'Gallery', exact: true }).check();
    await tap(planner, 'Save vote');
    await planner.getByText('Tie · Gallery, Café walk', { exact: true }).waitFor();
    await planner.getByRole('radio', { name: 'Café walk', exact: true }).check();
    await tap(planner, 'Change vote');
    await planner.getByText('Leading · Café walk', { exact: true }).waitFor();
    await tap(planner, 'Close poll');
    await planner.getByText('Winner · Café walk', { exact: true }).waitFor();
    await tap(shared, sharedMessages['Refresh poll']);
    await poll.getByText(sharedMessages['Winner · {0}'].replace('{0}', 'Café walk')).waitFor();
    assert.equal(await poll.getByRole('radio').count(), 0);
    await planner.getByRole('combobox', { name: 'Add to day', exact: true }).selectOption(original.days[1].dayId);
    await tap(planner, 'Review outcome');
    await tap(planner, 'Cancel');
    assert.deepEqual(await load(), original);
    await planner.getByRole('combobox', { name: 'Add to day', exact: true }).selectOption(original.days[1].dayId);
    await tap(planner, 'Review outcome');
    await planner.getByRole('button', { name: 'Apply to trip' }).press('Enter');
    await shared.locator('#plan').getByText('Café walk', { exact: true }).waitFor();
    const ownerPanel = planner.locator('#group-poll');
    await ownerPanel.getByText('Applied in revision 2.', { exact: true }).waitFor({ timeout: 3000 });
    assert.ok(await ownerPanel.locator('#poll-title').evaluate(node => node === document.activeElement));
    assert.equal(await ownerPanel.getByRole('button', { name: 'Apply to trip' }).count(), 0);
    const saved = await load();
    assert.equal(saved.revision, original.revision + 1);
    assert.deepEqual(saved.days[1].visits.map(row => row.name), ['Café walk']);
    assert.deepEqual(saved.reservations, original.reservations);
    assert.deepEqual(saved.expenses, original.expenses);
    await planner.reload();
    await tap(planner, 'Group poll');
    await planner.getByText('Applied in revision 2.', { exact: true }).waitFor();
    assert.equal(await planner.getByRole('button', { name: 'Apply to trip' }).count(), 0);
    await invite({ action: 'revoke', email: address(guest) });
    await shared.getByText(sharedMessages['Access ended'], { exact: true }).waitFor();
    assert.equal(await shared.locator('#group-poll').count(), 0);
    assert.deepEqual(errors, []);
  });
}

for (const [role, change, names] of [
  ['owner', 'a reorder that reuses IDs', ['One', 'Three', 'Two']],
  ['editor', 'a rename with the same ID', ['One', 'New label', 'Three']],
  ['editor', 'a rename during review', ['One', 'Updated', 'Three']],
  ['editor', 'a second masked name', ['One', address('replacement'), 'Three']],
  ['linked editor', 'a new traveler', ['One', 'Two', 'Three', 'Four']],
  ['owner', 'reordered IDs with a protected budget', ['One', 'Three', 'Two']],
]) {
  test('a stale payment clears all assignments for the ' + role + ' after ' + change, { timeout: 30000 }, async t => {
    const { client, ownerUid, guest, advance } = await setup(t);
    const owner = client(), visitor = client();
    await owner.login(ownerUid);
    const masked = change === 'a second masked name';
    const original = createTrip({ title: 'Evening walk', currency: 'EUR',
      participants: ['One', masked ? address('original') : 'Two', 'Three'],
      startDate: '2034-05-06', endDate: '2034-05-07' });
    const protectedOrder = change === 'reordered IDs with a protected budget';
    if (protectedOrder) original.participants[0].budgetMinor = 2000;
    const { trip } = await owner.json({ action: 'save', expectedRevision: null, trip: original });
    const { tripId, participants } = trip;
    const [first, second, third] = participants;
    const session = role === 'owner' ? owner : visitor;
    if (session === visitor) {
      const email = address(guest);
      const manage = input => owner.json({ action: 'invitations', tripId, input });
      const grant = await manage({ action: 'invite', role: 'editor', email,
        permissions: { spending: true, reservations: false, spendingVersion: 2 } });
      if (role === 'linked editor') {
        await manage({ action: 'link', email, expectedVersion: grant.members[0].version,
          expectedRosterVersion: grant.rosterVersion, participantId: first.id });
      }
      advance();
      await visitor.login(guest);
    }
    await session.json({ action: 'select', tripId });
    const load = async () => (await session.send('/shared/api', { action: 'load' })).json();
    const before = await load();
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 360, height: 740 } });
    page.setDefaultTimeout(7000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.name));
    await routeSession(page, session);
    const delayed = change === 'a rename during review';
    const received = Promise.withResolvers(), reply = Promise.withResolvers();
    if (delayed) {
      await page.route('**/shared/api', async route => {
        const data = route.request().postDataJSON();
        if (data?.action !== 'reviewExpense') return route.fallback();
        const response = await session.send('/shared/api', data);
        received.resolve(response.status);
        await reply.promise;
        await route.fulfill({ status: response.status, json: await response.json() });
      });
    }
    await page.goto(origin + '/shared/');
    const press = name => page.getByRole('button', { name, exact: true }).click();
    const field = key => page.locator('#draft [name="' + key + '"]');
    await press('Add expense for day 1');
    if (role === 'linked editor') assert.equal(await field('payerId').inputValue(), first.id);
    await field('description').fill('Market');
    await field('amount').fill('12.34');
    await field('payerId').selectOption(second.id);
    await field('split').selectOption('exact');
    await field('exact-' + second.id).fill('4.34');
    await field('exact-' + third.id).fill('8');
    await field('split').selectOption('equal');
    for (const { id } of [second, third]) await field('equal-' + id).check();
    await field('benefits-' + second.id).check();
    await field('reimburse').check();
    if (role === 'editor') {
      await field('split').selectOption('exact');
      await press('Review expense');
      if (delayed) assert.equal(await received.promise, 200);
      else await page.getByRole('button', { name: 'Save expense' }).waitFor();
    }
    const changed = updateTrip(trip, { participants: names });
    const ids = changed.participants.slice(0, 3).map(person => person.id);
    assert.deepEqual(ids, protectedOrder ? [first.id, third.id, second.id] : [first.id, second.id, third.id]);
    await owner.json({ action: 'save', expectedRevision: trip.revision, trip: changed });
    const after = await load();
    assert.equal(after.travelerVersion, before.travelerVersion);
    if (masked) {
      assert.deepEqual(after.trip.travelers, before.trip.travelers);
      assert.equal(after.trip.travelers[1].name, '');
    }
    if (delayed) {
      try {
        await page.getByText('Revision 2', { exact: true }).waitFor();
        assert.equal(await field('payerId').count(), 0);
      } finally { reply.resolve(); }
    }
    await press('Review latest travelers');
    assert.equal(await field('description').inputValue(), 'Market');
    assert.equal(await field('amount').inputValue(), '12.34');
    assert.equal(await field('payerId').inputValue(), '');
    assert.equal(await field('split').inputValue(), 'payer');
    assert.ok(!await field('reimburse').isChecked());
    assert.equal(await page.locator('#draft [name^=benefits-]:checked').count(), 0);
    assert.equal(await page.getByRole('button', { name: 'Save expense' }).count(), 0);
    await press('Review expense');
    await page.getByText('Choose who paid.', { exact: true }).waitFor();
    await field('split').selectOption('equal');
    assert.equal(await page.locator('#draft [name^=equal-]:checked').count(), 0);
    await field('split').selectOption('exact');
    for (const { id } of changed.participants) assert.equal(await field('exact-' + id).inputValue(), '');
    assert.deepEqual((await owner.json({ action: 'load', tripId })).trip.expenses, []);
    assert.deepEqual(errors, []);
  });
}

for (const delayed of [false, true]) {
  test('versions compare and restore the displayed revision after a planner route save · delayed ' + delayed, async t => {
    const assets = await buildClient(fileURLToPath(new URL('../../', import.meta.url)), { hosted: true });
    const { owner, tripId, paid, load } = await restoreCase(t, assets);
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 320, height: 740 } });
    page.setDefaultTimeout(7000);
    await routeSession(page, owner);
    const entered = Promise.withResolvers(), resume = Promise.withResolvers();
    t.after(() => resume.resolve());
    const revisions = [];
    await page.route('**/planner/api', async route => {
      const body = route.request().postDataJSON();
      if (body.action === 'save' && delayed) {
        entered.resolve();
        await resume.promise;
      }
      if (['previewItinerary', 'restoreItinerary'].includes(body.action)) revisions.push(body.expectedRevision);
      return route.fallback();
    });
    await page.goto(origin + '/planner/#trip=' + tripId);
    const click = name => page.getByRole('button', { name, exact: true }).click();
    await page.getByLabel('Travel mode to Garden').selectOption('walking');
    if (delayed) {
      await entered.promise;
      await click('My trips');
      await click(paid.title);
      await page.locator('select[name=day]').selectOption('1');
      resume.resolve();
    }
    await page.getByText('Saved to cloud', { exact: true }).waitFor();
    assert.equal((await load()).revision, paid.revision + 1);
    await click('Itinerary versions');
    await click('Compare revision ' + paid.revision);
    const dialog = page.locator('dialog.itinerary-versions');
    await dialog.locator('article, [role=alert]:visible').first().waitFor();
    assert.deepEqual(revisions, [paid.revision + 1]);
    await dialog.getByText('Compare revision ' + (paid.revision + 1) + ' with revision ' + paid.revision + '.').waitFor();
    await click('Restore as new revision');
    await dialog.waitFor({ state: 'hidden' });
    assert.deepEqual(revisions, [paid.revision + 1, paid.revision + 1]);
    const restored = await load();
    assert.equal(restored.revision, paid.revision + 2);
    assert.deepEqual(restored.days, paid.days);
    assert.deepEqual(restored.expenses, paid.expenses);
  });
}

test('guest trip list printing explains how to open the authenticated itinerary in both languages', async t => {
  const { spawnSync } = await import('node:child_process');
  const { shared } = await import('../../src/i18n/shared.mjs');
  const assets = await buildClient(fileURLToPath(new URL('../../', import.meta.url)), { hosted: true });
  const { client, ownerUid, guest, tripId, advance } = await setup(t, assets);
  const owner = client(), visitor = client();
  assert.equal((await owner.login(ownerUid)).status, 204);
  await owner.json({ action: 'invitations', tripId,
    input: { action: 'invite', email: address(guest), role: 'viewer',
      permissions: { spending: false, reservations: false } } });
  advance();
  assert.equal((await visitor.login(guest)).status, 204);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 720 }, hasTouch: true });
  page.setDefaultTimeout(6000);
  await routeSession(page, visitor);
  await page.goto(origin + '/planner/');
  await page.locator('#trips button').waitFor();
  assert.equal(await page.locator('link[rel=stylesheet]').getAttribute('href'), '/shared/style.css');
  const hint = 'Open a shared trip to choose days and print its itinerary.';
  for (const language of ['en', 'es']) {
    await page.locator('#language').selectOption(language);
    const expected = language === 'en' ? hint : shared[hint];
    const pdf = await page.pdf({ format: 'A4', displayHeaderFooter: true });
    assert.equal(await page.locator('body').getAttribute('data-print-hint'), expected);
    const text = spawnSync('pdftotext', ['-', '-'], { input: pdf, encoding: 'utf8' });
    if (text.error?.code !== 'ENOENT') {
      assert.equal(text.status, 0);
      assert.equal(text.stdout.replace(/\s+/g, ' ').trim(), expected);
    }
  }
  await page.locator('#trips button').tap();
  await page.waitForURL(origin + '/shared/');
  await page.getByRole('button', { name: shared['Print itinerary'] }).tap();
  const preview = page.getByRole('dialog', { name: shared['Print preview'] });
  await preview.locator('.itinerary-paper').waitFor();
  assert.equal(await preview.getByLabel(shared['Payments in trip currency']).count(), 0);
  assert.equal(await preview.getByLabel(shared['Reservation status and times']).count(), 0);
  assert.ok(await preview.getByRole('button', { name: shared['Print or save PDF'] }).isEnabled());
});

test('Today gives guests the empty day clock across local calendar dates and keeps spending out of the saved reader', async t => {
  const proxy = {};
  const { owner, editor, viewer, load } = await todayCase(t, proxy);
  const initial = await load();
  const [first, second] = initial.days;
  let trip = configureRoute(initial, { days: [
    { dayId: first.dayId, timeZone: 'Europe/London' },
    { dayId: second.dayId, timeZone: 'Europe/Paris', origin: 'Private departure', returnTo: 'Private arrival' },
  ] });
  for (const stop of first.visits) trip = confirmVisit(trip, stop.visitId, { actualDate: first.date });
  await owner.json({ action: 'save', trip, expectedRevision: initial.revision });
  for (const session of [editor, viewer]) {
    const { trip: limited } = await (await session.send('/shared/api', { action: 'load' })).json();
    assert.equal(limited.days[1].timeZone, 'Europe/Paris');
    assert.equal(limited.days[0].timeZone, undefined);
    assert.doesNotMatch(JSON.stringify(limited), /Private|routeData|Owner note|07:15/);
    if (session === editor) assert.equal(limited.expenses, undefined);
  }
  proxy.identity = viewer;
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 740 }, hasTouch: true, timezoneId: 'Pacific/Honolulu' });
  page.setDefaultTimeout(7000);
  await page.clock.setFixedTime(new Date('2030-03-02T07:00:00Z'));
  await page.goto(proxy.origin + '/shared/');
  const card = page.getByRole('region', { name: 'Today', exact: true });
  const checkClock = async () => {
    await card.getByText('No stops planned for today.', { exact: true }).waitFor();
    assert.match(await card.innerText(), /08:00 · Europe\/Paris/);
    assert.doesNotMatch(await card.innerText(), /7\.15|Private|Google Maps|Mark visited/);
  };
  await checkClock();
  assert.match(await card.innerText(), /9\.09/);
  await page.getByText('Keep days on this device', { exact: true }).tap();
  await page.getByRole('checkbox', { name: /^Day 2 ·/ }).check();
  await page.getByRole('button', { name: 'Save selected days' }).tap();
  await page.getByRole('link', { name: 'Open saved days' }).waitFor();
  proxy.disconnected = true;
  await page.goto(proxy.origin + '/');
  await checkClock();
  assert.doesNotMatch(await page.locator('body').innerText(), /Day payments|Plaza|Private|9\.09/);
  await page.reload();
  await checkClock();
});

test('Today opens destination-only transit directions after a guest taps the button', async t => {
  const proxy = {};
  await todayCase(t, proxy, 'rail');
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 740 }, hasTouch: true });
  page.setDefaultTimeout(7000);
  await page.clock.setFixedTime(new Date('2030-03-01T06:40Z'));
  await page.addInitScript(() => {
    window.opened = [];
    window.open = (...args) => window.opened.push(args);
  });
  await page.goto(proxy.origin + '/shared/');
  const directions = page.getByRole('region', { name: 'Today', exact: true })
    .getByRole('button', { name: 'Directions in Google Maps' });
  await directions.waitFor();
  await directions.evaluate(button => button.click());
  assert.deepEqual(await page.evaluate(() => window.opened), []);
  await directions.tap();
  const opened = await page.evaluate(() => window.opened);
  assert.equal(opened.length, 1);
  const [[link, target, protections]] = opened;
  const url = new URL(link);
  assert.equal(url.origin + url.pathname, 'https://www.google.com/maps/dir/');
  assert.deepEqual(Object.fromEntries(url.searchParams), { api: '1', destination: 'Road 0', travelmode: 'transit' });
  assert.deepEqual([target, protections], ['_blank', 'noopener,noreferrer']);
});

test('itinerary restore previews a changed day in both languages and saves only after owner approval', async t => {
  const assets = await buildClient(fileURLToPath(new URL('../../', import.meta.url)), { hosted: true });
  const proxy = {};
  const { owner, tripId, paid, load, save, shared } = await restoreCase(t, assets, proxy);
  proxy.identity = owner;
  const dayId = paid.days[0].dayId;
  const changed = await save(configureRoute(paid, { days: [{ dayId, origin: 'Old harbor', startTime: '07:00',
    returnBy: '20:00', returnTo: 'Central station', timeZone: 'UTC', returnMode: 'bus', walkingLimit: 125 }] }));
  const browser = await webkit.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 740 } });
  page.setDefaultTimeout(7000);
  await page.goto(proxy.origin + '/planner/#trip=' + tripId);
  await page.waitForFunction(() => navigator.serviceWorker.controller);
  const click = name => page.getByRole('button', { name, exact: true }).click();
  const dialog = page.locator('dialog.itinerary-versions');
  await click('Itinerary versions');
  await click('Compare revision ' + paid.revision);
  await dialog.getByText(/Old harbor/).waitFor();
  const text = await dialog.innerText();
  for (const part of ['07:00', '20:00', 'Central station', 'UTC', 'bus', 'After restore']) assert.ok(text.includes(part));
  assert.doesNotMatch(text, /New ticket|Private notebook|Sensitive code/);
  await click('Cancel');
  assert.deepEqual(await load(), changed);
  await page.locator('#language').selectOption('es');
  await click(ownerMessages['Itinerary versions']);
  await click(ownerMessages['Compare revision {0}'].replace('{0}', paid.revision));
  await dialog.getByText(/Hora de inicio/).first().waitFor();
  assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth && node.offsetWidth <= innerWidth));
  await click(ownerMessages['Restore as new revision']);
  await dialog.waitFor({ state: 'hidden' });
  const restored = await load();
  assert.equal(restored.routeData.days[0].origin, '');
  assert.equal(restored.routeData.days[0].startTime, '');
  assert.equal(restored.routeData.days[0].walkingLimit, 125);
  assert.deepEqual(restored.expenses, paid.expenses);
  assert.equal(restored.revision, changed.revision + 1);
  assert.equal((await shared()).trip.revision, restored.revision);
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

function assertMinimalConsent(context, propose) {
  // A random base64url alias may contain a word or a currency code.
  // Check the exact shape instead of searching the serialized preview.
  const alias = value => {
    assert.match(value, /^[A-Za-z0-9_-]{43}$/);
    return value;
  };
  const stop = visit => {
    assert.equal(typeof visit.fixed, 'boolean');
    return { visitId: alias(visit.visitId), fixed: visit.fixed };
  };
  assert.deepEqual(context, {
    baseRevision: alias(context.baseRevision), access: propose ? 'proposal' : 'read',
    days: context.days.map((day, offset) => ({
      dayId: alias(day.dayId), offset, visits: day.visits.map(stop),
    })),
    pending: context.pending.map(stop),
  });
}

test('minimal consent accepts a currency substring inside an alias but rejects extra data at every level', () => {
  const visit = { visitId: 'a'.repeat(20) + 'EUR' + 'b'.repeat(20), fixed: false };
  const day = { dayId: 'c'.repeat(43), offset: 0, visits: [visit] };
  const minimal = { baseRevision: 'd'.repeat(43), access: 'read', days: [day], pending: [] };
  assertMinimalConsent(minimal, false);
  for (const extra of [
    { currency: 'EUR' },
    { days: [{ ...day, date: '2035-07-12' }] },
    { days: [{ ...day, visits: [{ ...visit, name: 'Private note' }] }] },
    { pending: [{ ...visit, amountMinor: 4500 }] },
    { pending: [{ visitId: 'Hidden shore', fixed: true }] },
  ]) assert.throws(() => assertMinimalConsent({ ...minimal, ...extra }, false), assert.AssertionError);
});

async function guidedTrip(t, { browser = false, disabled = false, secondStop = false } = {}) {
  const assets = browser && await buildClient(fileURLToPath(new URL('../../', import.meta.url)), { hosted: true });
  const env = await setup(t, assets || undefined, null, { disabled });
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
  assertMinimalConsent(draft.context, true);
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
  assert.equal((await command({ action: 'revoke', clientId, grant: active.grant })).status, 403);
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
  assert.equal((await again({ action: 'revoke', clientId, grant: active.grant })).status, 200);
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
    const { pairing, grant } = await (await command({ action: 'status', clientId })).json();
    const token = await assistant.connect(owner, pairing);
    await assistant.submit(token);
    const response = await command({ action: 'review', clientId });
    assert.equal(response.status, 200);
    const { pendingId, impactDigest, expires, serverTime } = await response.json();
    assert.ok(expires > serverTime && expires - serverTime <= 120000);
    return { token, grant, approval: { action: 'approve', clientId, pendingId, impactDigest, key: randomUUID() } };
  };
  const first = await grant();
  assert.equal((await command({ action: 'revoke', clientId, grant: first.grant })).status, 200);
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
  // Keep the synthetic HTTPS origin on the loopback route. WebKit can
  // otherwise bypass interception once the installation worker takes over.
  const context = await browser.newContext({ hasTouch: true, viewport: { width: 320, height: 740 },
    ...(engine === webkit && { serviceWorkers: 'block' }) });
  const page = await context.newPage();
  page.setDefaultTimeout(7000);
  const errors = [], calls = [];
  page.on('pageerror', error => errors.push(error.name));
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.origin !== origin) errors.push('External request');
    if (url.pathname === '/planner/api' && request.method() === 'POST'
        && request.postDataJSON().action === 'revokeAssistant') calls.push('revokeAssistant');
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
    const context = JSON.parse(raw);
    assertMinimalConsent(context, propose);
    assert.ok(!raw.includes(env.trip.tripId));
    assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth));
    return context;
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
  assert.equal(calls.filter(action => action === 'revokeAssistant').length, 1);
  assert.ok(!calls.includes('revoke'));
  assert.equal((await load()).revision, result.revision);
  await tap('Close');
  await page.waitForFunction(() => document.activeElement?.textContent === 'Assistant setup');
});

function watchGrantActions(page) {
  const actions = [];
  page.on('request', request => {
    if (request.method() !== 'POST') return;
    const input = request.postDataJSON();
    if (request.url() === origin + '/planner/api') actions.push([input.action, input.tripId]);
    if (request.url() === origin + '/shared/api' && input.action === 'extension') {
      actions.push([input.input.input.action, 'shared']);
    }
  });
  return actions;
}

for (const engine of [chromium, webkit]) test('guided assistant panel revokes the displayed grant after a second tab selects another trip · '
  + engine.name(), async t => {
  const { page, tap, start, consentPreview, grant, owner, trip, tripId, assistant, preview, dialog, load } =
    await guidedPhone(t, engine);
  await start();
  await consentPreview();
  const token = await grant();
  if (engine === webkit) {
    await assistant.submit(token);
    await tap('Check for proposals');
    await tap('Review chat proposal');
    await dialog.getByRole('button', { name: 'Approve chat proposal' }).waitFor();
  }
  const sibling = await page.context().newPage();
  sibling.setDefaultTimeout(7500);
  await routeSession(sibling, owner);
  await sibling.goto(origin + '/planner/#trip=' + tripId);
  await sibling.getByRole('button', { name: 'Open shared view' }).click();
  await sibling.waitForURL(origin + '/shared/');
  await sibling.getByRole('heading', { name: 'Original trip', exact: true }).waitFor();
  await sibling.close();
  const other = await guidedSession(owner, tripId);
  const { clientId } = preview;
  const { consentId } = await (await other({ ...preview, tripId, revision: 1 })).json();
  assert.equal((await other({ action: 'grant', clientId, consentId })).status, 200);
  const { pairing } = await (await other({ action: 'status', clientId })).json();
  const second = await assistant.connect(owner, pairing);
  assert.ok((await assistant.call(token)).days);
  const actions = watchGrantActions(page);
  const revoke = dialog.getByRole('button', { name: 'Revoke chat access' });
  await revoke.evaluate(button => { button.click(); button.click(); });
  await dialog.getByText(/Chat access revoked|Chat unavailable|Revocation unconfirmed/).first().waitFor();
  assert.equal((await assistant.call(token)) === 401, true, 'The grant shown in the dialog was still active');
  assert.ok((await assistant.call(second)).days);
  assert.deepEqual(actions, [['revokeAssistant', trip.tripId]]);
  assert.equal((await (await owner.send('/shared/api', { action: 'load' })).json()).trip.tripId, tripId);
  assert.match(await dialog.innerText(), /Chat access revoked/);
  assert.doesNotMatch(await dialog.innerText(), /Pairing code|Approve chat proposal|Original trip|Harbor museum/);
  assert.deepEqual(await load(), trip);
});

test('guided assistant panel refuses to revoke a replacement grant without a fresh check and another tap', async t => {
  const { page, tap, start, consentPreview, grant, owner, trip, assistant, preview, dialog } = await guidedPhone(t, chromium);
  await start();
  await consentPreview(false);
  const first = await grant();
  const command = await guidedSession(owner, trip.tripId);
  const { clientId } = preview;
  const { consentId } = await (await command(preview)).json();
  assert.equal((await command({ action: 'grant', clientId, consentId })).status, 200);
  const { pairing } = await (await command({ action: 'status', clientId })).json();
  const newer = await assistant.connect(owner, pairing);
  assert.equal(await assistant.call(first), 401);
  const actions = watchGrantActions(page);
  await tap('Revoke chat access');
  await dialog.getByText(/Chat access revoked|Chat unavailable|Revocation unconfirmed/).first().waitFor();
  assert.ok((await assistant.call(newer)).days, 'Revoking an old grant removed its replacement');
  assert.match(await dialog.innerText(), /Revocation unconfirmed/);
  assert.doesNotMatch(await dialog.innerText(), /Pairing code|Chat access revoked|access ended|No data is shared/);
  await tap('Check access');
  await dialog.getByRole('button', { name: 'Revoke chat access' }).waitFor();
  assert.deepEqual(actions, [['revokeAssistant', trip.tripId], ['assistantStatus', trip.tripId]]);
  assert.ok((await assistant.call(newer)).days);
  await tap('Revoke chat access');
  await dialog.getByText('Chat access revoked.').waitFor();
  assert.equal(await assistant.call(newer), 401);
  assert.equal(actions.length, 3);
});

for (const failure of ['timeout', 'lost reply', 'expired session']) {
  test('guided assistant panel rechecks the pinned trip without retrying a revoke after ' + failure, async t => {
    const isRevoke = input => input?.action === 'revokeAssistant' || input?.input?.input?.action === 'revoke';
    const drop = (input, reply) => failure === 'lost reply' && isRevoke(input) && reply.ok;
    const { page, tap, start, consentPreview, grant, owner, trip, tripId, assistant, load } = await guidedPhone(t, chromium, { drop });
    await start();
    await consentPreview(false);
    const token = await grant();
    const spanish = failure === 'lost reply';
    const label = key => spanish ? ownerMessages[key] ?? sharedMessages[key] : key;
    if (spanish) {
      await tap('Close');
      await page.locator('#language').selectOption('es');
      await tap(label('Assistant setup'));
      await tap(label('Use this trip'));
      await page.getByRole('combobox', { name: label('Assistant provider') }).selectOption('claude-pilot');
      await page.getByRole('button', { name: label('Revoke chat access') }).waitFor();
    }
    const dialog = page.getByRole('dialog', { name: label('Assistant setup') });
    const actions = watchGrantActions(page);
    if (failure !== 'lost reply') {
      let interrupted = false;
      await page.route('**/*/api', route => {
        if (interrupted || !isRevoke(route.request().postDataJSON())) return route.fallback();
        interrupted = true;
        return failure === 'timeout' ? route.abort('timedout') : route.fulfill({ status: 401, json: {} });
      });
    }
    await tap(label('Revoke chat access'));
    const warning = label('Revocation unconfirmed. Check access to this trip again.');
    await dialog.getByText(warning, { exact: true }).waitFor({ timeout: 2600 });
    assert.ok(await dialog.getByText(warning).evaluate(node => node === document.activeElement));
    assert.doesNotMatch(await dialog.innerText(), /access ended|acceso finalizado|Pairing code|Código de vinculación/i);
    assert.equal((await assistant.call(token)) === 401, failure === 'lost reply');
    await guidedSession(owner, tripId);
    const expected = [['revokeAssistant', trip.tripId], ['assistantStatus', trip.tripId]];
    if (failure === 'expired session') {
      await page.route(origin + '/planner/api', route => route.fulfill({ status: 403, json: {} }), { times: 1 });
      await tap('Check access');
      const failed = dialog.getByText('Could not verify chat access for this trip. Check access again.', { exact: true });
      await failed.waitFor();
      assert.ok(await failed.evaluate(node => node === document.activeElement));
      assert.equal(await dialog.getByRole('button', { name: 'Revoke chat access' }).count(), 0);
      assert.deepEqual(actions, expected);
      expected.push(['assistantStatus', trip.tripId]);
    }
    await tap(label('Check access'));
    if (failure === 'lost reply') await dialog.getByText(label('No active chat access for this trip.')).waitFor();
    else await dialog.getByRole('button', { name: 'Revoke chat access' }).waitFor();
    assert.deepEqual(actions, expected);
    if (failure !== 'lost reply') {
      assert.ok((await assistant.call(token)).days);
      await tap('Revoke chat access');
      await dialog.getByText('Chat access revoked.').waitFor();
      assert.equal(await assistant.call(token), 401);
    }
    assert.equal((await (await owner.send('/shared/api', { action: 'load' })).json()).trip.tripId, tripId);
    assert.deepEqual(await load(), trip);
  });
}

for (const engine of [chromium, webkit]) test('guided assistant direct revoke survives unavailable metadata · ' + engine.name(), async t => {
  const { start, consentPreview, grant, tap, dialog, page, owner, assistant, trip, tripId, preview, advance, load } =
    await guidedPhone(t, engine);
  await start();
  await consentPreview(false);
  const token = await grant();
  await tap('Close');
  // A second tab selected another trip and granted its own independent access.
  const other = await guidedSession(owner, tripId);
  const { clientId } = preview;
  const { consentId } = await (await other({ ...preview, tripId, revision: 1 })).json();
  assert.equal((await other({ action: 'grant', clientId, consentId })).status, 200);
  const { pairing } = await (await other({ action: 'status', clientId })).json();
  const second = await assistant.connect(owner, pairing);
  assert.ok(second);
  const first = await owner.json({ action: 'assistantStatus', tripId: trip.tripId });
  assert.equal((await owner.api({ action: 'revokeAssistant', tripId, ...first })).status, 403);
  assert.equal((await assistant.call(token)).access, 'read');
  const metadata = '/.well-known/oauth-protected-resource/mcp';
  if (engine === chromium) {
    for (let i = 0; i < 120; i++) await (await owner.send('/mcp')).text();
    assert.equal((await owner.send(metadata)).status, 429);
  } else await page.route(origin + metadata, route => route.abort());
  const actions = [];
  page.on('request', request => {
    if (request.url() === origin + '/planner/api') actions.push(request.postDataJSON().action);
  });
  await tap('Assistant setup');
  await dialog.getByText(/Continue planning manually/).first().waitFor();
  assert.equal(await dialog.getByRole('button', { name: 'Use this trip' }).count(), 0);
  const revoke = dialog.getByRole('button', { name: 'Revoke chat access' });
  await revoke.waitFor({ timeout: 2500 });
  assert.doesNotMatch(await dialog.innerText(), /Pairing code|Original trip|Harbor museum/);
  assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth));
  await revoke.evaluate(button => { button.click(); button.click(); });
  await dialog.getByText('Chat access revoked.', { exact: true }).waitFor();
  assert.equal(actions.filter(name => name === 'revokeAssistant').length, 1);
  assert.ok(!actions.includes('select'));
  advance(61000);
  assert.equal(await assistant.call(token), 401);
  assert.ok((await assistant.call(second)).days);
  assert.equal((await (await owner.send('/shared/api', { action: 'load' })).json()).trip.tripId, tripId);
  assert.deepEqual(await load(), trip);
});

test('guided assistant direct revoke rechecks a lost reply in Spanish while discovery is still pending', async t => {
  let writes = 0;
  const drop = (body, response) => {
    if (body?.action !== 'revokeAssistant') return false;
    writes++;
    return response.ok;
  };
  const { page, tap, start, consentPreview, grant, assistant, load, trip } = await guidedPhone(t, chromium, { drop });
  await start();
  await consentPreview(false);
  const token = await grant();
  await tap('Close');
  await page.locator('#language').selectOption('es');
  const release = Promise.withResolvers();
  await page.route(origin + '/.well-known/oauth-protected-resource/mcp', async route => {
    await release.promise;
    return route.abort().catch(() => {});
  });
  try {
    await tap(ownerMessages['Assistant setup']);
    await tap(sharedMessages['Revoke chat access']);
    await page.getByText(ownerMessages['Revocation unconfirmed. Check access to this trip again.']).waitFor();
    assert.equal(await assistant.call(token), 401);
    await tap(sharedMessages['Check access']);
    const notice = ownerMessages['No active chat access for this trip.'];
    assert.ok(notice);
    await page.getByText(notice, { exact: true }).waitFor();
    assert.equal(writes, 1);
    assert.deepEqual(await load(), trip);
  } finally { release.resolve(); }
});

for (const failure of ['load', 'clients', 'malformed clients', 'malformed status']) {
  test('guided assistant recovers direct access after failed setup · ' + failure, async t => {
    const spanish = failure === 'malformed clients';
    const { page, tap, owner, trip, preview, assistant, load } = await guidedPhone(t, spanish ? webkit : chromium);
    const command = await guidedSession(owner, trip.tripId);
    const { clientId } = preview;
    const { consentId } = await (await command(preview)).json();
    assert.equal((await command({ action: 'grant', clientId, consentId })).status, 200);
    const { pairing } = await (await command({ action: 'status', clientId })).json();
    const token = await assistant.connect(owner, pairing);
    const label = key => spanish ? ownerMessages[key] ?? sharedMessages[key] : key;
    if (spanish) await page.locator('#language').selectOption('es');
    await tap(label('Assistant setup'));
    const dialog = page.getByRole('dialog', { name: label('Assistant setup') });
    const revoke = dialog.getByRole('button', { name: label('Revoke chat access') });
    await revoke.waitFor();
    const actions = watchGrantActions(page);
    await page.route(origin + '/shared/api', route => {
      const data = route.request().postDataJSON();
      const action = data.input?.input?.action ?? data.action;
      if (action !== failure.replace('malformed ', '')) return route.fallback();
      if (failure === 'malformed clients') return route.fulfill({ json: { guided: true, clients: 'claude-pilot' } });
      if (failure === 'malformed status') return route.fulfill({ json: { enabled: true, expires: 900000, serverTime: 0 } });
      return failure === 'load' ? route.abort('timedout') : route.fulfill({ status: 503, json: {} });
    });
    await tap(label('Use this trip'));
    if (failure === 'malformed status') {
      await dialog.getByRole('combobox', { name: label('Assistant provider') }).selectOption(clientId);
    }
    const notice = label('Assistant setup is unavailable. Continue planning manually or check your connection.');
    await dialog.getByText(notice, { exact: true }).waitFor({ timeout: 2500 });
    await dialog.getByText(label('Chat access is active for this trip.'), { exact: true }).waitFor({ timeout: 2500 });
    assert.equal(await dialog.getByRole('combobox').count(), 0);
    assert.equal(await revoke.count(), 1);
    assert.ok(await revoke.evaluate(button => button === document.activeElement));
    assert.ok((await assistant.call(token)).days);
    await revoke.tap();
    await dialog.getByText(label('Chat access revoked.'), { exact: true }).waitFor();
    assert.deepEqual(actions.slice(-2), [['assistantStatus', trip.tripId], ['revokeAssistant', trip.tripId]]);
    assert.equal(await assistant.call(token), 401);
    if (!spanish) await dialog.getByRole('button', { name: 'Reload trip' }).waitFor();
    assert.deepEqual(await load(), trip);
  });
}

test('guided assistant recovers direct access when a committed grant reply is lost', async t => {
  const drop = (data, reply) => data?.input?.input?.action === 'grant' && reply.ok;
  const { page, start, consentPreview, tap, dialog, owner, trip, tripId, load } = await guidedPhone(t, chromium, { drop });
  await start();
  await consentPreview(false);
  const actions = watchGrantActions(page);
  await tap('Grant chat access');
  const revoke = dialog.getByRole('button', { name: 'Revoke chat access' });
  await revoke.waitFor();
  const status = { action: 'assistantStatus', tripId: trip.tripId };
  const { grant } = await owner.json(status);
  assert.match(grant, /^[a-f0-9]{64}$/);
  await guidedSession(owner, tripId);
  await revoke.tap();
  await dialog.getByText(/Chat access revoked|Revocation unconfirmed/).first().waitFor();
  assert.equal((await owner.json(status)).grant, null, 'One tap must revoke the confirmed grant');
  assert.match(await dialog.innerText(), /Chat access revoked/);
  assert.doesNotMatch(await dialog.innerText(), /Pairing code|Grant chat access|Revocation unconfirmed/);
  assert.deepEqual(actions, [['grant', 'shared'], ['assistantStatus', trip.tripId], ['revokeAssistant', trip.tripId]]);
  assert.equal((await (await owner.send('/shared/api', { action: 'load' })).json()).trip.tripId, tripId);
  assert.deepEqual(await load(), trip);
});

test('guided assistant recovers direct access without revoking a replacement seen only in another tab', async t => {
  const drop = (data, reply) => data?.input?.input?.action === 'grant' && reply.ok;
  const { page, start, consentPreview, tap, dialog, owner, trip, preview } = await guidedPhone(t, chromium, { drop });
  await start();
  await consentPreview(false);
  await tap('Grant chat access');
  await dialog.getByText('Chat access is active for this trip.').waitFor();
  const command = await guidedSession(owner, trip.tripId);
  const { consentId } = await (await command(preview)).json();
  assert.equal((await command({ action: 'grant', clientId: preview.clientId, consentId })).status, 200);
  const status = { action: 'assistantStatus', tripId: trip.tripId };
  const replacement = await owner.json(status);
  assert.ok(replacement.grant);
  const actions = watchGrantActions(page);
  await tap('Revoke chat access');
  await dialog.getByText('Revocation unconfirmed. Check access to this trip again.').waitFor();
  assert.deepEqual(actions, [['revokeAssistant', trip.tripId]]);
  assert.deepEqual(await owner.json(status), replacement);
  await tap('Check access');
  await dialog.getByText('Chat access is active for this trip.').waitFor();
  assert.deepEqual(await owner.json(status), replacement);
  await tap('Revoke chat access');
  await dialog.getByText('Chat access revoked.').waitFor();
  assert.equal((await owner.json(status)).grant, null);
});

for (const failure of ['protected preview', 'changed selection']) {
  test('guided assistant recovers direct access without inventing a grant · ' + failure, async t => {
    const { page, start, tap, dialog, owner, tripId, trip, load } = await guidedPhone(t, chromium);
    await start();
    await dialog.getByLabel('I will use my own Claude account').check();
    await dialog.getByLabel(/My client supports remote MCP/).check();
    await dialog.getByLabel('Share anonymous itinerary order and fixed status').check();
    const actions = watchGrantActions(page);
    if (failure === 'protected preview') {
      await page.route(origin + '/shared/api', route => route.fulfill({ status: 422, json: { reason: 'protected' } }), { times: 1 });
    } else {
      await guidedSession(owner, tripId);
      await page.route(origin + '/planner/api', route => route.abort(), { times: 1 });
    }
    await tap('Preview chat access');
    await dialog.getByText(/protected details|Chat unavailable|Assistant setup is unavailable/).first().waitFor();
    assert.equal(await dialog.getByRole('button', { name: 'Revoke chat access' }).count(), 0);
    if (failure === 'protected preview') assert.match(await dialog.innerText(), /protected details/);
    else {
      await dialog.getByText('Could not verify chat access for this trip. Check access again.').waitFor();
      await tap('Check access');
    }
    await dialog.getByText('No active chat access for this trip.').waitFor();
    assert.doesNotMatch(await dialog.innerText(), /Pairing code|Revocation unconfirmed|Chat access revoked/);
    assert.equal(actions.filter(([action, id]) => action === 'assistantStatus' && id === trip.tripId).length,
      failure === 'protected preview' ? 1 : 2);
    assert.ok(!actions.some(([action]) => ['grant', 'revokeAssistant', 'revoke'].includes(action)));
    assert.deepEqual(await load(), trip);
  });
}

async function activeOwnerChat(t) {
  const env = await guidedTrip(t);
  const { owner, trip, preview, assistant } = env;
  const { tripId } = trip;
  const { clientId } = preview;
  const command = await guidedSession(owner, tripId);
  const { consentId } = await (await command(preview)).json();
  assert.equal((await command({ action: 'grant', clientId, consentId })).status, 200);
  const guidedStatus = async () => (await command({ action: 'status', clientId })).json();
  const active = await guidedStatus();
  const status = { action: 'assistantStatus', tripId };
  const access = await owner.json(status);
  assert.ok(active.enabled && access.grant && access.grant === active.grant);
  const token = await assistant.connect(owner, active.pairing);
  assert.ok((await assistant.call(token)).days);
  return { ...env, command, guidedStatus, status, token, revoke: { action: 'revokeAssistant', tripId, ...access } };
}

test('guided assistant owner status ends with the revision but permits removal of the originally displayed grant', async t => {
  const { owner, trip, assistant, guidedStatus, status, token, revoke, load } = await activeOwnerChat(t);
  const changed = updateTrip(trip, { title: 'Revised shore' });
  const { trip: saved } = await owner.json({ action: 'save', trip: changed, expectedRevision: trip.revision });
  assert.equal(await assistant.call(token), 401);
  const guided = await guidedStatus();
  assert.equal(guided.enabled, false);
  assert.equal(guided.grant, null);
  assert.equal((await owner.json(status)).grant === null, true, 'The owner status still advertises an invalid grant');
  assert.deepEqual(await owner.json(revoke), { revoked: true });
  assert.equal((await owner.api(revoke)).status, 403);
  assert.deepEqual(await load(), saved);
});

test('guided assistant owner status can remove the displayed grant after an edit in another tab', async t => {
  const { page, start, consentPreview, grant, tap, trip, load, owner, assistant, dialog } = await guidedPhone(t, chromium);
  await start();
  await consentPreview(false);
  const token = await grant();
  const { trip: saved } = await owner.json({ action: 'save', trip: updateTrip(trip, { title: 'Revised shore' }),
    expectedRevision: trip.revision });
  assert.equal(await assistant.call(token), 401);
  const actions = watchGrantActions(page);
  await tap('Revoke chat access');
  await dialog.getByText('Chat access revoked.', { exact: true }).waitFor();
  assert.deepEqual(actions, [['revokeAssistant', trip.tripId]]);
  assert.deepEqual(await load(), saved);
});

test('guided assistant owner status reads plan parts only for a current grant', async t => {
  const { owner, trip, status, revoke } = await activeOwnerChat(t);
  let reads = 0;
  const get = Transaction.prototype.get;
  t.mock.method(Transaction.prototype, 'get', function (target, ...args) {
    if (target.path === 'trips/' + trip.tripId + '/parts') reads++;
    return get.call(this, target, ...args);
  });
  assert.ok((await owner.json(status)).grant);
  assert.equal(reads, 1);
  await owner.json({ action: 'save', trip: updateTrip(trip, { title: 'Revised shore' }), expectedRevision: trip.revision });
  reads = 0;
  assert.equal((await owner.json(status)).grant, null);
  assert.deepEqual(await owner.json(revoke), { revoked: true });
  assert.equal((await owner.json(status)).grant, null);
  assert.equal(reads, 0);
});

for (const change of ['base', 'owner', 'expired', 'deleted', 'unsupported plan']) {
  test('guided assistant owner status honors an invalidated grant · ' + change, async t => {
    const { owner, trip, assistant, guidedStatus, status, token, revoke, registry, advance } = await activeOwnerChat(t);
    const ref = registry.firestore.collection('trips').doc(trip.tripId);
    const grant = (await ref.collection('assistantGrants').get()).docs[0].ref;
    if (change === 'base') await grant.update({ 'active.base.currentVersionId': randomUUID() });
    if (change === 'owner') await grant.update({ ownerUid: randomUUID() });
    if (change === 'expired') advance(15 * 60000);
    if (change === 'deleted') await owner.json({ action: 'delete', tripId: trip.tripId, expectedRevision: trip.revision });
    if (change === 'unsupported plan') await ref.update({ schemaVersion: 99 });
    assert.equal(await assistant.call(token), 401);
    const result = await owner.api(status);
    if (change === 'deleted' || change === 'unsupported plan') {
      assert.equal(result.status, change === 'deleted' ? 403 : 422);
      assert.deepEqual(await result.json(), {});
    } else {
      assert.equal(result.status, 200);
      assert.equal((await result.json()).grant === null, true, 'A stale grant was still advertised');
      const guided = await guidedStatus();
      assert.equal(guided.enabled, false);
      assert.equal(guided.grant, null);
    }
    if (change === 'base' || change === 'unsupported plan') assert.deepEqual(await owner.json(revoke), { revoked: true });
    else assert.equal((await owner.api(revoke)).status, 403);
  });
}

test('guided assistant owner status rejects an unsupported client and a disabled connector', async t => {
  const { owner, status, revoke, command, token, assistant } = await activeOwnerChat(t);
  assert.equal((await command({ action: 'status', clientId: 'unsupported' })).status, 403);
  assert.equal((await owner.api({ ...status, clientId: 'unsupported' })).status, 422);
  assert.ok((await assistant.call(token)).days);
  assert.deepEqual(await owner.json(revoke), { revoked: true });
  const disabled = await guidedTrip(t, { disabled: true });
  for (const input of [status, revoke]) {
    const result = await disabled.owner.api({ ...input, tripId: disabled.trip.tripId });
    assert.equal(result.status, 403);
    assert.deepEqual(await result.json(), {});
  }
});

for (const engine of [chromium, webkit]) test('guided assistant owner status stays inactive after editing and checking again · '
  + engine.name(), async t => {
  const { page, start, consentPreview, grant, tap, trip, load, assistant } = await guidedPhone(t, engine);
  await start();
  await consentPreview(false);
  const token = await grant();
  await tap('Close');
  await tap('Edit trip');
  await page.locator('dialog input[name=title]').fill('Revised shore');
  await page.locator('dialog button[type=submit]').click();
  await page.getByRole('heading', { name: 'Revised shore' }).waitFor();
  assert.equal(await assistant.call(token), 401);
  const spanish = engine === webkit;
  if (spanish) await page.locator('#language').selectOption('es');
  const label = key => spanish ? ownerMessages[key] ?? sharedMessages[key] : key;
  const dialog = page.getByRole('dialog', { name: label('Assistant setup') });
  const actions = watchGrantActions(page);
  const first = page.waitForResponse(reply => reply.url() === origin + '/planner/api'
    && reply.request().postDataJSON().action === 'assistantStatus');
  await tap(label('Assistant setup'));
  const initial = await (await first).json();
  await page.route(origin + '/shared/api', route => route.request().postDataJSON().input?.input?.action === 'clients'
    ? route.abort() : route.fallback());
  await tap(label('Use this trip'));
  const active = label('Chat access is active for this trip.');
  const inactive = label('No active chat access for this trip.');
  await dialog.getByText(active, { exact: true }).or(dialog.getByText(inactive, { exact: true })).waitFor();
  assert.equal(await dialog.getByText(active, { exact: true }).count(), 0, 'The owner was told this grant was still active');
  assert.ok(await dialog.getByText(inactive, { exact: true }).isVisible());
  assert.equal(await dialog.getByRole('button', { name: label('Revoke chat access') }).count(), 0);
  assert.equal(initial.grant, null);
  assert.equal(actions.filter(([action]) => action === 'assistantStatus').length, 2);
  assert.equal((await load()).revision, trip.revision + 1);
});

test('guided assistant direct revoke binds the grant to the authenticated owner and exact trip', async t => {
  const { owner, trip, tripId, preview, assistant, advance, guest, client } = await guidedTrip(t);
  const { clientId } = preview;
  const command = await guidedSession(owner, trip.tripId);
  async function grant() {
    const { consentId } = await (await command(preview)).json();
    assert.equal((await command({ action: 'grant', clientId, consentId })).status, 200);
    const { pairing } = await (await command({ action: 'status', clientId })).json();
    return assistant.connect(owner, pairing);
  }
  const status = { action: 'assistantStatus', tripId: trip.tripId };
  const first = await grant();
  const access = await owner.json(status);
  assert.deepEqual(Object.keys(access), ['grant']);
  assert.match(access.grant, /^[a-f0-9]{64}$/);
  const revoke = { action: 'revokeAssistant', ...access, tripId: trip.tripId };
  assert.equal((await owner.api({ ...revoke, tripId })).status, 403);
  assert.equal((await owner.send('/planner/api', revoke, 'https://other.invalid')).status, 403);
  assert.ok((await assistant.call(first)).days);
  const newer = await grant();
  assert.equal((await owner.api(revoke)).status, 403);
  const current = await owner.json(status);
  assert.notEqual(current.grant, access.grant);
  assert.equal((await owner.api({ ...revoke, ...current, clientId: 'other' })).status, 422);
  await owner.json({ action: 'invitations', tripId: trip.tripId, input: { action: 'invite', role: 'editor', email: address(guest) } });
  advance();
  const visitor = client();
  await visitor.login(guest);
  for (const input of [status, { ...revoke, ...current }]) {
    const response = await visitor.api(input);
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), {});
  }
  assert.ok((await assistant.call(newer)).days);
  assert.deepEqual(await owner.json({ ...revoke, ...current }), { revoked: true });
  assert.equal(await assistant.call(newer), 401);
  assert.deepEqual(await owner.json(status), { grant: null });
});

test('guided assistant review rejects altered or stale proposal details with a definite status', async t => {
  const { owner, trip, load, assistant, preview, registry } = await guidedTrip(t);
  const { clientId } = preview;
  const command = await guidedSession(owner, trip.tripId);
  const { consentId } = await (await command(preview)).json();
  assert.equal((await command({ action: 'grant', clientId, consentId })).status, 200);
  const { pairing } = await (await command({ action: 'status', clientId })).json();
  await assistant.submit(await assistant.connect(owner, pairing));
  const review = { action: 'review', clientId };
  const { pendingId, impactDigest } = await (await command(review)).json();
  const approve = { action: 'approve', clientId, pendingId, impactDigest, key: randomUUID() };
  const rejected = async input => {
    const response = await command(input);
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), {});
  };
  await rejected({ action: 'decline', clientId, pendingId: 'different' });
  await rejected({ ...approve, impactDigest: 'different' });
  await rejected({ ...approve, pendingId: 'different' });
  const grants = await registry.firestore.collection('trips').doc(trip.tripId).collection('assistantGrants').get();
  assert.equal(grants.size, 1);
  const ref = grants.docs[0].ref;
  await ref.update({ 'active.offer.hash': 'replaced' });
  await rejected(review);
  await rejected(approve);
  assert.deepEqual(await load(), trip);
});

test('guided assistant reports an impact mismatch as rejected and never repeats the approval', async t => {
  const { start, consentPreview, grant, assistant, dialog, calls, load, trip, tap, registry } = await guidedPhone(t, chromium);
  await start();
  await consentPreview();
  await assistant.submit(await grant());
  await tap('Check for proposals');
  await tap('Review chat proposal');
  await dialog.getByRole('button', { name: 'Approve chat proposal' }).waitFor();
  const grants = await registry.firestore.collection('trips').doc(trip.tripId).collection('assistantGrants').get();
  assert.equal(grants.size, 1);
  await grants.docs[0].ref.update({ 'active.pending.impactDigest': 'replaced' });
  await tap('Approve chat proposal');
  await dialog.getByRole('button', { name: 'Reload trip' }).waitFor();
  assert.match(await dialog.innerText(), /proposal is unavailable or the trip changed/);
  assert.doesNotMatch(await dialog.innerText(), /unconfirmed/i);
  assert.equal(calls.filter(action => action === 'approve').length, 1);
  assert.deepEqual(await load(), trip);
});

test('guided assistant uses device time for the entire grant and shorter pending review', async t => {
  const { page, tap, assistant, dialog, start, consentPreview, grant, advance } = await guidedPhone(t, chromium);
  await page.clock.setFixedTime(new Date('2040-01-05T14:22:17Z'));
  const deadline = seconds => page.evaluate(seconds => new Date(Date.now() + seconds * 1000).toLocaleTimeString('en-US'), seconds);
  await start();
  await consentPreview();
  const token = await grant();
  const initial = await deadline(900);
  assert.ok((await dialog.innerText()).includes('Chat access ends by ' + initial));
  await assistant.submit(token);
  advance(30000);
  await page.clock.setFixedTime(new Date('2040-01-05T14:22:47Z'));
  await tap('Check for proposals');
  await dialog.getByRole('button', { name: 'Review chat proposal' }).waitFor();
  assert.ok((await dialog.innerText()).includes('Chat access ends by ' + initial));
  await tap('Review chat proposal');
  await dialog.getByRole('button', { name: 'Approve chat proposal' }).waitFor();
  assert.ok((await dialog.innerText()).includes('Review expires by ' + await deadline(90)));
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

test('guided shared revoke needs the exact confirmed reference and rejects missing or replaced grants', async t => {
  const { owner, command, guidedStatus, preview, assistant, token, load, trip } = await activeOwnerChat(t);
  const { clientId } = preview;
  const first = await guidedStatus();
  const revoke = { action: 'revoke', clientId };
  assert.equal((await command(revoke)).status, 409);
  for (const grant of [null, '', 'invalid', 'a'.repeat(64)]) {
    const reply = await command({ ...revoke, grant });
    assert.equal(reply.status, 409);
    assert.deepEqual(await reply.json(), {});
  }
  assert.ok((await assistant.call(token)).days);
  const { consentId } = await (await command(preview)).json();
  assert.equal((await command({ action: 'grant', clientId, consentId })).status, 200);
  const second = await guidedStatus();
  assert.ok(second.grant && second.grant !== first.grant);
  const current = await assistant.connect(owner, second.pairing);
  assert.equal((await command({ ...revoke, grant: first.grant })).status, 409);
  assert.ok((await assistant.call(current)).days);
  const exact = { ...revoke, grant: second.grant };
  assert.equal((await command(exact, 'wrong')).status, 403);
  assert.equal((await command({ ...exact, clientId: 'other' })).status, 403);
  assert.ok((await assistant.call(current)).days);
  assert.deepEqual(await (await command(exact)).json(), { revoked: true });
  assert.equal(await assistant.call(current), 401);
  assert.equal((await command(exact)).status, 409);
  assert.equal((await command({ ...revoke, grant: null })).status, 409);
  assert.deepEqual(await load(), trip);
});

async function openGuidedChat({ page, tap }) {
  await tap('Open shared view');
  await tap('Remote chat');
  await tap('Use this trip');
  const panel = page.locator('#extensions');
  await panel.getByRole('combobox', { name: 'Assistant provider' }).selectOption('claude-pilot');
  return panel;
}

for (const [step, engine, switched] of [['preview', chromium], ['grant', webkit], ['preview', chromium, true]]) {
  test('guided shared revision conflict requires reloading before new consent · ' + step
    + (switched ? ' after a trip switch' : ''), async t => {
    const env = await guidedPhone(t, engine);
    const { page, tap, owner, trip, calls, load } = env;
    // Hold the listener before its first response. A reload must be able
    // to replace that read without waiting for a second notification.
    const release = Promise.withResolvers();
    await page.route(origin + '/shared/api', async route => {
      if (route.request().postDataJSON().action === 'watch') await release.promise;
      return route.fallback().catch(() => {});
    });
    try {
      const panel = await openGuidedChat(env);
      const choose = async () => {
        await panel.getByLabel('I will use my own Claude account').check();
        await panel.getByLabel(/My client supports remote MCP/).check();
        await panel.getByLabel('Share anonymous itinerary order and fixed status').check();
      };
      await choose();
      if (step === 'grant') {
        await tap('Preview chat access');
        await panel.locator('pre').waitFor();
      }
      const revised = addVisit(updateTrip(trip, { title: 'Revised shore' }), trip.days[1].dayId,
        { name: 'Private lookout', timeZone: 'UTC', durationMinutes: 25 });
      const { trip: latest } = await owner.json({ action: 'save', trip: revised, expectedRevision: trip.revision });
      const spanish = engine === webkit;
      const label = key => spanish ? sharedMessages[key] : key;
      if (spanish) await page.locator('#language').selectOption('es');
      const reply = page.waitForResponse(response => response.url() === origin + '/shared/api'
        && response.request().postDataJSON()?.input?.input?.action === step);
      await tap(label(step === 'grant' ? 'Grant chat access' : 'Preview chat access'));
      assert.equal((await reply).status(), 409);
      assert.deepEqual(await (await reply).json(), { reason: 'revision' });
      const reload = panel.getByRole('button', { name: label('Reload trip'), exact: true });
      const check = panel.getByRole('button', { name: label('Check access') });
      await reload.or(check).first().waitFor();
      assert.equal(await check.count(), 0, 'A status request cannot update the selected revision');
      assert.match(await panel.innerText(), spanish ? /viaje seleccionado cambió/ : /selected trip changed/);
      assert.doesNotMatch(await panel.innerText(), /unconfirmed|sin confirmar|Private lookout/);
      assert.equal(await panel.locator('pre, select, input').count(), 0);
      assert.equal((await owner.json({ action: 'assistantStatus', tripId: trip.tripId })).grant, null);
      if (switched) await owner.json({ action: 'select', tripId: env.tripId });
      const result = page.waitForResponse(response => response.url() === origin + '/shared/api'
        && response.request().postDataJSON()?.action === 'load');
      await reload.tap();
      assert.equal((await result).status(), switched ? 403 : 200);
      if (switched) {
        await page.getByText('Access ended', { exact: true }).waitFor();
        assert.doesNotMatch(await page.locator('body').innerText(), /Hidden shore|Revised shore|Original trip|Harbor museum/);
        assert.ok(!calls.includes('grant'));
        return;
      }
      await page.getByRole('heading', { name: latest.title, exact: true }).waitFor();
      if (spanish) await page.locator('#language').selectOption('en');
      await tap('Remote chat');
      await tap('Use this trip');
      await panel.getByLabel('Assistant provider').selectOption('claude-pilot');
      const preview = panel.getByRole('button', { name: 'Preview chat access' });
      await preview.waitFor();
      assert.ok(await preview.isDisabled());
      await choose();
      await preview.tap();
      await panel.locator('pre').waitFor();
      const text = await panel.locator('pre').innerText();
      assert.equal(JSON.parse(text).days[1].visits.length, 1);
      assert.doesNotMatch(text, /Private lookout|Revised shore|Harbor museum/);
      assert.equal(calls.filter(action => action === 'grant').length, step === 'grant' ? 1 : 0);
      assert.deepEqual(await load(), latest);
    } finally { release.resolve(); }
  });
}

for (const failure of ['preview', 'protected choice', 'lost grant reply', 'missing reference']) {
  test('guided shared revoke waits for a confirmed status after ' + failure, async t => {
    const drop = (input, reply) => failure === 'lost grant reply' && input?.input?.input?.action === 'grant' && reply.ok;
    const env = await guidedPhone(t, chromium, { drop });
    const { page, tap, calls, owner, trip, load } = env;
    const panel = await openGuidedChat(env);
    await panel.getByLabel('I will use my own Claude account').check();
    await panel.getByLabel(/My client supports remote MCP/).check();
    await panel.getByLabel('Share anonymous itinerary order and fixed status').check();
    const issued = ['lost grant reply', 'missing reference'].includes(failure);
    let intercepted = false;
    await page.route(origin + '/shared/api', async route => {
      const body = route.request().postDataJSON();
      const action = body.input?.input?.action;
      if (intercepted || failure === 'lost grant reply' || action !== (issued ? 'status' : 'preview')) return route.fallback();
      intercepted = true;
      if (!issued) return route.fulfill(failure === 'preview'
        ? { status: 503, json: {} } : { status: 422, json: { reason: 'protected' } });
      const status = await (await owner.send('/shared/api', body)).json();
      delete status.grant;
      return route.fulfill({ json: status });
    });
    await tap('Preview chat access');
    if (issued) await tap('Grant chat access');
    const revoke = panel.getByRole('button', { name: 'Revoke chat access' });
    const check = panel.getByRole('button', { name: 'Check access' });
    await check.or(revoke).first().waitFor();
    assert.equal(await revoke.count(), 0, 'No confirmed grant was displayed');
    assert.doesNotMatch(await panel.innerText(), /Pairing code|Chat access revoked|Outgoing context/);
    if (failure === 'protected choice') assert.match(await panel.innerText(), /protected details/);
    assert.equal(Boolean((await owner.json({ action: 'assistantStatus', tripId: trip.tripId })).grant), issued);
    await check.tap();
    if (issued) {
      await revoke.waitFor();
      assert.match(await panel.innerText(), /Pairing code/);
      await revoke.tap();
      await panel.getByText('Chat access revoked.', { exact: true }).waitFor();
    } else {
      await panel.getByRole('button', { name: 'Preview chat access' }).waitFor();
      assert.equal(await revoke.count(), 0);
    }
    assert.equal(calls.filter(name => name === 'grant').length, Number(issued));
    assert.equal(calls.filter(name => name === 'revoke').length, Number(issued));
    assert.equal((await owner.json({ action: 'assistantStatus', tripId: trip.tripId })).grant, null);
    assert.deepEqual(await load(), trip);
  });
}

for (const outcome of ['replacement', 'lost revoke reply', 'failed status']) {
  test('guided shared revoke requires another check after ' + outcome, async t => {
    const spanish = outcome === 'lost revoke reply';
    const drop = (data, reply) => spanish && data?.input?.input?.action === 'revoke' && reply.ok;
    const env = await guidedPhone(t, spanish ? webkit : chromium, { drop });
    const { page, tap, start, consentPreview, grant, owner, trip, preview, assistant, calls, load } = env;
    await start();
    await consentPreview();
    const original = await grant();
    await tap('Close');
    const panel = await openGuidedChat(env);
    await panel.getByRole('button', { name: 'Revoke chat access' }).waitFor();
    const status = { action: 'assistantStatus', tripId: trip.tripId };
    const first = (await owner.json(status)).grant;
    const sent = [];
    page.on('request', request => {
      if (request.url() !== origin + '/shared/api' || request.method() !== 'POST') return;
      const input = request.postDataJSON().input?.input;
      if (input?.action === 'revoke') sent.push(input.grant);
    });
    let current = original;
    if (outcome === 'replacement') {
      const command = await guidedSession(owner, trip.tripId);
      const { clientId } = preview;
      const { consentId } = await (await command(preview)).json();
      assert.equal((await command({ action: 'grant', clientId, consentId })).status, 200);
      const { pairing } = await (await command({ action: 'status', clientId })).json();
      current = await assistant.connect(owner, pairing);
    }
    const label = key => spanish ? sharedMessages[key] : key;
    if (spanish) await page.locator('#language').selectOption('es');
    if (outcome === 'failed status') {
      let fail = true;
      await page.route(origin + '/shared/api', route => {
        if (!fail || route.request().postDataJSON().input?.input?.action !== 'status') return route.fallback();
        fail = false;
        return route.abort('timedout');
      });
      await tap('Check for proposals');
    } else await tap(label('Revoke chat access'));
    const check = panel.getByRole('button', { name: label('Check access') });
    const revoked = panel.getByText(label('Chat access revoked.'), { exact: true });
    await check.or(revoked).first().waitFor();
    assert.equal((await assistant.call(current)) === 401, spanish, 'A stale panel removed an unseen grant');
    assert.equal(await revoked.count(), 0);
    assert.equal(await panel.getByRole('button', { name: label('Revoke chat access') }).count(), 0);
    assert.doesNotMatch(await panel.innerText(), /Pairing code|Código de vinculación/);
    if (outcome !== 'failed status') {
      assert.equal(sent.length, 1);
      assert.ok(sent[0] === first, 'The shared request must bind the displayed grant');
      assert.match(await panel.innerText(), spanish ? /Revocación sin confirmar/ : /Revocation unconfirmed/);
    } else assert.equal(sent.length, 0);
    await check.tap();
    if (spanish) {
      await panel.getByRole('button', { name: label('Preview chat access') }).waitFor();
      assert.equal(sent.length, 1);
    } else {
      const latest = (await owner.json(status)).grant;
      assert.ok(latest);
      await tap('Revoke chat access');
      await revoked.waitFor();
      assert.ok(sent.at(-1) === latest);
      assert.equal(await assistant.call(current), 401);
    }
    assert.equal(calls.filter(name => name === 'revoke').length, outcome === 'replacement' ? 2 : 1);
    assert.deepEqual(await load(), trip);
  });
}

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

async function holdOwnerTravelEdit(t, page) {
  const resume = Promise.withResolvers();
  t.after(() => resume.resolve());
  const editing = request => request.url() === origin + '/planner/api' && request.postDataJSON().action === 'save';
  await page.route('**/planner/api', async route => {
    if (editing(route.request())) await resume.promise;
    await route.fallback();
  });
  await Promise.all([
    page.waitForRequest(editing),
    page.getByLabel('Travel mode to Harbor lookout').selectOption('walking'),
  ]);
  return resume;
}

for (const [engine, outcome] of [[chromium, 'revoke'], [webkit, 'revoke'], [chromium, 'expired'], [webkit, 'revoke pending']]) {
  test('guided assistant keeps the same trip dialog usable during an inline save · ' + engine.name() + ' · ' + outcome, async t => {
    const { page, tap, start, dialog, consentPreview, grant, assistant, trip, load, advance } =
      await guidedPhone(t, engine, { secondStop: true });
    await start();
    await consentPreview(false);
    const token = await grant();
    await tap('Close');
    const resume = await holdOwnerTravelEdit(t, page);
    const opener = await page.getByRole('button', { name: 'Assistant setup', exact: true }).elementHandle();
    await tap('Assistant setup');
    await dialog.getByRole('button', { name: 'Revoke chat access' }).waitFor();
    assert.ok((await assistant.call(token)).days);
    const actions = watchGrantActions(page);
    const release = Promise.withResolvers();
    t.after(() => release.resolve());
    if (outcome === 'revoke pending') {
      await page.route(origin + '/planner/api', async route => {
        if (route.request().postDataJSON().action === 'revokeAssistant') await release.promise;
        await route.fallback();
      });
      await tap('Revoke chat access');
      assert.ok(await dialog.getByRole('button', { name: 'Close' }).isDisabled());
    }
    resume.resolve();
    await page.getByText('Saved to cloud', { exact: true }).waitFor();
    const latest = await load();
    assert.equal(latest.revision, trip.revision + 1);
    assert.equal(latest.days[0].visits[1].mode, 'walking');
    assert.equal(await assistant.call(token), 401, 'The saved edit already ended access to the old revision');
    if (outcome === 'expired') advance(15 * 60000);
    if (outcome === 'revoke pending') release.resolve();
    else await tap('Revoke chat access');
    const message = outcome === 'expired' ? 'Revocation unconfirmed. Check access to this trip again.' : 'Chat access revoked.';
    await dialog.getByText(message, { exact: true }).waitFor();
    assert.deepEqual(actions, [['revokeAssistant', trip.tripId]]);
    assert.ok(await opener.evaluate(node => node.isConnected), 'An inline save detached the open assistant dialog from its trip');
    if (outcome === 'expired') {
      await tap('Check access');
      await dialog.getByText('No active chat access for this trip.', { exact: true }).waitFor();
      assert.deepEqual(actions.at(-1), ['assistantStatus', trip.tripId]);
      assert.equal(await dialog.getByRole('button', { name: 'Revoke chat access' }).count(), 0);
    }
    await tap('Close');
    await page.waitForFunction(() => document.activeElement?.textContent === 'Assistant setup');
    assert.deepEqual(await load(), latest);
  });
}

test('guided assistant keeps the same trip dialog usable for reloading an obsolete setup', async t => {
  const { page, tap, dialog, trip, calls, load } = await guidedPhone(t, chromium, { secondStop: true });
  const resume = await holdOwnerTravelEdit(t, page);
  await tap('Assistant setup');
  await dialog.getByRole('button', { name: 'Use this trip' }).waitFor();
  resume.resolve();
  await page.getByText('Saved to cloud', { exact: true }).waitFor();
  await tap('Use this trip');
  await dialog.getByText('The selected trip changed. Reload before sharing.', { exact: true }).waitFor();
  assert.equal(await dialog.getByRole('combobox').count(), 0);
  assert.deepEqual(calls, []);
  await tap('Reload trip');
  await dialog.waitFor({ state: 'detached' });
  await page.getByLabel('Travel mode to Harbor lookout').waitFor();
  assert.equal((await load()).revision, trip.revision + 1);
});

test('guided assistant keeps the same trip dialog usable through a competing approval and inline save', async t => {
  const { page, tap, start, dialog, consentPreview, grant, assistant, trip, load, calls } =
    await guidedPhone(t, chromium, { secondStop: true });
  await start();
  await consentPreview();
  const token = await grant();
  await assistant.submit(token);
  await tap('Close');
  const resume = await holdOwnerTravelEdit(t, page);
  await start();
  await tap('Review chat proposal');
  await dialog.getByRole('button', { name: 'Approve chat proposal' }).waitFor();
  const release = Promise.withResolvers();
  t.after(() => release.resolve());
  const approval = request => request.url() === origin + '/shared/api' && request.postDataJSON().input?.input?.action === 'approve';
  await page.route(origin + '/shared/api', async route => {
    if (approval(route.request())) await release.promise;
    await route.fallback();
  });
  await Promise.all([page.waitForRequest(approval), tap('Approve chat proposal')]);
  resume.resolve();
  await page.getByText('Saved to cloud', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  assert.ok(await dialog.isVisible());
  assert.ok(await dialog.getByRole('button', { name: 'Close' }).isDisabled());
  release.resolve();
  await dialog.getByText(/The proposal is unavailable or the trip changed/).waitFor();
  assert.equal(await dialog.getByRole('button', { name: 'Approve chat proposal' }).count(), 0);
  await tap('Reload trip');
  await dialog.waitFor({ state: 'detached' });
  await page.getByLabel('Travel mode to Harbor lookout').waitFor();
  const latest = await load();
  assert.equal(latest.revision, trip.revision + 1);
  assert.equal(latest.days[0].visits[1].mode, 'walking');
  assert.equal(latest.days[1].visits.length, 0);
  assert.equal(calls.filter(action => action === 'approve').length, 1);
});

for (const engine of [chromium, webkit]) for (const dialogOpen of [false, true]) {
  test('guided assistant checks the displayed revision after a delayed inline save · ' + engine.name()
    + ' · dialog already open ' + dialogOpen, async t => {
    const { page, tap, dialog, start, consentPreview, load, trip, calls } = await guidedPhone(t, engine, { secondStop: true });
    const resume = await holdOwnerTravelEdit(t, page);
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

async function rainPlanner(t, engine = chromium, { corrupt = false, rain = 75 } = {}) {
  const assets = await buildClient(fileURLToPath(new URL('../../', import.meta.url)), { hosted: true });
  const { client, ownerUid, ownerDoc } = await setup(t, assets);
  const owner = client();
  await owner.login(ownerUid);
  const { trip, book, dayId } = gallery();
  const candidate = configureRoute(editVisit(trip, book, { time: '18:15' }), {
    stops: [{ visitId: book, latitude: 1, longitude: 2 }],
  });
  const initial = (await owner.json({ action: 'save', trip: candidate, expectedRevision: null })).trip;
  const { tripId } = initial;
  const load = async () => (await owner.json({ action: 'load', tripId })).trip;
  if (corrupt) {
    // Simulate a damaged historical row in the isolated emulator.
    const key = 'weather-' + tripId;
    const value = [{ visitId: book, context: [dayId, initial.startDate, 1, 2, 'UTC', 'evening'], entry: { rain: 130 } }];
    assert.equal((await owner.api({ action: 'putPrivate', key, revision: null, value })).status, 422);
    await ownerDoc.collection('entries').doc(key).set({ key, value, revision: randomUUID() });
  }
  const browser = await engine.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 700 }, hasTouch: true, timezoneId: 'Pacific/Honolulu',
    serviceWorkers: 'block' });
  page.setDefaultTimeout(5500);
  await page.clock.install({ time: new Date(evening) });
  await routeSession(page, owner);
  const errors = [];
  page.on('pageerror', error => errors.push(error.name));
  const urls = [];
  await page.route('https://api.open-meteo.com/**', async route => {
    urls.push(route.request().url());
    await route.fulfill({ headers: forecastHeaders, json: {
      utc_offset_seconds: 0,
      hourly_units: { time: 'unixtime', apparent_temperature: '°C', wind_speed_10m: 'km/h', precipitation_probability: '%' },
      hourly: { time: [Date.parse('2034-06-01T18:00Z') / 1000], apparent_temperature: [8], wind_speed_10m: [35],
        precipitation_probability: [rain] },
    } });
  });
  const tap = name => page.getByRole('button', { name, exact: true }).tap();
  const open = async () => {
    await page.goto(origin + '/planner/#trip=' + tripId);
    await page.getByRole('button', { name: 'Replan this day' }).waitFor();
  };
  const dialog = page.getByRole('dialog', { name: 'Replan this day' });
  const review = page.getByRole('dialog', { name: 'Review changes' });
  await open();
  await page.getByText('Weather & clothing', { exact: true }).tap();
  const allow = async () => {
    await tap('Review forecast request');
    assert.match(await page.locator('body').innerText(), /use the forecast to compare routes/);
    assert.equal(urls.length, 0);
    await page.getByLabel('Allow one request to Open-Meteo').check();
    await tap('Get forecast');
    await page.getByText(/Fetched 0 min ago/).waitFor();
  };
  const compare = async () => {
    await tap('Replan this day');
    await dialog.getByRole('combobox', { name: 'Disruption', exact: true }).selectOption('rain');
    await dialog.getByLabel('Affected stop').selectOption(book);
    await dialog.getByLabel('Extra time (min)').fill('50');
    await tap('Compare options');
  };
  async function saveElsewhere(updated) {
    const other = client();
    await other.login(ownerUid);
    return (await other.json({ action: 'save', trip: updated, expectedRevision: initial.revision })).trip;
  }
  return { page, owner, initial, load, book, dayId, open, urls, errors, dialog, review, tap, allow, compare, saveElsewhere };
}

test('disrupted day on the private planner uses one requested forecast, rechecks a stale trip and preserves payments on undo', async t => {
  const { page, owner, initial, load, book, dayId, open, urls, errors, dialog, review, tap, allow, compare } = await rainPlanner(t);
  await tap('Add weather');
  for (const [name, value] of [['age', '7'], ['temperature', '10'], ['wind', '20'], ['rain', '5']]) {
    await page.locator('dialog input[name=' + name + ']').fill(value);
  }
  await page.getByRole('dialog').getByLabel('Warm layer').check();
  await page.getByRole('dialog').getByLabel('Need accessible stops').check();
  await tap('Save weather');
  await page.getByText('Last saved weather', { exact: true }).waitFor();
  await allow();
  const forecast = page.getByRole('region', { name: 'Optional forecast' });
  // A new sample can advise on clothing while the stale manual
  // observation still prevents a rain comparison.
  assert.match(await forecast.innerText(), /From your bag · Warm layer/);
  assert.match(await forecast.innerText(), /Consider packing · Warm coat, Rain shell/);
  assert.match(await forecast.innerText(), /Check step-free access/);
  await compare();
  await dialog.getByText(/Manual weather is outdated.*Update or remove/).waitFor();
  assert.doesNotMatch(await dialog.innerText(), /Warm layer|step-free|Open-Meteo · 75%/);
  assert.equal(await dialog.getByRole('button', { name: /^Review option/ }).count(), 0);
  await tap('Close');
  await tap('Update weather');
  await page.locator('dialog input[name=age]').fill('0');
  await tap('Save weather');
  await page.getByText('Fresh manual entry', { exact: true }).waitFor();
  await forecast.getByText(/Fetched 0 min ago/).waitFor();
  await forecast.getByText(/Manual entry takes priority/).waitFor();
  assert.doesNotMatch(await forecast.innerText(), /From your bag|Consider packing|step-free/);
  await tap('Replan this day');
  await dialog.getByRole('combobox', { name: 'Disruption', exact: true }).selectOption('rain');
  await dialog.getByLabel('Affected stop').selectOption(book);
  await tap('Compare options');
  await dialog.getByRole('alert').filter({ hasText: 'Manual weather' }).waitFor();
  assert.match(await dialog.innerText(), /Manual weather.*40% rain.*Update or remove.*Weather & clothing/);
  assert.equal(await dialog.getByRole('button', { name: /^Review option/ }).count(), 0);
  await tap('Close');
  await tap('Remove weather');
  await tap('Confirm removal');
  await page.getByRole('button', { name: 'Add weather' }).waitFor();
  assert.match(await forecast.innerText(), /Consider packing · Warm layer, Warm coat, Rain shell/);
  assert.doesNotMatch(await forecast.innerText(), /From your bag|step-free/);
  assert.equal(urls.length, 1);
  await compare();
  await dialog.getByText(/Open-Meteo · 75%/).waitFor();
  await tap('Review option 1');
  await review.getByText(/Booking · Dinner/).waitFor();
  assert.doesNotMatch(await review.innerText(), /Private table|providerReference|Warm layer|step-free|packed|accessible/);
  assert.deepEqual(await load(), initial);
  await page.clock.fastForward(75000);
  await tap('Approve changes');
  await dialog.waitFor({ state: 'detached' });
  const approved = await load();
  assert.equal(approved.revision, initial.revision + 1);
  assert.equal(approved.routeData.days[0].startTime, '18:10');
  assert.deepEqual(approved.visitFacts, initial.visitFacts);
  assert.deepEqual(approved.reservations, initial.reservations);
  assert.doesNotMatch(JSON.stringify(approved), /Warm layer|step-free|Open-Meteo/);
  assert.deepEqual(approved.pendingVisits.map(visit => visit.visitId), [book]);
  assert.deepEqual(approved.days[0].visits.map(visit => visit.name), ['Gallery', 'Lookout', 'Dinner']);
  const paid = addExpense(approved, dayId, { description: 'Coffee', amountMinor: 637 });
  await owner.json({ action: 'save', trip: paid, expectedRevision: approved.revision });
  await open();
  await tap('Undo approved change');
  await tap('Undo approval');
  await page.getByRole('button', { name: 'Undo approval' }).waitFor({ state: 'detached' });
  const restored = await load();
  assert.deepEqual(restored.days, initial.days);
  assert.deepEqual(restored.expenses, paid.expenses);
  await tap('Replan this day');
  await dialog.getByLabel('Extra time (min)').fill('50');
  await tap('Compare options');
  await tap('Review option 1');
  await review.waitFor();
  const newer = addExpense(restored, dayId, { description: 'Tea', amountMinor: 360 });
  await owner.json({ action: 'save', trip: newer, expectedRevision: restored.revision });
  await tap('Approve changes');
  await review.getByRole('alert').waitFor();
  assert.deepEqual((await load()).days, initial.days);
  assert.deepEqual((await load()).expenses, newer.expenses);
  assert.equal(urls.length, 1);
  assert.doesNotMatch(urls[0], /Coffee|Bookshop|Dinner|Gallery|Warm|step-free|packed|accessible/);
  assert.deepEqual(errors, []);
});

for (const [engine, language] of [[chromium, 'en'], [webkit, 'es']]) {
  test('disrupted day distinguishes a fresh low rain forecast from missing weather · ' + language, async t => {
    const { page, tap, book, urls, errors, load, initial } = await rainPlanner(t, engine, { rain: 20 });
    const label = key => language === 'en' ? key : ownerMessages[key] ?? plannerMessages[key];
    if (language === 'es') await page.locator('#language').selectOption(language);
    await tap(label('Review forecast request'));
    await page.getByLabel(label('Allow one request to Open-Meteo')).check();
    await tap(label('Get forecast'));
    await page.getByRole('button', { name: label('Forget forecast') }).waitFor();
    await tap(label('Replan this day'));
    const dialog = page.getByRole('dialog', { name: label('Replan this day') });
    await dialog.locator('select[name=reason]').selectOption('rain');
    await dialog.locator('select[name=target]').selectOption(book);
    await tap(label('Compare options'));
    const warning = dialog.getByRole('alert').filter({ hasText: /\S/ });
    await warning.waitFor();
    assert.equal(await warning.innerText(), label('The open forecast shows less than 40% rain. Confirm that you see rain at this stop to continue.'));
    assert.ok(await warning.evaluate(node => document.activeElement === node));
    assert.equal(await dialog.locator('section.panel').count(), 0);
    assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth));
    await dialog.getByLabel(label('I see rain at this stop')).check();
    await tap(label('Compare options'));
    await dialog.getByText(label('Observed rain'), { exact: true }).waitFor();
    await dialog.locator('section.panel').first().waitFor();
    assert.equal(urls.length, 1);
    assert.deepEqual(await load(), initial);
    assert.deepEqual(errors, []);
  });
}

for (const field of ['name', 'city']) test('disrupted day reports a newer owner revision before rechecking the old rain stop · ' + field, async t => {
  const { page, tap, compare, dialog, review, initial, saveElsewhere, book, urls, load, errors } = await rainPlanner(t);
  await tap('Add weather');
  for (const [name, value] of [['age', '0'], ['temperature', '12'], ['wind', '20'], ['rain', '80']]) {
    await page.locator('dialog input[name=' + name + ']').fill(value);
  }
  await tap('Save weather');
  await page.getByText('Fresh manual entry', { exact: true }).waitFor();
  await compare();
  await dialog.getByText(/Manual weather · 80%/).waitFor();
  await tap('Review option 1');
  await review.waitFor();
  const changed = structuredClone(initial);
  changed.days[0].visits.find(item => item.visitId === book)[field] = 'Changed label';
  const latest = await saveElsewhere(changed);
  assert.equal(latest.revision, initial.revision + 1);
  assert.equal(latest.currentVersionId, initial.currentVersionId);
  await tap('Approve changes');
  const warning = review.getByRole('alert').filter({ hasText: /\S/ });
  await warning.waitFor();
  assert.equal(await warning.innerText(), 'This replan changed. Compare the day again.');
  assert.deepEqual(await load(), latest);
  await tap('Decline');
  await tap('Compare options');
  if (field === 'name') {
    await dialog.getByText(/The route changed/).waitFor();
    await tap('Compare options');
  }
  await dialog.getByText(/Manual weather · 80%/).waitFor();
  assert.equal(urls.length, 0);
  assert.deepEqual(errors, []);
});

test('disrupted day can compare again after a payment before review and another payment before approval', async t => {
  const assets = await buildClient(fileURLToPath(new URL('../../', import.meta.url)), { hosted: true });
  const { client, ownerUid } = await setup(t, assets);
  const owner = client(), other = client();
  await owner.login(ownerUid);
  await other.login(ownerUid);
  const { trip, dayId } = gallery();
  const initial = (await owner.json({ action: 'save', trip, expectedRevision: null })).trip;
  const { tripId } = initial;
  const load = async () => (await owner.json({ action: 'load', tripId })).trip;
  const pay = async (session, state, amountMinor) => (await session.json({ action: 'save',
    trip: addExpense(state, dayId, { description: 'Water', amountMinor }), expectedRevision: state.revision })).trip;
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 720 }, hasTouch: true });
  page.setDefaultTimeout(5000);
  await page.clock.install({ time: new Date(evening) });
  await routeSession(page, owner);
  let navigations = 0;
  page.on('request', request => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navigations++;
  });
  await page.goto(origin + '/planner/#trip=' + tripId);
  const tap = name => page.getByRole('button', { name, exact: true }).tap();
  const dialog = page.getByRole('dialog', { name: 'Replan this day' });
  const review = page.getByRole('dialog', { name: 'Review changes' });
  const compare = async () => {
    await tap('Compare options');
    await dialog.getByRole('button', { name: 'Review option 1' }).waitFor();
    assert.equal(await dialog.getByLabel('Extra time (min)').inputValue(), '50');
  };
  await tap('Replan this day');
  await dialog.getByLabel('Extra time (min)').fill('50');
  await compare();
  const first = await pay(other, initial, 621);
  assert.equal(first.currentVersionId, initial.currentVersionId);
  await tap('Review option 1');
  await dialog.getByText(/This replan changed/).waitFor();
  assert.equal(await review.count(), 0);
  await compare();
  await tap('Review option 1');
  await review.waitFor();
  const second = await pay(owner, first, 357);
  await tap('Approve changes');
  await review.getByRole('alert').waitFor();
  assert.deepEqual(await load(), second);
  await tap('Decline');
  await compare();
  await tap('Review option 1');
  await review.getByText(/Booking · Dinner/).waitFor();
  await tap('Approve changes');
  await dialog.waitFor({ state: 'detached' });
  const approved = await load();
  assert.equal(approved.revision, second.revision + 1);
  assert.deepEqual(approved.expenses, second.expenses);
  assert.deepEqual(approved.reservations, initial.reservations);
  assert.deepEqual(approved.visitFacts, initial.visitFacts);
  assert.equal(approved.routeData.days[0].startTime, '18:10');
  assert.equal(navigations, 1);
});

test('disrupted day ignores a superseded read and never falls back to stale options after access denial', async t => {
  const assets = await buildClient(fileURLToPath(new URL('../../', import.meta.url)), { hosted: true });
  const { client, ownerUid } = await setup(t, assets);
  const owner = client();
  await owner.login(ownerUid);
  const { trip, dayId } = gallery();
  const initial = (await owner.json({ action: 'save', trip, expectedRevision: null })).trip;
  const { tripId } = initial;
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 720 }, hasTouch: true });
  page.setDefaultTimeout(5000);
  await page.clock.install({ time: new Date(evening) });
  await routeSession(page, owner);
  await page.goto(origin + '/planner/#trip=' + tripId);
  const tap = name => page.getByRole('button', { name, exact: true }).tap();
  await tap('Replan this day');
  const dialog = page.getByRole('dialog', { name: 'Replan this day' });
  const options = dialog.getByRole('button', { name: /^Review option/ });
  const hold = Promise.withResolvers();
  let reads = 0;
  await page.route('**/planner/api', async route => {
    const request = route.request().postDataJSON();
    if (request.action !== 'load') return route.fallback();
    if (++reads === 1) {
      await hold.promise;
      return route.fulfill({ json: { trip: initial } });
    }
    if (reads === 2) return route.fulfill({ status: 403, json: {} });
    await route.fallback();
  });
  await tap('Compare options');
  await dialog.getByText('Checking the latest trip…').waitFor();
  await dialog.getByLabel('Extra time (min)').fill('30');
  await tap('Compare options');
  await dialog.getByText(/Access denied/).waitFor();
  const finished = page.waitForResponse(response => response.url().endsWith('/planner/api') && response.status() === 200);
  hold.resolve();
  await (await finished).finished();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  assert.equal(await options.count(), 0);
  assert.match(await dialog.innerText(), /Access denied/);
  const changed = configureRoute(initial, { days: [{ dayId, startTime: '17:30' }] });
  const latest = (await owner.json({ action: 'save', trip: changed, expectedRevision: initial.revision })).trip;
  await tap('Compare options');
  await dialog.getByText(/Check the date and local time/).waitFor();
  assert.equal(await dialog.getByLabel('Local time').inputValue(), '17:30');
  assert.equal(await dialog.getByLabel('Extra time (min)').inputValue(), '30');
  assert.equal(await options.count(), 0);
  await tap('Compare options');
  await dialog.getByText('Start at 18:00 · UTC').waitFor();
  await tap('Review option 1');
  await tap('Decline');
  await tap('Close');
  assert.deepEqual((await owner.json({ action: 'load', tripId })).trip, latest);
});

for (const change of ['coordinates', 'time', 'name', 'city']) {
  test('disrupted day blocks a stale forecast within the same provider hour after changing ' + change, async t => {
    const { initial, load, book, urls, errors, dialog, tap, allow, compare, saveElsewhere } = await rainPlanner(t);
    await allow();
    const updated = change === 'coordinates'
      ? configureRoute(initial, { stops: [{ visitId: book, latitude: 1.0001 }] })
      : configureRoute(editVisit(initial, book, { [change]: change === 'time' ? '18:25' : 'New town' }), initial.routeData);
    const saved = await saveElsewhere(updated);
    const target = plan => forecastTarget(weatherStops(plan, plan.days[0]).find(stop => stop.visitId === book), evening);
    assert.deepEqual(target(saved), target(initial), 'Both trips would request the same rounded forecast');
    await compare();
    if (change === 'name') {
      await dialog.getByText(/The route changed/).waitFor();
      await tap('Compare options');
    }
    const stale = dialog.getByText(/Use a fresh rain forecast/);
    await stale.or(dialog.getByText(/Open-Meteo · 75%/)).waitFor();
    assert.ok(await stale.isVisible(), 'The open forecast belongs to the previous stop');
    assert.equal(await dialog.getByRole('button', { name: /^Review option/ }).count(), 0);
    assert.doesNotMatch(await dialog.innerText(), /Open-Meteo|75%/);
    assert.equal(urls.length, 1);
    const url = new URL(urls[0]);
    assert.equal(url.searchParams.get('latitude'), '1.00');
    assert.equal(url.searchParams.get('start_hour'), '2034-06-01T18:00');
    assert.deepEqual(await load(), saved);
    assert.deepEqual(errors, []);
  });
}

for (const engine of [chromium, webkit]) {
  test('disrupted day recovers from a damaged manual weather entry using the open forecast · ' + engine.name(), async t => {
    const { page, owner, initial, load, dialog, urls, errors, tap, allow, compare } = await rainPlanner(t, engine, { corrupt: true });
    const saved = (await owner.json({ action: 'private' })).entries;
    await page.getByText(/Saved weather is unavailable/).waitFor();
    await allow();
    await compare();
    const online = dialog.getByText(/Open-Meteo · 75%/);
    await online.or(dialog.getByRole('alert').filter({ hasText: /forecast|weather/ })).waitFor();
    assert.ok(await online.isVisible(), 'A damaged manual reading must not hide a current forecast');
    await dialog.getByRole('button', { name: 'Review option 1' }).waitFor();
    await tap('Close');
    await tap('Forget forecast');
    await compare();
    await dialog.getByText(/Saved weather is unavailable/).waitFor();
    assert.equal(await dialog.getByRole('button', { name: /^Review option/ }).count(), 0);
    assert.equal(urls.length, 1);
    assert.deepEqual(await load(), initial);
    assert.deepEqual((await owner.json({ action: 'private' })).entries, saved);
    assert.deepEqual(errors, []);
  });
}

for (const engine of [chromium, webkit]) {
  test(engine.name() + ' geographic map keyboard focus follows street consent and leaves other controls alone', async t => {
    const assets = await buildClient(fileURLToPath(new URL('../../', import.meta.url)), { hosted: true });
    const { client, ownerUid } = await setup(t, assets);
    const owner = client();
    await owner.login(ownerUid);
    const { trip } = await owner.json({ action: 'save', trip: oceanRoute(), expectedRevision: null });
    const browser = await engine.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 320, height: 740 }, hasTouch: true, serviceWorkers: 'block' });
    page.setDefaultTimeout(6000);
    await routeSession(page, owner);
    const release = Promise.withResolvers();
    t.after(() => release.resolve());
    let attempts = 0;
    await page.route('https://tile.openstreetmap.org/**', async route => {
      attempts++;
      await release.promise;
      await route.fulfill({ status: 503, body: '' }).catch(() => {});
    });
    await page.goto(origin + '/planner/#trip=' + trip.tripId);
    await page.getByRole('button', { name: 'Geographic map' }).press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Route map' });
    const consent = dialog.getByRole('checkbox', { name: 'Allow street tiles for this map' });
    const start = dialog.getByRole('button', { name: 'Load street map' });
    const stop = dialog.getByRole('button', { name: 'Turn off street map' });
    const focused = locator => locator.evaluate(node => document.activeElement === node);
    const optIn = async () => {
      const before = attempts;
      await consent.focus();
      await page.keyboard.press('Space');
      // With default keyboard settings on macOS, Option-Tab includes buttons.
      await page.keyboard.press(engine === webkit && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab');
      assert.ok(await focused(start));
      assert.equal(attempts, before);
      await page.keyboard.press('Enter');
      await stop.waitFor();
      assert.ok(await focused(stop), 'Turn off receives focus when Load disappears');
    };
    await optIn();
    await page.keyboard.press('Enter');
    await consent.waitFor();
    assert.ok(await focused(consent));
    assert.equal(await consent.isChecked(), false);
    assert.ok(await start.isDisabled());
    await optIn();
    const canvas = dialog.locator('canvas');
    await canvas.focus();
    release.resolve();
    await dialog.getByText(/Street map unavailable/).waitFor();
    assert.ok(await focused(canvas), 'A tile failure must not take focus from the map');
    assert.equal(await consent.isChecked(), false);
    await optIn();
    await dialog.getByText(/Street map unavailable/).waitFor();
    assert.ok(await focused(consent), 'A hidden Turn off button must not lose focus');
    assert.equal(await consent.isChecked(), false);
    await consent.press('Space');
    await start.focus();
    await dialog.getByLabel('Map day').evaluate((picker, id) => {
      picker.value = id;
      picker.dispatchEvent(new Event('change', { bubbles: true }));
    }, trip.days[2].dayId);
    assert.ok(await start.isDisabled());
    assert.ok(await focused(consent), 'Load became disabled on a day without map points');
    assert.ok(attempts > 0);
    assert.deepEqual((await owner.json({ action: 'load', tripId: trip.tripId })).trip, trip);
  });
}

test('device grant explains a permissions-only review at planner launch in both languages', async t => {
  const device = await queuedDevice(t);
  const { page, proxy, editor, saved, read, load, guest, advance } = device;
  await editDeviceGrant(device, 'editor', true);
  advance();
  await editor.login(guest);
  await page.goto(proxy.origin + '/planner/');
  const messages = page.locator('main [role=status]');
  await messages.filter({ hasText: /Permissions changed|The trip changed/ }).waitFor();
  const key = 'Permissions changed. Review the saved visits before sending.';
  assert.ok(await page.getByText(key, { exact: true }).isVisible());
  await page.locator('#language').selectOption('es');
  await page.getByText(sharedMessages[key], { exact: true }).waitFor();
  assert.equal((await load()).revision, saved.snapshot.trip.revision);
  assert.deepEqual((await read()).pending, saved.pending);
});

test('receipt review keeps one status region and retires its confirmation on the next independent revision', async t => {
  const { page, proxy, owner, load, read } = await queuedDevice(t);
  await page.goto(proxy.origin + '/shared/');
  const status = page.locator('.device-days [role=status]');
  await status.filter({ hasText: 'Visits confirmed' }).waitFor();
  const confirmed = await load();
  await page.getByText('Revision ' + confirmed.revision, { exact: true }).waitFor({ timeout: 20000 });
  const retained = await status.elementHandle();
  await page.evaluate(key => window.dispatchEvent(new StorageEvent('storage', { key })), daysKey);
  assert.equal(await retained.evaluate(el => el.isConnected), true);
  assert.equal(await status.innerText(), 'Visits confirmed');
  const next = addExpense(confirmed, confirmed.days[0].dayId, { description: 'New water', amountMinor: 140 });
  await owner.json({ action: 'save', trip: next, expectedRevision: confirmed.revision });
  await page.getByText('Revision ' + (confirmed.revision + 1), { exact: true }).waitFor({ timeout: 20000 });
  await page.waitForFunction(key => JSON.parse(localStorage.getItem(key)).snapshot.trip.revision === 3, daysKey);
  assert.equal(await retained.evaluate(el => el.isConnected), true);
  assert.equal(await status.textContent(), '');
  assert.equal((await read()).pending, null);
});

for (const surface of ['reader', 'shared', 'paused']) {
  test('removing queued days requires an explicit decision on the ' + surface, async t => {
    const device = await queuedDevice(t);
    const { page, proxy, read, owner, load, saved } = device;
    if (surface === 'shared') {
      const current = await load();
      const trip = addExpense(current, current.days[0].dayId, { description: 'Water', amountMinor: 100 });
      await owner.json({ action: 'save', trip, expectedRevision: current.revision });
      await page.goto(proxy.origin + '/shared/');
      await page.getByText(/Review your saved visits before removing/).waitFor();
    } else if (surface === 'paused') {
      await editDeviceGrant(device, 'editor', true);
      await page.getByRole('button', { name: 'Sync now' }).click();
      await page.getByText(/Permissions changed. Sign in/).waitFor();
    }
    const control = name => page.getByRole('button', { name, exact: true });
    const remove = control('Remove saved days');
    const confirm = control('Confirm removal');
    await remove.click();
    assert.deepEqual((await read())?.pending, saved.pending);
    assert.equal(await confirm.evaluate(node => document.activeElement === node), true);
    await control('Cancel').click();
    assert.equal(await remove.evaluate(node => document.activeElement === node), true);
    assert.deepEqual((await read()).pending, saved.pending);
    await remove.click();
    await confirm.click();
    await page.waitForFunction(key => localStorage.getItem(key) === null, daysKey);
    assert.equal(await read(), null);
    assert.equal((await load()).visitFacts?.length ?? 0, 0);
  });
}

test('the sign-in gate discards a selected copy when time falls behind a later observation', async t => {
  const { page, read, proxy, advance } = await queuedDevice(t);
  await page.goto('about:blank');
  advance(31 * 60000);
  await page.addInitScript(key => {
    const saved = JSON.parse(localStorage.getItem(key));
    localStorage.setItem(key + ':clock', JSON.stringify([saved.savedAt, saved.savedAt + 3600000]));
  }, daysKey);
  await page.goto(proxy.origin + '/');
  await page.getByText(/clock moved back|Sign in again/).waitFor();
  assert.equal(await read(), null);
  assert.equal(await page.evaluate(key => localStorage.getItem(key + ':clock'), daysKey), null);
  assert.doesNotMatch(await page.locator('body').innerText(), /Seaside|Pier|Private expense/);
});

test('the connected reader requires sign-in when the session expires and retains queued work without showing the trip', async t => {
  const { page, proxy, saved, read, advance } = await queuedDevice(t);
  advance(31 * 60000);
  await page.goto(proxy.origin + '/shared/saved.html');
  await page.getByText(/Sign in again to sync/).waitFor();
  assert.equal(page.url(), proxy.origin + '/');
  assert.equal(await page.getByRole('link', { name: 'Open saved days' }).count(), 0);
  assert.doesNotMatch(await page.locator('body').innerText(), /Pier|Beach|Coast|Seaside/);
  assert.deepEqual((await read()).pending, saved.pending);
});

test('an unconfirmed delivery needs a separate removal decision and keeps its warning on cancellation', async t => {
  const { page, proxy, read, load } = await queuedDevice(t);
  proxy.dropFirstApply = true;
  await page.getByRole('button', { name: 'Sync now' }).click();
  await page.getByText(/could not confirm/).waitFor();
  const sealed = await read();
  assert.equal(sealed.sealed, true);
  await page.getByRole('button', { name: 'Remove saved days' }).click();
  await page.getByRole('button', { name: 'Confirm removal' }).waitFor();
  assert.match(await page.locator('body').innerText(), /A sent request may already be saved/);
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  assert.deepEqual(await read(), sealed);
  assert.equal((await load()).visitFacts.length, 1);
});

for (const [engine, language, reason] of [[chromium, 'en', 'delay'], [webkit, 'es', 'rain']]) {
  test('disrupted day reports completion immediately when the visit supplied the time zone · ' + language, async t => {
    const { planner } = await import('../../src/i18n/planner.mjs');
    const label = text => language === 'en' ? text : planner[text];
    const assets = await buildClient(fileURLToPath(new URL('../../', import.meta.url)), { hosted: true });
    const { client, ownerUid } = await setup(t, assets);
    const owner = client(), other = client();
    await owner.login(ownerUid);
    await other.login(ownerUid);
    const { trip, dayId, book } = gallery();
    const draft = configureRoute(trip, { days: [{ dayId, timeZone: null }] });
    const initial = (await owner.json({ action: 'save', trip: draft, expectedRevision: null })).trip;
    const { tripId } = initial;
    const browser = await engine.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 320, height: 720 }, hasTouch: true, serviceWorkers: 'block' });
    page.setDefaultTimeout(5500);
    await page.clock.install({ time: new Date(evening) });
    await routeSession(page, owner);
    await page.goto(origin + '/planner/#trip=' + tripId);
    if (language === 'es') await page.locator('#language').selectOption('es');
    const tap = name => page.getByRole('button', { name: label(name), exact: true }).tap();
    await tap('Replan this day');
    const panel = page.getByRole('dialog', { name: label('Replan this day') });
    const observed = panel.getByLabel(label('I see rain at this stop'));
    if (reason === 'rain') {
      await panel.locator('[name=reason]').selectOption(reason);
      await panel.locator('[name=target]').selectOption(book);
      await observed.check();
    }
    await panel.locator('[name=delay]').fill('50');
    await tap('Compare options');
    const options = panel.locator('section.panel');
    await options.first().waitFor();
    let done = initial;
    for (const visit of initial.days[0].visits) {
      if (initial.visitFacts.some(row => row.visitId === visit.visitId)) continue;
      done = confirmVisit(done, visit.visitId, { actualDate: initial.startDate });
    }
    const latest = (await other.json({ action: 'save', trip: done, expectedRevision: initial.revision })).trip;
    for (let attempt = 0; attempt < 2; attempt++) {
      await tap('Compare options');
      const alert = panel.getByRole('alert').filter({ hasText: /\S/ });
      await alert.waitFor();
      assert.equal(await alert.innerText(), label('This day has no unfinished stops.'));
      assert.equal(await options.count(), 0);
      assert.equal(await panel.locator('[name=delay]').inputValue(), '50');
    }
    if (reason === 'rain') {
      assert.equal(await observed.isChecked(), false);
      assert.equal(await panel.locator('[name=target] option').count(), 0);
    }
    assert.deepEqual((await owner.json({ action: 'load', tripId })).trip, latest);
  });
}

for (const outcome of ['lost approval', 'delayed approval', 'delayed decline']) {
  test('guided shared proposal expiry cannot overwrite a decision · ' + outcome, { timeout: 30000 }, async t => {
    const { page, tap, start, consentPreview, grant, assistant, calls, trip, load, owner, advance } = await guidedPhone(t, chromium);
    await start();
    await consentPreview();
    const token = await grant();
    await tap('Close');
    await assistant.submit(token);

    const action = outcome === 'delayed decline' ? 'decline' : 'approve';
    const lost = outcome === 'lost approval';
    const committed = Promise.withResolvers(), deliver = Promise.withResolvers();
    const refresh = Promise.withResolvers();
    let deciding = false;
    // Delay the reread triggered by the real loopback listener so it cannot
    // detach the panel before the proposal timer fires.
    await page.route(origin + '/shared/api', async route => {
      const body = route.request().postDataJSON();
      if (deciding && body.action === 'load') await refresh.promise;
      if (body.input?.input?.action !== action) return route.fallback();
      deciding = true;
      const result = await owner.send('/shared/api', body);
      const reply = await result.text();
      committed.resolve(result.status);
      if (lost) return route.abort();
      await deliver.promise;
      return route.fulfill({ status: result.status, contentType: 'application/json', body: reply }).catch(() => {});
    });
    try {
      await tap('Open shared view');
      await tap('Remote chat');
      await page.clock.install({ time: Date.now() });
      await tap('Use this trip');
      await page.getByRole('combobox', { name: 'Assistant provider' }).selectOption('claude-pilot');
      await tap('Review chat proposal');
      const button = page.getByRole('button', { name: action === 'approve' ? 'Approve chat proposal' : 'Decline chat proposal' });
      await button.tap();
      assert.equal(await committed.promise, 200);
      const chat = page.locator('#extensions');
      if (lost) await chat.getByText(/Approval unconfirmed/).waitFor();
      else assert.ok(await button.isDisabled());
      advance(125000);
      await page.clock.fastForward(125000);
      assert.doesNotMatch(await chat.innerText(), /proposal expired|request a fresh proposal/i);
      const reply = !lost && page.waitForResponse(response => response.url() === origin + '/shared/api'
        && response.request().postDataJSON()?.input?.input?.action === action);
      deliver.resolve();
      if (reply) assert.equal((await reply).status(), 200);
      if (lost) {
        assert.match(await chat.innerText(), /Approval unconfirmed. Check the latest itinerary first/);
        assert.ok(await chat.getByRole('button', { name: 'Check for proposals' }).isVisible());
        assert.ok(await chat.getByRole('button', { name: 'Revoke chat access' }).isVisible());
        assert.equal(await chat.getByRole('button', { name: 'Approve chat proposal' }).count(), 0);
      } else if (action === 'approve') {
        refresh.resolve();
        await page.getByText('Revision ' + (trip.revision + 1), { exact: true }).waitFor();
        assert.doesNotMatch(await chat.innerText(), /unconfirmed|proposal expired/i);
      } else {
        await chat.getByRole('button', { name: 'Check for proposals' }).waitFor();
        advance(800000);
        await page.clock.fastForward(800000);
        await chat.getByText(/Chat access expired/).waitFor();
      }
      assert.equal(calls.filter(name => name === action).length, 1);
      const latest = await load();
      if (action === 'approve') {
        assert.equal(latest.revision, trip.revision + 1);
        assert.deepEqual(latest.days.map(day => day.visits.map(item => item.visitId)), [[], [trip.days[0].visits[0].visitId]]);
        assert.deepEqual(latest.expenses, trip.expenses);
      } else assert.deepEqual(latest, trip);
    } finally {
      deliver.resolve();
      refresh.resolve();
    }
  });
}

test('saved reader direct printing shows only a localized connection hint, even with two offline days', async t => {
  const { spawnSync } = await import('node:child_process');
  const proxy = {};
  await deviceCase(t, proxy);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 700 } });
  await keepTwo(page, proxy);
  await page.locator('#language').selectOption('es');
  proxy.disconnected = true;
  await page.goto(proxy.origin + '/shared/saved.html');
  await page.locator('#saved-age').waitFor();
  assert.match(await page.locator('#reader').innerText(), /Pier/);
  assert.equal(await page.locator('link[rel=stylesheet]').getAttribute('href'), '/shared/offline-reader/style.css');
  const hint = 'Open the shared trip online to choose days and print its itinerary.';
  for (const language of ['es', 'en']) {
    if (language === 'en') await page.locator('#language').selectOption(language);
    const expected = language === 'en' ? hint : sharedMessages[hint];
    assert.equal(await page.locator('#print-itinerary').count(), 0);
    const bytes = await page.pdf({ format: 'A4', displayHeaderFooter: true });
    const extracted = spawnSync('pdftotext', ['-', '-'], { input: bytes, encoding: 'utf8' });
    if (extracted.error?.code !== 'ENOENT') {
      assert.equal(extracted.status, 0);
      assert.equal(extracted.stdout.replace(/\s+/g, ' ').trim(), expected);
    }
    assert.ok(expected);
    assert.equal(await page.locator('body').getAttribute('data-print-hint'), expected);
    assert.match(await page.locator('#reader').innerText(), /Pier/);
  }
});

for (const [entry, code] of [
  ['login', 'auth/user-disabled'], ['reader', 'auth/user-disabled'],
  ['login', 'auth/user-not-found'], ['reader', 'auth/user-not-found'],
]) test('reader isolation clears days on ' + entry + ' after ' + code, async t => {
  const { page, proxy, read, load } = await queuedDevice(t);
  proxy.accountError = code;
  if (entry === 'reader') await page.getByRole('button', { name: 'Sync now' }).click();
  else await page.goto(proxy.origin + '/');
  await page.getByText(/Access ended|Sign in again/).first().waitFor();
  assert.equal(Boolean(await read()), false);
  await page.waitForFunction(async () => !await caches.has('travel-planner-reader-v2'));
  assert.doesNotMatch(await page.locator('body').innerText(), /Seaside|Pier/);
  assert.deepEqual((await load()).visitFacts ?? [], []);
});

test('reader isolation login offers sign-in when another trip was selected before expiry', async t => {
  const { page, proxy, read, saved, advance } = await queuedDevice(t);
  await page.evaluate(key => {
    const current = JSON.parse(localStorage.getItem(key));
    localStorage.setItem(key, JSON.stringify({ ...current, paused: 'elsewhere' }));
  }, daysKey);
  advance(31 * 60000);
  await page.goto(proxy.origin + '/');
  const status = page.getByText(/Sign in again|Another trip is selected/);
  await status.waitFor();
  assert.match(await status.innerText(), /Sign in again/);
  assert.equal(await page.getByRole('link', { name: 'Open saved days' }).count(), 0);
  assert.equal((await read()).paused, 'elsewhere');
  assert.deepEqual((await read()).pending, saved.pending);
});

test('reader isolation never supplies cached reader scripts to a live page after a network failure', async t => {
  const { page, proxy, advance } = await queuedDevice(t);
  // The guest bundle imports the shared catalog during startup. Use a
  // fresh login page so a previous module evaluation cannot mask failure.
  advance(31 * 60000);
  await page.goto(proxy.origin + '/');
  await page.getByText(/Sign in again to sync saved days/).waitFor();
  await page.waitForFunction(() => navigator.serviceWorker.controller);
  proxy.disconnected = true;
  const imported = await page.evaluate(async () => {
    try { await import('/shared/i18n/shared.mjs'); return true; } catch { return false; }
  });
  assert.equal(imported, false);
  await page.goto(proxy.origin + '/');
  await page.getByRole('heading', { name: 'Seaside', exact: true }).waitFor();
  await page.getByText('Waiting to sync', { exact: true }).waitFor();
});

test('reader isolation never syncs a queue with a revoked token and removes it after confirmed membership loss', async t => {
  const { page, proxy, read, saved, editor, load, revoke } = await queuedDevice(t);
  let writes = 0;
  page.on('request', req => {
    if (req.url() === proxy.origin + '/shared/api' && req.postDataJSON()?.action === 'apply') writes++;
  });
  proxy.accountError = 'auth/id-token-revoked';
  assert.equal((await editor.send('/shared/api', { action: 'load' })).status, 401);
  await page.getByRole('button', { name: 'Sync now' }).click();
  await page.getByText(/Sign in again to sync saved days/).waitFor();
  await page.reload();
  await page.getByText(/Sign in again to sync saved days/).waitFor();
  assert.deepEqual((await read()).pending, saved.pending);
  await revoke();
  proxy.accountError = null;
  await page.reload();
  await page.waitForFunction(key => !localStorage.getItem(key), daysKey);
  await page.waitForFunction(async () => !await caches.has('travel-planner-reader-v2'));
  assert.doesNotMatch(await page.locator('body').innerText(), /Seaside|Pier/);
  assert.deepEqual((await load()).visitFacts ?? [], []);
  assert.equal(writes, 0);
});

for (const entry of ['login', 'reader']) test('reader isolation requires a new session after a token reset on ' + entry, async t => {
  const { page, proxy, read, saved, load, editor, guest, trip } = await queuedDevice(t);
  // A token reset can require a new login while the membership remains valid.
  proxy.accountError = 'auth/id-token-revoked';
  if (entry === 'reader') await page.getByRole('button', { name: 'Sync now' }).click();
  else await page.goto(proxy.origin + '/');
  const status = page.getByText(/Access ended|Sign in again/).first();
  await status.waitFor();
  assert.match(await status.innerText(), /Sign in again.*queued visits/);
  assert.deepEqual((await read()).pending, saved.pending);
  assert.deepEqual((await load()).visitFacts ?? [], []);
  proxy.accountError = null;
  await editor.login(guest);
  await editor.json({ action: 'select', tripId: trip.tripId });
  await page.goto(proxy.origin + '/shared/saved.html');
  await page.getByText('Visits confirmed', { exact: true }).waitFor();
  assert.equal((await load()).visitFacts.length, 1);
  assert.equal((await read()).pending, null);
});

for (const role of ['viewer', 'editor']) test('reader isolation login avoids inventing queued work for role ' + role, async t => {
  const proxy = {};
  const device = await deviceCase(t, proxy);
  proxy.identity = device[role];
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await keepTwo(page, proxy);
  device.advance(31 * 60000);
  await page.goto(proxy.origin + '/');
  const status = page.getByText(/Sign in again/);
  await status.waitFor();
  assert.equal(await status.innerText(), 'Sign in again to check saved days.');
  assert.doesNotMatch(await page.locator('body').innerText(), /queued|Seaside|Pier/);
  assert.equal(await page.evaluate(key => JSON.parse(localStorage.getItem(key)).pending, daysKey), null);
});

for (const entry of ['owner', 'guest', 'shared', 'reader']) test('sign-out review protects the saved batch on the ' + entry + ' page', async t => {
  const { page, proxy, owner, editor, saved, read, load, trip } = await queuedDevice(t);
  if (entry !== 'reader') {
    // Another tab can finish queuing while the online user is already
    // looking at their library. Recreate the same validated record.
    await page.evaluate(key => localStorage.removeItem(key), daysKey);
    if (entry === 'owner') {
      await owner.json({ action: 'select', tripId: trip.tripId });
      proxy.identity = owner;
    }
    await page.goto(proxy.origin + (entry === 'shared' ? '/shared/' : '/planner/'));
    await page.getByRole('button', { name: 'Sign out' }).waitFor();
    if (entry === 'shared') await page.getByText('Keep days on this device', { exact: true }).waitFor();
    if (entry === 'owner') await page.getByRole('heading', { name: 'My trips' }).waitFor();
    await page.evaluate(([key, value]) => localStorage.setItem(key, JSON.stringify(value)), [daysKey, saved]);
  }
  const signOut = page.getByRole('button', { name: 'Sign out' });
  const prompts = [];
  page.on('dialog', async dialog => {
    prompts.push(dialog.message());
    if (prompts.length === 1) await dialog.dismiss();
    else await dialog.accept();
  });
  await signOut.click();
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /unsent visits/);
  assert.deepEqual(await read(), saved);
  assert.equal((await proxy.identity.send('/shared/api', { action: 'load' })).status, 200);
  // Change the stored record at the confirmation boundary. This reproduces
  // another tab sealing the batch even when the browser pauses sibling tabs
  // for a native prompt. Both prompts and the warning use real dialogs.
  await page.evaluate(key => {
    const confirm = window.confirm;
    window.confirm = message => {
      window.confirm = confirm;
      const accepted = confirm.call(window, message);
      const current = JSON.parse(localStorage.getItem(key));
      localStorage.setItem(key, JSON.stringify({ ...current, sealed: true }));
      return accepted;
    };
  }, daysKey);
  await signOut.click();
  assert.equal(prompts.length, 3);
  assert.match(prompts[1], /unsent visits/);
  assert.match(prompts[2], /Still signed in.*another tab.*sign out again/);
  assert.deepEqual(await read(), { ...saved, sealed: true });
  assert.equal((await proxy.identity.send('/shared/api', { action: 'load' })).status, 200);
  await signOut.click();
  assert.equal(prompts.length, 4);
  assert.match(prompts[3], /already be saved/);
  if (['owner', 'guest'].includes(entry)) await page.waitForURL(proxy.origin + '/');
  else await page.getByText('Signed out', { exact: true }).waitFor();
  assert.equal(await read(), null);
  assert.equal((await proxy.identity.send('/shared/api', { action: 'load' })).status, 401);
  if (entry !== 'owner') assert.deepEqual((await load()).visitFacts ?? [], []);
});

test('an interrupted access check with no queue explains how to retry on the planner and reader', async t => {
  const proxy = {};
  await deviceCase(t, proxy);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 740 } });
  await keepTwo(page, proxy);
  proxy.unavailable = true;
  for (const path of ['/planner/', '/shared/saved.html']) {
    await page.goto(proxy.origin + path);
    const status = page.getByText(/Sync could not|Offline · showing|Could not check saved days/);
    await status.waitFor();
    assert.equal(await status.innerText(), 'Could not check saved days. Try again when connected.');
  }
  proxy.unavailable = false;
  await page.getByRole('button', { name: 'Sync now' }).click();
  await page.getByText('Saved days checked', { exact: true }).waitFor();
});

for (const shared of [false, true]) {
  test('guided consent waits for the grant reply across preview expiry · ' + (shared ? 'shared' : 'owner'), { timeout: 30000 }, async t => {
    const { page, tap, start, consentPreview, dialog, owner, calls, trip, load, advance } = await guidedPhone(t, chromium);
    const panel = shared ? page.locator('#extensions') : dialog;
    if (shared) {
      await tap('Open shared view');
      await tap('Remote chat');
    }
    await page.clock.install({ time: Date.now() });
    if (shared) {
      await tap('Use this trip');
      await panel.getByRole('combobox', { name: 'Assistant provider' }).selectOption('claude-pilot');
      await panel.getByLabel('I will use my own Claude account').check();
      await panel.getByLabel(/My client supports remote MCP/).check();
      await panel.getByLabel('Share anonymous itinerary order and fixed status').check();
      await tap('Preview chat access');
      await panel.locator('pre').waitFor();
    } else {
      await start();
      await consentPreview(false);
    }

    const committed = Promise.withResolvers(), deliver = Promise.withResolvers();
    await page.route(origin + '/shared/api', async route => {
      const body = route.request().postDataJSON();
      if (body.input?.input?.action !== 'grant') return route.fallback();
      const result = await owner.send('/shared/api', body);
      const reply = await result.text();
      committed.resolve(result.status);
      await deliver.promise;
      await route.fulfill({ status: result.status, contentType: 'application/json', body: reply }).catch(() => {});
    });
    advance(116000);
    await page.clock.fastForward(116000);
    try {
      await tap('Grant chat access');
      assert.equal(await committed.promise, 200);
      advance(5000);
      await page.clock.fastForward(5000);
      assert.doesNotMatch(await panel.innerText(), /consent preview expired|Check access|Pairing code/);
      assert.ok(await panel.getByRole('button', { name: 'Grant chat access' }).isDisabled());
    } finally { deliver.resolve(); }
    await panel.getByRole('button', { name: 'Revoke chat access' }).waitFor();
    assert.match(await panel.innerText(), /Pairing code/);
    assert.equal(calls.filter(action => action === 'grant').length, 1);
    assert.deepEqual(await load(), trip);
  });
}

for (const outcome of ['accepted', 'rejected', 'lost approval', 'revoke failed', 'revoked', 'lost revocation']) {
  test('guided assistant preserves the result after repeated dismissal · ' + outcome, async t => {
    const revoking = outcome.includes('revok') || outcome === 'lost revocation';
    const spanish = outcome === 'lost revocation';
    const op = revoking ? 'revokeAssistant' : 'approve';
    const matches = body => (body?.input?.input?.action ?? body?.action) === op;
    const drop = (body, response) => outcome.startsWith('lost ') && response.ok && matches(body);
    const { page, start, tap, consentPreview, grant, assistant, load, trip, registry, calls } =
      await guidedPhone(t, chromium, { drop });
    await start();
    await consentPreview(!revoking);
    const token = await grant();
    const dialog = page.locator('dialog.owner-assistant');
    if (spanish) {
      await tap('Close');
      await page.locator('#language').selectOption('es');
      await tap(ownerMessages['Assistant setup']);
    }
    if (!revoking) {
      await assistant.submit(token);
      await tap('Check for proposals');
      await tap('Review chat proposal');
      await dialog.getByRole('button', { name: 'Approve chat proposal' }).waitFor();
      if (outcome === 'rejected') {
        const grants = await registry.firestore.collection('trips').doc(trip.tripId).collection('assistantGrants').get();
        assert.equal(grants.size, 1);
        await grants.docs[0].ref.update({ 'active.pending.impactDigest': 'replaced' });
      }
    }
    const url = origin + (revoking ? '/planner/api' : '/shared/api');
    const pending = request => request.url() === url && matches(request.postDataJSON());
    const release = Promise.withResolvers();
    await page.route(url, async route => {
      if (!pending(route.request())) return route.fallback();
      await release.promise;
      if (outcome === 'revoke failed') return route.abort();
      return route.fallback();
    });
    const action = revoking ? 'Revoke chat access' : 'Approve chat proposal';
    try {
      await Promise.all([page.waitForRequest(pending), tap(spanish ? sharedMessages[action] : action)]);
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.ok(await dialog.isVisible(), 'A second dismissal closed a pending owner operation');
      // System back gestures can also close a modal without a cancel event.
      if (outcome !== 'accepted') {
        await dialog.evaluate(node => node.close());
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        assert.ok(await dialog.isVisible(), 'The pending operation lost its result surface');
      }
    } finally { release.resolve(); }

    if (revoking) {
      if (outcome === 'revoked') await dialog.getByText('Chat access revoked.', { exact: true }).waitFor();
      else {
        const message = 'Revocation unconfirmed. Check access to this trip again.';
        await dialog.getByText(spanish ? ownerMessages[message] : message, { exact: true }).waitFor();
        await tap(spanish ? sharedMessages['Check access'] : 'Check access');
        const notice = outcome === 'revoke failed' ? 'Chat access is active for this trip.' : 'No active chat access for this trip.';
        await dialog.getByText(spanish ? ownerMessages[notice] : notice, { exact: true }).waitFor();
      }
      if (outcome === 'revoke failed') assert.ok((await assistant.call(token)).days);
      else assert.equal(await assistant.call(token), 401);
      await tap(spanish ? plannerMessages.Close : 'Close');
    } else if (outcome !== 'accepted') {
      const message = outcome === 'rejected' ? 'The proposal is unavailable or the trip changed. Reload before approving.'
        : 'Approval unconfirmed. Check the latest itinerary before trying again.';
      await dialog.getByText(message, { exact: true }).waitFor();
      await tap('Reload trip');
    }
    await dialog.waitFor({ state: 'detached' });
    assert.equal(calls.filter(action => action === op).length, 1);
    if (revoking || outcome === 'rejected') return assert.deepEqual(await load(), trip);
    const saved = await load();
    assert.equal(saved.revision, trip.revision + 1);
    assert.deepEqual(saved.days[1].visits, trip.days[0].visits);
    await page.locator('select[name=day]').selectOption('1');
    await page.getByText('Harbor museum', { exact: true }).first().waitFor();
  });
}

for (const source of ['same day', 'UTC', 'named zone']) test('Spanish booking import keeps raw calendar data off the host and recovers one save after a lost reply · '
  + source, async t => {
  const crossing = source !== 'same day';
  const named = source === 'named zone';
  const assets = await buildClient(fileURLToPath(new URL('../../', import.meta.url)), { hosted: true });
  const { client, ownerUid } = await setup(t, assets);
  const owner = client();
  await owner.login(ownerUid);
  let plan = createTrip({ title: 'Bay', startDate: '2031-04-18', endDate: '2031-04-19',
    participants: ['River'], currency: 'USD' });
  const target = crossing ? 1 : 0;
  const name = crossing ? 'Café, North' : 'Ridge';
  plan = addVisit(plan, plan.days[target].dayId, { name, time: crossing ? '00:30' : '11:00',
    timeZone: crossing ? 'Europe/Madrid' : 'UTC' });
  plan = addVisit(plan, plan.days[1 - target].dayId, { name: 'Harbor', time: '11:00', timeZone: 'UTC' });
  const { trip } = await owner.json({ action: 'save', trip: plan, expectedRevision: null });
  const calendar = ['BEGIN:VCALENDAR', 'VERSION:2.0', ...(named ? exportHeader : ['PRODID:-//Example//Test//EN']),
    ...[name, 'Harbor'].flatMap((label, index) => ['BEGIN:VEVENT', 'SUMMARY:' + label.replace(',', '\\,'),
      'UID:private-fixture-' + index, 'DTSTAMP:20300101T100000Z',
      named && !index ? 'DTSTART;VALUE=DATE-TIME;TZID="America/New_York":20310418T183000'
        : 'DTSTART:' + (crossing && !index ? '20310418T223000Z' : '203104' + (crossing ? 18 : 18 + index) + 'T110000Z'),
      'STATUS:CONFIRMED', 'LOCATION:Private file content', ...(named ? ['DURATION:PT90M'] : []),
      'DESCRIPTION:Total: USD 12.50\\nDeposit: USD 0\\nPenalty: USD 0\\nGuests: River'
        + (crossing && !index ? '\\nCancel by: 2031-04-17 ' + (named ? '18:15' : '22:15Z') : ''), 'END:VEVENT']),
    'END:VCALENDAR'].join('\r\n');
  const bytes = Buffer.from(calendar);
  const split = bytes.indexOf('é') + 1;
  const buffer = crossing ? Buffer.concat([bytes.subarray(0, split), Buffer.from('\r\n '), bytes.subarray(split)]) : bytes;
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 375, height: 810 }, timezoneId: 'Pacific/Auckland' });
  page.setDefaultTimeout(5000);
  const writes = [], requests = [];
  page.on('request', request => requests.push([request.url(), request.postData()]));
  await routeSession(page, owner, (data, response) => {
    if (data?.action !== 'save') return false;
    writes.push({ data, status: response.status });
    return writes.length === 1;
  });
  const url = origin + '/planner/#trip=' + trip.tripId;
  const click = name => page.getByRole('button', { name, exact: true }).click();
  const dialog = page.getByRole('dialog');
  const read = async () => {
    await page.locator('#language').selectOption('es');
    await page.getByText('Reservas', { exact: true }).click();
    await click('Importar reservas');
    await page.getByLabel('Archivo de reservas').setInputFiles({ name: 'private-fixture.ics',
      mimeType: 'text/calendar', buffer });
    await click('Leer archivo');
    const include = page.getByLabel('Incluir reserva 1');
    await include.or(dialog.getByRole('alert')).first().waitFor();
    assert.ok(await include.isVisible(), 'A timed export should reach the reservation review');
    if (named) {
      await dialog.getByText(plannerMessages['Calendar times use this device’s time zone rules. Embedded offsets and rules are ignored. Verify each local time and deadline.'], { exact: true }).waitFor();
      assert.doesNotMatch(await dialog.innerText(), /Private calendar label|VTIMEZONE|RRULE/);
    }
  };
  await page.goto(url);
  await read();
  await page.getByLabel('Incluir reserva 1').check();
  assert.equal(await page.getByLabel('Coste total').first().inputValue(), '12,50');
  await click('Revisar selección');
  if (named) {
    const preview = await dialog.getByRole('status').innerText();
    assert.match(preview, /19\/04\/2031 · 00:30 · Europe\/Madrid/);
    assert.match(preview, /18\/04\/2031 00:15 Europe\/Madrid/);
  }
  await page.getByRole('checkbox', { name: /Verifiqué con el proveedor la fecha/ }).check();
  assert.equal(writes.length, 0);
  await click('Guardar reservas seleccionadas');
  await dialog.getByRole('alert').waitFor();
  assert.equal(writes[0].status, 200);
  const verified = dialog.locator('[name=verified]');
  const submit = dialog.locator('button[type=submit]');
  assert.ok(await verified.isChecked() && await submit.isEnabled());
  await verified.uncheck();
  assert.ok(await submit.isDisabled());
  await verified.check();
  assert.ok(await submit.isEnabled());
  await click('Guardar reservas seleccionadas');
  await page.waitForFunction(() => document.querySelector('dialog [role=alert]') && !document.querySelector('dialog button[type=submit]').disabled);
  assert.equal(writes.length, 2);
  assert.equal(writes[1].status, 409);
  assert.deepEqual(writes[1].data.trip.reservations, writes[0].data.trip.reservations);
  await page.reload();
  await read();
  assert.ok(await page.getByLabel('Incluir reserva 1').isDisabled());
  assert.ok(!await page.getByLabel('Incluir reserva 2').isChecked());
  const { trip: loaded } = await owner.json({ action: 'load', tripId: trip.tripId });
  assert.equal(loaded.reservations.length, 1);
  assert.equal(loaded.reservations[0].amountMinor, 1250);
  const saved = loaded.reservations[0];
  assert.equal(saved.visitId, trip.days[target].visits[0].visitId);
  if (crossing) assert.deepEqual([saved.date, saved.time, saved.timeZone, saved.deadline],
    ['2031-04-19', '00:30', 'Europe/Madrid', '2031-04-18T00:15']);
  assert.ok(requests.every(([url]) => new URL(url).origin === origin));
  assert.doesNotMatch(JSON.stringify([requests, loaded]), /private-fixture|Private file content|Private calendar label|BEGIN:VCALENDAR|PRODID|DESCRIPTION:Total|VTIMEZONE|TZOFFSET|RRULE/);
});

test('a hosted community template crosses owner sessions without copying grants or changing the source', async t => {
  const assets = await buildClient(fileURLToPath(new URL('../../', import.meta.url)), { hosted: true });
  assert.ok(!assets.has('example.js'));
  const { client, ownerUid, guest, advance } = await setup(t, assets);
  const owner = client(), second = client(), visitor = client();
  await owner.login(ownerUid);
  const base = createTrip({ title: 'Original plan', participants: ['Private traveler'], startDate: '2032-07-01', endDate: '2032-07-01', currency: 'EUR' });
  const day = base.days[0].dayId;
  const next = addVisit(base, day, { name: 'Point', note: 'Private note', city: 'Coast', estimateMinor: 7812 });
  const draft = addExpense(next, day, { description: 'Private activity', amountMinor: 8400 });
  const { trip } = await owner.json({ action: 'save', trip: draft, expectedRevision: null });
  const { tripId } = trip;
  await owner.json({ action: 'invitations', tripId, input: { action: 'invite', email: address(guest), role: 'viewer' } });
  advance();
  assert.equal((await visitor.login(guest)).status, 204);
  assert.equal((await second.login(ownerUid)).status, 204);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const open = async (client, hash = '') => {
    const page = await browser.newPage({ viewport: { width: 360, height: 740 } });
    page.setDefaultTimeout(5000);
    await routeSession(page, client);
    await page.goto(origin + '/planner/' + hash);
    return page;
  };
  const click = (page, name) => page.getByRole('button', { name, exact: true }).click();
  const source = await open(owner, '#trip=' + tripId);
  await click(source, 'Export template');
  await source.getByLabel('Public title').fill('Island day');
  await source.getByLabel('Public credit').fill('Coastal walkers');
  await source.getByRole('checkbox', { name: /checked the title/ }).check();
  const download = source.waitForEvent('download');
  await click(source, 'Download template');
  const buffer = readFileSync(await (await download).path());
  assert.doesNotMatch(buffer.toString(), /Private|Original plan|7812|8400|grant|viewer|@|tripId/);
  const target = await open(second);
  await target.locator('#library').waitFor();
  let saves = 0;
  await target.route('**/planner/api', async route => {
    const body = route.request().postDataJSON();
    if (body.action === 'save') {
      saves++;
      assert.equal(body.expectedRevision, null);
      assert.doesNotMatch(JSON.stringify(body), /Private|grant|Coastal walkers/);
      const committed = await second.send('/planner/api', body);
      await committed.text();
      assert.equal(committed.status, 200);
      return route.abort();
    }
    return route.fallback();
  });
  await target.locator('#template').setInputFiles({ name: 'local.json', mimeType: 'application/json', buffer });
  await target.locator('#preview').getByText(/Coastal walkers/).waitFor();
  assert.equal(saves, 0);
  await click(target, 'Use this template');
  await target.getByLabel('Start date').fill('2032-07-08');
  await click(target, 'Create trip');
  await target.getByRole('heading', { name: 'Island day', level: 1 }).waitFor();
  assert.equal(saves, 1);
  const copyId = new URL(target.url()).hash.slice('#trip='.length);
  assert.notEqual(copyId, tripId);
  const copy = (await owner.json({ action: 'load', tripId: copyId })).trip;
  assert.notEqual(copy.days[0].visits[0].visitId, trip.days[0].visits[0].visitId);
  assert.equal(copy.days[0].visits[0].note, '');
  assert.deepEqual(copy.expenses, []);
  const changed = updateTrip(copy, { title: 'Edited copy' });
  await second.json({ action: 'save', trip: changed, expectedRevision: copy.revision });
  assert.deepEqual((await owner.json({ action: 'load', tripId })).trip, trip);
  assert.deepEqual((await visitor.json({ action: 'list' })).trips, [{ tripId, title: trip.title, role: 'viewer' }]);
  assert.equal((await visitor.api({ action: 'select', tripId: copyId })).status, 403);
  assert.equal((await visitor.api({ action: 'select', tripId })).status, 200);
});

test('an unreadable poll has a private, explicit owner replacement path on mobile', async t => {
  const assets = await buildClient(fileURLToPath(new URL('../../', import.meta.url)), { hosted: true });
  const { client, ownerUid, tripId, registry, guest, advance } = await setup(t, assets);
  const owner = client();
  await owner.login(ownerUid);
  await owner.json({ action: 'invitations', tripId, input: { action: 'invite', email: address(guest), role: 'viewer' } });
  advance();
  const viewer = client();
  assert.equal((await viewer.login(guest)).status, 204);
  await viewer.json({ action: 'select', tripId });
  const damaged = JSON.stringify({ labels: ['Hidden result'], ballots: { member: 'Hidden ballot' } });
  await registry.update({ groupPoll: damaged });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 680 } });
  page.setDefaultTimeout(4000);
  const shared = await browser.newPage();
  shared.setDefaultTimeout(4000);
  await routeSession(shared, viewer);
  await shared.goto(origin + '/shared/');
  await shared.getByRole('button', { name: 'Group poll', exact: true }).click();
  const guestPanel = shared.locator('#group-poll');
  await guestPanel.getByRole('alert').waitFor();
  assert.doesNotMatch(await guestPanel.innerText(), /Hidden result|Hidden ballot/);
  assert.equal(await guestPanel.getByRole('button', { name: 'Replace unreadable poll' }).count(), 0);
  assert.match(await guestPanel.getByRole('alert').innerText(), /Ask the owner/);
  await routeSession(page, owner);
  const button = name => page.getByRole('button', { name, exact: true });
  await page.goto(origin + '/planner/#trip=' + tripId);
  await button('Group poll').press('Enter');
  const panel = page.locator('#group-poll');
  const error = panel.locator('[role=alert]');
  await error.waitFor();
  assert.doesNotMatch(await panel.innerText(), /Hidden result|Hidden ballot/);
  await button('Replace unreadable poll').press('Enter');
  await panel.getByLabel('Option 1').fill('Gallery');
  await panel.getByLabel('Option 2').fill('Beach');
  await panel.getByLabel('These choices are safe to share with everyone on this trip.').check();
  await button('Open poll').press('Enter');
  const consent = 'I understand that replacing this unreadable poll deletes its votes and results.';
  assert.ok(await panel.getByLabel(consent).evaluate(node => node === document.activeElement));
  assert.equal((await registry.get()).get('groupPoll'), damaged);
  await page.locator('#language').selectOption('es');
  assert.ok(await panel.getByLabel(sharedMessages[consent]).isVisible());
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await panel.getByLabel(sharedMessages[consent]).press('Space');
  await button(sharedMessages['Open poll']).press('Enter');
  await panel.getByRole('radio', { name: 'Gallery' }).waitFor();
  assert.deepEqual(JSON.parse((await registry.get()).get('groupPoll')).labels, ['Gallery', 'Beach']);
  assert.ok(await error.isHidden());
  await guestPanel.getByRole('button', { name: 'Refresh poll' }).click();
  await guestPanel.getByRole('radio', { name: 'Beach' }).waitFor();
});

async function templatePilot(t, role, engine = chromium) {
  const assets = await buildClient(fileURLToPath(new URL('../../', import.meta.url)), { hosted: true });
  const { client, ownerUid, guest, advance, tripId } = await setup(t, assets);
  const owner = client(), visitor = client();
  await owner.login(ownerUid);
  const { trip: base } = await owner.json({ action: 'load', tripId });
  const { trip, role: savedRole } = await owner.json({ action: 'save', expectedRevision: base.revision,
    trip: addVisit(base, base.days[0].dayId, { name: 'Harbor', city: 'Coast', note: 'Private note' }) });
  assert.equal(savedRole, 'owner');
  await owner.json({ action: 'invitations', tripId, input: { action: 'invite', email: address(guest), role } });
  advance();
  assert.equal((await visitor.login(guest)).status, 204);
  const browser = await engine.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 740 }, hasTouch: true, serviceWorkers: 'block' });
  page.setDefaultTimeout(6000);
  let session = owner;
  const calls = [], downloads = [];
  page.on('download', file => downloads.push(file.suggestedFilename()));
  await routeSession(page, { send(...args) {
    if (args[1]) calls.push(args[1]);
    return session.send(...args);
  } });
  const access = { action: 'templateAccess', tripId, expectedRevision: trip.revision };
  const button = name => page.getByRole('button', { name, exact: true });
  const open = () => page.goto(origin + '/planner/#trip=' + tripId);
  return { owner, visitor, trip, page, calls, access, downloads, button, open, switchAccount() { session = visitor; } };
}

for (const role of ['viewer', 'editor']) {
  test('hosted template export is absent from the actual guest library and shared trip · ' + role, async t => {
    const { visitor, trip, page, switchAccount, access } = await templatePilot(t, role);
    switchAccount();
    const exports = page.getByRole('button', { name: /Export template|Download template|Download places|Download backup/ });
    await page.goto(origin + '/planner/');
    const open = page.getByRole('button', { name: (role === 'viewer' ? 'View trip · ' : 'Open to edit · ') + trip.title });
    await open.waitFor();
    assert.equal(await exports.count(), 0);
    await open.click();
    await page.waitForURL(origin + '/shared/');
    await page.getByRole('heading', { name: trip.title, level: 1 }).waitFor();
    assert.equal(await exports.count(), 0);
    assert.equal((await visitor.send('/planner/app.js')).status, 404);
    assert.equal((await visitor.api({ action: 'load', tripId: trip.tripId })).status, 403);
    assert.equal((await visitor.api(access)).status, 403);
  });
}

test('hosted template export refuses to open from an owner tab now using a viewer session', async t => {
  const { page, open, button, switchAccount, downloads } = await templatePilot(t, 'viewer', webkit);
  await open();
  await button('Export template').waitFor();
  await page.locator('#language').selectOption('es');
  await button('Exportar plantilla').waitFor();
  switchAccount();
  await button('Exportar plantilla').press('Enter');
  await page.locator('dialog[open], [role=alert]:not([hidden])').first().waitFor();
  assert.equal(await page.locator('dialog[open]').count(), 0);
  await page.getByText(/Vuelve a abrir el viaje con la cuenta propietaria/).waitFor();
  assert.deepEqual(downloads, []);
});

test('hosted template export rechecks the account after review and denies an editor before download', async t => {
  const { page, open, button, switchAccount, downloads, calls, access } = await templatePilot(t, 'editor');
  await open();
  await button('Export template').click();
  await page.getByLabel('Public title').fill('Reviewed route');
  await page.getByRole('checkbox', { name: /checked the title/ }).check();
  switchAccount();
  await button('Download template').click();
  await page.waitForFunction(() => !document.querySelector('dialog[open]') || document.querySelector('dialog[open] [role=alert]:not([hidden])'));
  assert.deepEqual(downloads, []);
  await page.getByRole('dialog').getByText(/Reopen the trip with the owner account/).waitFor();
  assert.deepEqual(calls.filter(input => input.action === 'templateAccess'), [access, access]);
  await button('Cancel').click();
  assert.equal(await page.locator('dialog[open]').count(), 0);
});

test('hosted template export allows the protected pilot owner without sending reviewed text and rejects stale revisions', async t => {
  const { owner, trip, page, open, button, calls, access } = await templatePilot(t, 'viewer');
  await open();
  await button('Export template').waitFor();
  assert.equal(await button('Delete trip').count(), 0);
  calls.length = 0;
  await button('Export template').click();
  await page.getByLabel('Public title').fill('Reviewed route');
  await page.getByLabel('Public credit').fill('Coast walkers');
  await page.getByRole('checkbox', { name: /checked the title/ }).check();
  const download = page.waitForEvent('download');
  await button('Download template').click();
  const file = readFileSync(await (await download).path(), 'utf8');
  assert.match(file, /Reviewed route/);
  assert.doesNotMatch(file, /Private note/);
  assert.deepEqual(calls.filter(input => input.action === 'templateAccess'), [access, access]);
  assert.doesNotMatch(JSON.stringify(calls), /Reviewed route|Coast walkers|Private note|Harbor/);
  assert.deepEqual(await owner.json(access), { tripId: trip.tripId, revision: trip.revision, allowed: true });
  assert.deepEqual((await owner.json({ action: 'load', tripId: trip.tripId })).trip, trip);
  assert.equal((await owner.api({ ...access, data: 'ignored' })).status, 422);
  await owner.json({ action: 'save', trip: updateTrip(trip, { title: 'Revised trip' }), expectedRevision: trip.revision });
  assert.equal((await owner.api(access)).status, 409);
});

test('hosted template export also protects a completed trip’s places after the reviewer changes accounts', async t => {
  const { owner, trip, page, open, button, switchAccount, downloads } = await templatePilot(t, 'editor');
  await owner.json({ action: 'save', trip: setPlanning(trip, { stage: 'Completed' }), expectedRevision: trip.revision });
  await open();
  await button('Trip summary').click();
  await button('Download places').click();
  await button('Save template').waitFor();
  switchAccount();
  await button('Save template').click();
  await page.waitForFunction(() => document.querySelectorAll('dialog[open]').length < 2 || document.querySelector('dialog[open] [role=alert]:not([hidden])'));
  assert.deepEqual(downloads, []);
  await page.getByRole('dialog', { name: 'Review places' }).getByText(/Reopen the trip with the owner account/).waitFor();
});

test('hosted template export fails closed on a lost check and an expired owner session', async t => {
  const { owner, open, button, page, downloads } = await templatePilot(t, 'viewer');
  await open();
  await button('Export template').waitFor();
  let dropped = false;
  await page.route('**/planner/api', route => {
    if (dropped || route.request().postDataJSON().action !== 'templateAccess') return route.fallback();
    dropped = true;
    return route.abort();
  });
  await button('Export template').click();
  await page.getByText(/Reopen the trip with the owner account/).waitFor();
  assert.ok(dropped);
  assert.equal(await page.locator('dialog[open]').count(), 0);
  await button('Export template').click();
  await page.getByRole('checkbox', { name: /checked the title/ }).check();
  owner.expireCookie();
  await button('Download template').click();
  await page.getByRole('dialog').getByText(/Reopen the trip with the owner account/).waitFor();
  assert.deepEqual(downloads, []);
  await button('Cancel').click();
  await button('Export template').click();
  await page.getByText(/Reopen the trip with the owner account/).waitFor();
  assert.equal(await page.locator('dialog[open]').count(), 0);
});

test('hosted template export follows a saved trip and its duplicate with WebKit touch and mouse', async t => {
  const { trip, open, button, page, calls } = await templatePilot(t, 'editor', webkit);
  await open();
  await button('Edit trip').tap();
  await page.getByLabel('Trip name', { exact: true }).fill('Updated day');
  await button('Save changes').tap();
  await page.getByRole('heading', { name: 'Updated day', level: 1 }).waitFor();
  async function download(action) {
    await button('Export template')[action]();
    await page.getByRole('checkbox', { name: /checked the title/ }).check();
    const event = page.waitForEvent('download');
    await button('Download template')[action]();
    const content = readFileSync(await (await event).path(), 'utf8');
    assert.match(content, /Harbor/);
    assert.doesNotMatch(content, /Private note|Updated day|Independent route/);
  }
  await download('tap');
  await button('Duplicate trip').click();
  await page.getByLabel('Copy name', { exact: true }).fill('Independent route');
  await page.getByLabel('New start date').fill('2032-02-29');
  await button('Create private copy').click();
  await page.getByRole('heading', { name: 'Independent route', level: 1 }).waitFor();
  const id = new URL(page.url()).hash.slice('#trip='.length);
  assert.notEqual(id, trip.tripId);
  await download('click');
  const checks = calls.filter(input => input.action === 'templateAccess');
  assert.deepEqual(checks.map(({ tripId, expectedRevision }) => [tripId, expectedRevision]),
    [[trip.tripId, trip.revision + 1], [trip.tripId, trip.revision + 1], [id, 1], [id, 1]]);
});

async function holdTemplateCheck(page, owner) {
  const received = page.waitForRequest(request => request.method() === 'POST' && request.postDataJSON()?.action === 'templateAccess');
  const resume = Promise.withResolvers();
  let checks = 0;
  await page.route('**/planner/api', async route => {
    const body = route.request().postDataJSON();
    if (body.action !== 'templateAccess') return route.fallback();
    checks++;
    if (checks > 1) return route.fallback();
    const response = await owner.api(body);
    const payload = await response.text();
    await resume.promise;
    return route.fulfill({ status: response.status, contentType: 'application/json', body: payload });
  });
  return { received, resume: resume.resolve, checks: () => checks };
}

test('hosted template export ignores a delayed owner check after switching trips', async t => {
  const { owner, open, page, button, downloads } = await templatePilot(t, 'viewer');
  const other = createTrip({ title: 'New selection', relativeDays: 1 });
  await owner.json({ action: 'save', trip: other, expectedRevision: null });
  await open();
  await button('Export template').waitFor();
  const hold = await holdTemplateCheck(page, owner);
  await button('Export template').click();
  await hold.received;
  await button('My trips').click();
  await button(other.title).click();
  await page.getByRole('heading', { name: other.title, level: 1 }).waitFor();
  const reply = page.waitForResponse(response => response.request().method() === 'POST' && response.request().postDataJSON()?.action === 'templateAccess');
  hold.resume();
  await (await reply).finished();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await page.locator('dialog[open]').count(), 0);
  assert.equal(await button('Export template').count(), 0);
  assert.deepEqual(downloads, []);
});

test('hosted template export cancels if the selection loses approval during a delayed check', async t => {
  const { owner, open, page, button, downloads } = await templatePilot(t, 'editor');
  await open();
  await button('Export template').click();
  const approval = page.getByRole('checkbox', { name: /checked the title/ });
  await approval.check();
  const hold = await holdTemplateCheck(page, owner);
  await button('Download template').click();
  await hold.received;
  // Normal interaction is locked. Also simulate an already queued input
  // event that invalidates the review while the reply is pending.
  const include = page.getByLabel('Include day 1 · Stop 1');
  assert.ok(await include.evaluate(input => input.closest('.fields').inert));
  await include.evaluate(input => {
    input.checked = false;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  assert.equal(await approval.isChecked(), false);
  hold.resume();
  await page.waitForFunction(() => !document.querySelector('dialog[open]') || document.querySelector('dialog[open] [role=alert]:not([hidden])'));
  assert.deepEqual(downloads, []);
  await page.getByText('Review your selection again.').waitFor();
  await include.check();
  await approval.check();
  const download = page.waitForEvent('download');
  await button('Download template').click();
  assert.equal((await download).suggestedFilename(), 'itinerary-template.json');
});

for (const [failure, language, message] of [
  [413, 'en', 'This change is too large. Try a smaller trip or update.'],
  [422, 'es', 'The planner could not accept this change. Check the details and try again.'],
  ['dropped request', 'en', 'No response from the planner. Check your connection and reload before trying again.'],
  ['lost acceptance', 'es', 'No response from the planner. Check your connection and reload before trying again.'],
]) {
  test('hosted template copy keeps the save error and retries one identity · ' + failure, async t => {
    const assets = await buildClient(fileURLToPath(new URL('../../', import.meta.url)), { hosted: true });
    const { client, ownerUid, tripId } = await setup(t, assets);
    const owner = client();
    await owner.login(ownerUid);
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 320, height: 740 }, serviceWorkers: 'block' });
    page.setDefaultTimeout(6000);
    const label = key => language === 'en' ? key : plannerMessages[key] ?? sharedMessages[key];
    const button = key => page.getByRole('button', { name: label(key), exact: true });
    const saves = [], reads = [], results = [];
    await routeSession(page, { async send(path, input, ...args) {
      const send = () => owner.send(path, input, ...args);
      if (input?.action === 'save') {
        saves.push(input);
        if (saves.length === 1 && typeof failure === 'number') return new Response('Private error', { status: failure });
        if (saves.length === 1 && failure === 'dropped request') throw new Error('Offline');
        const response = await send();
        results.push(response.status);
        if (saves.length === 1 && failure === 'lost acceptance') {
          await response.text();
          throw new Error('Reply lost');
        }
        return response;
      }
      if (input?.action === 'load') {
        reads.push(input.tripId);
        if (reads.length === 1 && failure === 'lost acceptance') return new Response('', { status: 404 });
      }
      return send();
    } });
    await page.goto(origin + '/planner/');
    await page.locator('#library').waitFor();
    await page.locator('#language').selectOption(language);
    const template = { schemaVersion: 3, kind: 'itinerary-template', title: 'Bay walk', attribution: 'Walking group',
      days: [{ offset: 0, stops: [{ kind: 'visit', name: 'Cliffs', city: 'Coast' }] }] };
    await page.locator('#template').setInputFiles({ name: 'walk.json', mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(template)) });
    await button('Use this template').click();
    const form = page.getByRole('dialog', { name: label('Copy itinerary') });
    const date = form.getByLabel(label('Start date'));
    await date.fill('2032-08-04');
    await button('Create trip').click();
    const alert = form.getByRole('alert');
    await alert.waitFor();
    assert.equal(await alert.innerText(), label(message));
    assert.equal(await date.inputValue(), '2032-08-04');
    assert.equal(saves.length, 1);
    const id = saves[0].trip.tripId;
    assert.notEqual(id, tripId);
    assert.deepEqual(reads, typeof failure === 'number' ? [] : [id]);
    assert.equal((await owner.json({ action: 'list' })).trips.length, failure === 'lost acceptance' ? 2 : 1);
    await button('Create trip').click();
    await page.getByRole('heading', { level: 1, name: template.title }).waitFor();
    assert.equal(new URL(page.url()).hash, '#trip=' + id);
    assert.deepEqual(saves.map(input => [input.trip.tripId, input.expectedRevision]), [[id, null], [id, null]]);
    assert.deepEqual(results, failure === 'lost acceptance' ? [200, 409] : [200]);
    assert.equal((await owner.json({ action: 'list' })).trips.length, 2);
  });
}

async function pendingTemplateReview(t, { completed = false, engine = chromium, spanish = false, keyboard = false } = {}) {
  const pilot = await templatePilot(t, 'editor', engine);
  const { owner, open, button, page, trip } = pilot;
  if (completed) {
    await owner.json({ action: 'save', trip: setPlanning(trip, { stage: 'Completed' }), expectedRevision: trip.revision });
  }
  const label = key => spanish ? plannerMessages[key] : key;
  await open();
  await button('Export template').waitFor();
  if (spanish) await page.locator('#language').selectOption('es');
  if (completed) await button(label('Trip summary')).click();
  const opener = button(label(completed ? 'Download places' : 'Export template'));
  const review = page.getByRole('dialog', { name: label(completed ? 'Review places' : 'Export template') });
  const hold = await holdTemplateCheck(page, owner);
  if (keyboard) await opener.press('Enter');
  else await opener.click();
  await hold.received;
  const element = await opener.elementHandle();
  const release = async () => {
    hold.resume();
    await page.waitForFunction(control => !control.hasAttribute('aria-busy'), element);
  };
  return { ...pilot, opener, review, release, checks: hold.checks, label };
}

for (const completed of [false, true]) {
  const action = completed ? 'Download places' : 'Export template';
  test('hosted template export still opens after a background click · ' + action, async t => {
    const { page, opener, review, release, checks, label } = await pendingTemplateReview(t,
      { completed, engine: completed ? webkit : chromium, spanish: completed });
    const background = page.locator(completed ? 'dialog[open] h2' : '#workspace > .summary');
    await background.click();
    assert.equal(await opener.evaluate(control => document.activeElement === control), false);
    await release();
    assert.equal(await review.count(), 1);
    await review.getByRole('button', { name: label('Cancel'), exact: true }).click();
    await page.waitForFunction(control => document.activeElement === control, await opener.elementHandle());
    assert.equal(checks(), 1);
  });

  test('hosted template export reports a pause when keyboard focus moves · ' + action, async t => {
    const { page, opener, review, release, checks, label, button } = await pendingTemplateReview(t,
      { completed, keyboard: true, spanish: completed });
    await page.keyboard.press('Shift+Tab');
    const next = completed ? page.getByLabel(label('Private reflection')) : button('Download backup');
    const focused = () => next.evaluate(control => control === document.activeElement);
    assert.ok(await focused());
    await release();
    assert.equal(await review.count(), 0);
    assert.ok(await focused());
    const status = page.getByRole('status').filter({ hasText: completed ? /Revisión en pausa/ : /Review paused/ });
    assert.equal(await status.count(), 1);
    assert.ok(await status.isVisible());
    assert.ok((await status.innerText()).includes(label(action)));
    assert.equal(await opener.getAttribute('aria-describedby'), await status.getAttribute('id'));
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await review.waitFor();
    assert.equal(checks(), 2);
  });
}

test('hosted template export never covers a different editor or reuses a paused authorization', async t => {
  const { page, opener, review, release, button, switchAccount, downloads } = await pendingTemplateReview(t);
  await button('Edit trip').click();
  const editor = page.getByRole('dialog', { name: 'Edit trip' });
  await editor.waitFor();
  await release();
  assert.equal(await review.count(), 0);
  assert.ok(await editor.evaluate(node => node.contains(document.activeElement)));
  await editor.getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('status').filter({ hasText: /Review paused/ }).waitFor();
  switchAccount();
  await opener.press('Enter');
  await page.getByText(/Reopen the trip with the owner account/).waitFor();
  assert.equal(await page.getByText(/Review paused/).count(), 0);
  assert.equal(await review.count(), 0);
  assert.deepEqual(downloads, []);
});

test('hosted template export remembers an intervening editor after it closes', async t => {
  const { page, review, release, button } = await pendingTemplateReview(t);
  await button('Edit trip').click();
  await page.getByRole('dialog', { name: 'Edit trip' }).getByRole('button', { name: 'Cancel' }).click();
  await page.locator('#workspace > .summary').click();
  await release();
  assert.equal(await review.count(), 0);
  await page.getByRole('status').filter({ hasText: /Review paused/ }).waitFor();
});

for (const [operation, loss] of [['approve', 'denied'], ['revokeAssistant', 'missing'], ['grant', 'expired']]) {
  test('guided assistant retires pending access on a foreground restriction · ' + loss, async t => {
    const { page, tap, start, consentPreview, grant, assistant, owner, trip, calls, advance } = await guidedPhone(t, chromium);
    await start();
    await consentPreview(operation === 'approve');
    if (operation !== 'grant') {
      const token = await grant();
      if (operation === 'approve') {
        await assistant.submit(token);
        await tap('Check for proposals');
        await tap('Review chat proposal');
      }
    }
    const active = page.locator('dialog.owner-assistant');
    const opener = page.locator('#workspace button').filter({ hasText: 'Assistant setup' });
    const received = Promise.withResolvers(), release = Promise.withResolvers();
    const url = operation === 'revokeAssistant' ? '/planner/api' : '/shared/api';
    const matches = request => request.url() === origin + url &&
      (request.postDataJSON().input?.input?.action ?? request.postDataJSON().action) === operation;
    await page.route(origin + url, async route => {
      if (!matches(route.request())) return route.fallback();
      const response = await owner.send(url, route.request().postDataJSON());
      const body = await response.text();
      received.resolve(response.status);
      await release.promise;
      await route.fulfill({ status: response.status, contentType: 'application/json', body });
    });
    const requests = [];
    try {
      const label = { approve: 'Approve chat proposal', revokeAssistant: 'Revoke chat access', grant: 'Grant chat access' };
      await Promise.all([page.waitForRequest(matches), tap(label[operation])]);
      assert.equal(await received.promise, 200);
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      assert.ok(await active.isVisible());
      if (loss === 'expired') advance(31 * 60000);
      await page.route(origin + '/planner/api', route => {
        const { action } = route.request().postDataJSON();
        requests.push(action);
        if (action !== 'load' || loss === 'expired') return route.fallback();
        if (loss === 'missing') return route.fulfill({ json: { trip: null } });
        return route.fulfill({ status: 403 });
      });
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await page.locator('main.access-restricted').waitFor();
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.equal(await active.count(), 0, 'Access loss must retire the private dialog even while it is busy');
      assert.doesNotMatch(await page.locator('body').innerText(), /Hidden shore|Harbor museum|Private shuttle|Pairing code/);
      const finished = page.waitForResponse(response => matches(response.request()));
      release.resolve();
      await (await finished).finished();
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      // A queued activation of a hidden opener must not recreate the panel.
      await opener.evaluate(node => node.click());
      assert.equal(await active.count(), 0);
      assert.doesNotMatch(await page.locator('body').innerText(), /Hidden shore|Harbor museum|Private shuttle|Pairing code/);
      assert.deepEqual(requests, ['load']);
      assert.equal(calls.at(-1), operation);
      assert.equal(calls.filter(action => action === operation).length, 1);
      if (loss === 'expired') {
        await tap('Sign in again');
        await page.waitForURL(origin + '/#trip=' + trip.tripId);
      } else {
        await page.getByRole('button', { name: 'Check again' }).waitFor();
        assert.equal(await page.getByRole('button', { name: 'Sign in again' }).count(), 0);
      }
    } finally { release.resolve(); }
  });
}
