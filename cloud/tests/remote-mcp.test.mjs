import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer, request as httpRequest } from 'node:http';
import { bookshop } from '../../tests/recovery-fixture.mjs';
import { chromium } from 'playwright-core';
import { createSyncHandler } from '../sync-handler.mjs';
import { createPrivateFileHandler } from '../files.mjs';
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { generateKeyPair, exportJWK, SignJWT } from 'jose';
import { createEmulatorAccess } from '../access.mjs';
import { createCloudTrips, baseOf } from '../plans.mjs';
import { createRemoteMcp } from '../remote-mcp.mjs';
import { createLibrary } from '../library.mjs';
import { saveTask } from '../../src/domain/checklist.mjs';
import { saveReservation } from '../../src/domain/reservations.mjs';
import { addVisit, createTrip } from '../../src/domain/trips.mjs';

const projectId = process.env.GCLOUD_PROJECT;
assert.equal(projectId, 'demo-planner-test');
assert.match(process.env.FIRESTORE_EMULATOR_HOST, /^127\.0\.0\.1:\d+$/);
const app = initializeApp({ projectId }, 'remote-mcp-test');
after(() => deleteApp(app));
const db = getFirestore(app);
const access = createEmulatorAccess({ app, verifyIdToken: async uid =>
  ({ uid, email_verified: true, firebase: { sign_in_provider: 'password' } }) });
const plans = createCloudTrips(access);
const resource = 'https://planner.invalid/mcp';
const issuer = 'https://login.invalid';
const { publicKey, privateKey } = await generateKeyPair('ES256');
const config = {
  enabled: true, issuer, resource, access, bindingKey: randomBytes(32), clients: ['phone', 'tablet'],
  jwks: { keys: [{ ...await exportJWK(publicKey), kid: 'test' }] },
};
const server = createRemoteMcp(config);
const read = 'get_trip_context', preview = 'preview_trip_changes', submit = 'submit_trip_proposal';
const fields = { dates: false, times: false, costs: false, proposals: true };
const seconds = () => Math.floor(Date.now() / 1000);
async function sign(claims, overrides = {}, key = privateKey) {
  const iat = seconds();
  return new SignJWT({ ...claims, iat, jti: crypto.randomUUID(), exp: iat + 240, iss: issuer, aud: resource, ...overrides })
    .setProtectedHeader({ alg: 'ES256', kid: 'test', typ: 'at+jwt' }).sign(key);
}

async function rpc(token, method, params = {}, service = server, headers = {}) {
  return service.handle(new Request(resource, {
    method: 'POST', headers: {
      'content-type': 'application/json', accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2025-06-18', ...(token && { authorization: 'Bearer ' + token }), ...headers,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  }));
}

async function tool(token, name, args = {}, service = server) {
  const res = await rpc(token, 'tools/call', { name, arguments: args }, service);
  const body = await res.text();
  assert.doesNotMatch(body, /Canary|Harbor|Private|providerReference|payerId|amountMinor|description/);
  if (res.status !== 200) throw new Error('Denied');
  const { result } = JSON.parse(body);
  if (result?.isError || !result?.content) throw new Error('Denied');
  return JSON.parse(result.content[0].text);
}

async function fixture(role = 'editor') {
  const source = createTrip({ title: 'Canary', relativeDays: 2, participants: ['Private traveler'] });
  const plan = addVisit(source, source.days[0].dayId, { name: 'Harbor', note: 'Private', location: 'Canary' });
  const { trip } = await plans.migrate('owner', plan);
  return invited(trip, role);
}

async function invited(trip, role, permissions) {
  const { tripId } = trip;
  const invite = async () => {
    const invitation = await access.issueInvitation('owner', tripId,
      { recipientUid: 'guest', role, ...(permissions && { permissions }) });
    await access.redeemInvitation('guest', tripId, invitation.code);
  };
  await invite();
  const native = (action, details = {}, service = server, token = 'guest') =>
    service.extension({ token, tripId, input: { clientId: 'phone', action, ...details } });
  const grant = async (selected = fields) => {
    const draft = await native('preview', { fields: selected });
    assert.doesNotMatch(JSON.stringify(draft), /Harbor|Canary|Private|2034/);
    await native('grant', { consentId: draft.consentId });
    const claims = await server.authorization({ token: 'guest', tripId, clientId: 'phone' });
    assert.ok(!JSON.stringify(claims).includes(tripId));
    assert.notEqual(claims.sub, 'guest');
    assert.equal('trip_id' in claims, false);
    const token = await sign(claims);
    assert.deepEqual(await tool(token, read), draft.context);
    return { claims, token };
  };
  return { tripId, trip, native, grant, invite };
}

async function pending(token) {
  const { baseRevision, days: [a, b] } = await tool(token, read);
  const operation = { type: 'moveVisit', visitId: a.visits[0].visitId, dayId: b.dayId };
  const { candidates } = await tool(token, preview, { baseRevision, operations: [operation] });
  assert.equal(candidates.length, 1);
  const args = { baseRevision, candidateId: candidates[0].candidateId, idempotencyKey: 'once' };
  await assert.rejects(tool(token, submit, { ...args, candidateId: 'unknown' }));
  assert.deepEqual(await tool(token, submit, args, createRemoteMcp(config)), { status: 'pending' });
  assert.deepEqual(await tool(token, submit, args), { status: 'pending' });
  return args;
}

test('the resource stays disabled by default and advertises only the configured secure issuer', async () => {
  assert.equal(createRemoteMcp(), null);
  assert.throws(() => createRemoteMcp({ ...config, bindingKey: undefined }));
  assert.throws(() => createRemoteMcp({ ...config, resource: 'http://planner.invalid/mcp' }));
  const metadata = 'https://planner.invalid/.well-known/oauth-protected-resource/mcp';
  const res = await server.handle(new Request(metadata));
  assert.equal(res.status, 200);
  const value = await res.json();
  assert.equal(value.resource, resource);
  assert.deepEqual(value.authorization_servers, [issuer]);
  assert.deepEqual(value.bearer_methods_supported, ['header']);
  const denied = await rpc(null, 'tools/list');
  assert.equal(denied.status, 401);
  assert.ok(denied.headers.get('www-authenticate').includes(metadata));
  assert.equal((await rpc(null, 'tools/list', {}, server, { origin: 'https://other.invalid' })).status, 403);
  await assert.rejects(server.authorization({ token: 'guest', tripId: 'local-only', clientId: 'phone' }));
});

test('OAuth claims, trip membership, client and scope all constrain each tool call', async () => {
  const { tripId, grant, native } = await fixture('viewer');
  await assert.rejects(native('preview', { fields }));
  await assert.rejects(server.authorization({ token: 'guest', tripId, clientId: 'phone' }));
  const { claims, token } = await grant({ ...fields, proposals: false });
  const initialized = await rpc(token, 'initialize', { protocolVersion: '2025-06-18' });
  assert.equal((await initialized.json()).result.protocolVersion, '2025-06-18');
  const tools = (await (await rpc(token, 'tools/list')).json()).result.tools;
  assert.deepEqual(tools.map(item => item.name), [read, preview, submit]);
  for (const name of [preview, submit, 'approve', 'undo', 'save', 'book', 'pay']) {
    await assert.rejects(tool(token, name, { marker: 'Canary' }));
  }
  const another = await fixture();
  const foreign = await another.grant();
  for (const invalid of [
    { exp: seconds() - 1 }, { exp: seconds() + 7200 }, { iat: seconds() + 120 }, { aud: issuer },
    { iss: resource }, { sub: 'owner' }, { client_id: 'tablet' }, { trip_id: another.tripId },
    { binding: foreign.claims.binding + 'changed' }, { scope: 'unrelated' }, { grant_id: 'stale' }, { scope: 'trip:read trip:propose' },
  ]) await assert.rejects(tool(await sign(claims, invalid), read));
  const otherKey = (await generateKeyPair('ES256')).privateKey;
  await assert.rejects(tool(await sign(claims, {}, otherKey), read));
  await native('revoke');
  await assert.rejects(tool(token, read));
});

test('a phone proposal is inert until the traveler approves, even across worker restarts and lost replies', async () => {
  const { grant, tripId, native, trip } = await fixture();
  const { token } = await grant();
  await pending(token);
  assert.deepEqual((await plans.load('owner', tripId)).trip, trip);
  const review = await native('review');
  assert.ok(review.pendingId && review.impactDigest);
  const input = { pendingId: review.pendingId, impactDigest: review.impactDigest, key: 'commit' };
  await assert.rejects(native('approve', { ...input, impactDigest: 'other' }));
  await assert.rejects(native('approve', { ...input, approve: true }));
  const other = createRemoteMcp(config);
  const outcomes = await Promise.all([native('approve', input, other), native('approve', input)]);
  assert.equal(outcomes.filter(result => result.replayed).length, 1);
  assert.equal((await native('approve', input, other)).replayed, true);
  const latest = (await plans.load('owner', tripId)).trip;
  assert.equal(latest.revision, trip.revision + 1);
  assert.equal(latest.days[1].visits[0].visitId, trip.days[0].visits[0].visitId);
  assert.equal((await db.collection('trips').doc(tripId).collection('versions').get()).size, 2);
  await assert.rejects(tool(token, read));
});

test('a closed approval transaction can recover only an exact live receipt without another write', async () => {
  const { grant, tripId, native, trip } = await fixture();
  await pending((await grant()).token);
  const { pendingId, impactDigest } = await native('review');
  const input = { pendingId, impactDigest, key: 'recover-receipt' };
  let edits = 0;
  // Inject a closed transaction at the storage boundary. All receipt checks
  // and the competing worker's approval still use the real emulator.
  const interrupted = createRemoteMcp({ ...config, access: {
    ...access,
    async withTrip(token, id, permission, work) {
      if (permission === 'edit') {
        edits++;
        throw Object.assign(new Error('3 INVALID_ARGUMENT: Transaction is invalid or closed.'), {
          code: 3, details: 'Transaction is invalid or closed.',
        });
      }
      return access.withTrip(token, id, permission, work);
    },
  } });
  await assert.rejects(native('approve', input, interrupted));
  assert.equal((await plans.load('owner', tripId)).trip.revision, trip.revision);
  const result = await native('approve', input);
  assert.equal(result.replayed, false);
  assert.deepEqual(await native('approve', input, interrupted), { replayed: true, revision: trip.revision + 1 });
  await assert.rejects(native('approve', { ...input, key: 'different' }, interrupted));
  await assert.rejects(native('approve', { ...input, impactDigest: 'other' }, interrupted));
  await native('revoke');
  await assert.rejects(native('approve', input, interrupted));
  assert.equal(edits, 5);
  const log = await plans.history('guest', tripId, { topic: 'itinerary', before: null });
  assert.deepEqual(log.entries.map(row => row.revision), [trip.revision + 1, trip.revision]);
  assert.equal(log.entries[0].author, 'editor');
  assert.equal(log.entries[0].changes[0].operation, 'approved');
  assert.doesNotMatch(JSON.stringify(log), /pendingId|key|Harbor|Canary|Private/);
  assert.equal((await plans.load('owner', tripId)).trip.revision, trip.revision + 1);
});

test('revocation, rejoining and another device editing all invalidate old pending changes', async () => {
  for (const cause of ['revoke', 'rejoin', 'conflict', 'decline']) {
    const { trip, grant, native, tripId, invite } = await fixture();
    const { token } = await grant();
    await pending(token);
    const { pendingId, impactDigest } = await native('review');
    if (cause === 'revoke') await native('revoke');
    if (cause === 'rejoin') {
      await access.revoke('owner', tripId, 'guest');
      assert.equal((await db.collection('trips').doc(tripId).collection('assistantGrants').get()).size, 0);
      await assert.rejects(tool(token, read));
      await invite();
    }
    if (cause === 'decline') await native('decline', { pendingId });
    if (cause === 'conflict') {
      await plans.apply('owner', tripId, { key: 'other', base: baseOf(trip), operation: {
        type: 'complete', visitId: trip.days[0].visits[0].visitId, actualDate: '2034-01-02',
      } });
    }
    if (cause !== 'decline') await assert.rejects(tool(token, read));
    const request = { pendingId, impactDigest, key: 'once' };
    const unavailable = /Assistant access unavailable/;
    if (cause === 'conflict') {
      await assert.rejects(native('approve', { ...request, pendingId: 'other' }), unavailable);
      await assert.rejects(native('approve', { ...request, impactDigest: 'other' }), unavailable);
      const expired = createRemoteMcp({ ...config, access: createEmulatorAccess({
        app, now: () => Date.now() + 180000, verifyIdToken: async uid =>
          ({ uid, email_verified: true, firebase: { sign_in_provider: 'password' } }),
      }) });
      await assert.rejects(native('approve', request, expired), unavailable);
      await assert.rejects(native('approve', request), { status: 409 });
    } else await assert.rejects(native('approve', request), unavailable);
    assert.equal((await plans.load('owner', tripId)).trip.days[1].visits.length, 0);
  }
});

async function mobilePair(t, setup = fixture) {
  const { tripId, trip, native } = await setup();
  const http = createServer();
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  const origin = 'http://127.0.0.1:' + http.address().port;
  let available = true;
  const sessions = new Map([['phone=first', 'guest'], ['phone=second', 'owner']]);
  const handler = createSyncHandler({
    origin, access, session: req => ({ token: sessions.get(req.headers.cookie), tripId }),
    signOut: req => sessions.delete(req.headers.cookie),
    extensions: {
      privateFiles: createPrivateFileHandler({ enabled: true, access }),
      remoteMcp: context => {
        if (!available) throw new Error('Unavailable');
        return server.extension(context);
      },
    },
  });
  http.on('request', handler);
  const browser = await chromium.launch();
  t.after(async () => { await browser.close(); http.closeAllConnections(); http.close(); });
  const errors = [];
  async function device(name) {
    const context = await browser.newContext({ viewport: { width: 360, height: 810 }, hasTouch: true });
    await context.addCookies([{ url: origin, name: 'phone', value: name, httpOnly: true, sameSite: 'Strict' }]);
    const page = await context.newPage();
    page.setDefaultTimeout(6000);
    page.on('pageerror', e => errors.push(e.name));
    page.on('request', request => { if (new URL(request.url()).origin !== origin) errors.push('External request'); });
    await page.goto(origin + '/shared/');
    await page.getByText('Harbor', { exact: true }).waitFor();
    return page;
  }
  const first = await device('first'), second = await device('second');
  const tap = name => first.getByRole('button', { name, exact: true }).tap();
  t.after(() => assert.deepEqual(errors, []));
  return { first, second, tap, tripId, trip, native, disconnectChat() { available = false; } };
}

async function grantFromPhone({ first, tap, tripId }) {
  await first.getByLabel('Allow proposals').check();
  await tap('Preview chat access');
  await first.locator('#extensions pre').waitFor();
  assert.doesNotMatch(await first.locator('#extensions pre').innerText(), /Harbor|Private|Canary/);
  await tap('Grant chat access');
  await first.getByRole('button', { name: 'Revoke chat access' }).waitFor();
  const claims = await server.authorization({ token: 'guest', tripId, clientId: 'phone' });
  return sign(claims);
}

test('two isolated mobile viewports see exactly one change after explicit traveler approval', { timeout: 30000 }, async t => {
  const phones = await mobilePair(t);
  const { first, second, tap, tripId, trip, disconnectChat } = phones;
  await tap('Remote chat');
  const token = await grantFromPhone(phones);
  await pending(token);
  await tap('Check for proposals');
  await first.getByRole('button', { name: 'Review chat proposal' }).waitFor();
  // A connection loss unmounts chat. Temporary limits during reconnection
  // must not strand the page or force a second grant or submission.
  await first.context().setOffline(true);
  await first.getByText(/Offline · last confirmed plan/).waitFor();
  assert.equal(await first.getByRole('button', { name: 'Review chat proposal' }).count(), 0);
  const failures = [429, 408];
  await first.route('**/shared/api', route => {
    if (failures.length && route.request().postDataJSON().action === 'load') {
      return route.fulfill({ status: failures.shift(), headers: { 'Retry-After': '1' } });
    }
    return route.continue();
  });
  await first.context().setOffline(false);
  await first.getByText('Confirmed', { exact: true }).waitFor();
  assert.equal(failures.length, 0);
  await tap('Remote chat');
  await tap('Review chat proposal');
  await first.getByRole('button', { name: 'Approve chat proposal' }).waitFor();
  assert.match(await first.locator('#extensions').innerText(), /Harbor/);
  assert.ok(await first.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const days = second.locator('#plan section');
  assert.equal(await days.first().locator('article').count(), 1);
  assert.equal(await days.nth(1).locator('article').count(), 0);
  await tap('Approve chat proposal');
  await days.nth(1).getByText('Harbor', { exact: true }).waitFor();
  assert.equal(await days.first().locator('article').count(), 0);
  assert.equal(await days.nth(1).locator('article').count(), 1);
  assert.equal((await plans.load('owner', tripId)).trip.revision, trip.revision + 1);
  disconnectChat();
  await second.getByRole('button', { name: 'Remote chat', exact: true }).tap();
  await second.getByText(/Continue planning manually/).waitFor();
  await second.getByRole('button', { name: 'Add activity for day 1' }).tap();
  await second.getByLabel('Activity name').fill('Walk');
  await second.getByRole('button', { name: 'Save activity' }).tap();
  await first.locator('#plan').getByText('Walk', { exact: true }).waitFor();
});

async function reviewFromPhone(phones) {
  const token = await grantFromPhone(phones);
  await pending(token);
  await phones.tap('Check for proposals');
  await phones.tap('Review chat proposal');
  await phones.first.getByRole('button', { name: 'Approve chat proposal' }).waitFor();
  return token;
}

async function renameFromSecondPhone({ second, first }, before, after) {
  const tap = name => second.getByRole('button', { name, exact: true }).tap();
  await tap('Rename ' + before);
  await second.getByLabel('Activity name').fill(after);
  await tap('Save activity');
  // Include one authorization heartbeat if the rename hint is missed.
  await first.locator('#plan').getByText(after, { exact: true }).waitFor({ timeout: 20000 });
}

test('a shared edit discards an open chat review and requires a new grant and proposal', async t => {
  const phones = await mobilePair(t);
  const { first, tap, second, tripId, trip, native } = phones;
  const chat = first.locator('#extensions');
  let grants = 0;
  first.on('request', req => {
    if (req.method() !== 'POST') return;
    const body = req.postDataJSON();
    if (body.action === 'extension' && body.input.name === 'remoteMcp' && body.input.input.action === 'grant') {
      grants++;
    }
  });
  await tap('Remote chat');
  const oldToken = await reviewFromPhone(phones);
  const { pendingId, impactDigest } = await native('review');
  assert.match(await chat.innerText(), /Harbor/);
  await renameFromSecondPhone(phones, 'Harbor', 'East pier');
  const notice = chat.getByRole('status').filter({ hasText: /shared plan changed/i });
  await notice.waitFor();
  assert.match(await notice.innerText(), /Grant chat access.*new proposal/i);
  assert.doesNotMatch(await chat.innerText(), /Harbor|Canary|Approve chat proposal|Review chat proposal/);
  assert.doesNotMatch(await second.locator('#extensions').innerText(), /shared plan changed/i);
  await assert.rejects(tool(oldToken, read));
  await assert.rejects(native('approve', { pendingId, impactDigest, key: 'old-review' }));
  await tap('Remote chat');
  await first.getByLabel('Allow proposals').waitFor();
  assert.ok(await notice.isVisible());
  assert.ok(await first.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.equal(await first.getByLabel('Allow proposals').isChecked(), false);
  assert.equal(await chat.locator('input:checked').count(), 0);
  assert.equal(grants, 1);
  await assert.rejects(server.authorization({ token: 'guest', tripId, clientId: 'phone' }));
  const updated = await reviewFromPhone(phones);
  assert.equal(grants, 2);
  assert.equal(await notice.count(), 0);
  assert.match(await chat.innerText(), /East pier/);
  assert.doesNotMatch(await chat.innerText(), /Harbor|Private/);
  assert.equal((await plans.load('owner', tripId)).trip.days[1].visits.length, 0);

  // The listener can deliver our committed revision before HTTP acknowledges it.
  const ack = Promise.withResolvers();
  await first.route('**/shared/api', async route => {
    const data = route.request().postDataJSON();
    if (data.action !== 'extension' || data.input.input.action !== 'approve') return route.continue();
    const response = await route.fetch();
    await ack.promise;
    return route.fulfill({ response });
  });
  const reply = first.waitForResponse(res => res.request().postDataJSON()?.input?.input?.action === 'approve');
  try {
    await tap('Approve chat proposal');
    await first.getByText('Revision ' + (trip.revision + 2), { exact: true }).waitFor();
    assert.equal(await notice.count(), 0);
  } finally { ack.resolve(); }
  assert.equal((await reply).status(), 200);
  await second.locator('#plan section').nth(1).getByText('East pier', { exact: true }).waitFor();
  assert.equal(await notice.count(), 0);
  await assert.rejects(tool(updated, read));
  assert.equal((await plans.load('owner', tripId)).trip.revision, trip.revision + 2);
  assert.deepEqual(await first.evaluate(() => [localStorage.length, sessionStorage.length]), [0, 0]);
});

for (const listenerFirst of [true, false]) {
  const order = listenerFirst ? 'after' : 'before';
  test('a lost approval response ' + order + ' the live update asks for verification without another proposal', async t => {
    const phones = await mobilePair(t);
    const { first, second, tap, tripId } = phones;
    await tap('Remote chat');
    await reviewFromPhone(phones);
    const forward = Promise.withResolvers();
    const release = Promise.withResolvers();
    const approvals = [];
    await first.route('**/shared/api', async route => {
      const { action, input } = route.request().postDataJSON();
      if (action === 'load' && !listenerFirst) await release.promise;
      if (action !== 'extension' || input.input.action !== 'approve') return route.continue();
      if (listenerFirst) await forward.promise;
      const response = await route.fetch();
      approvals.push(response.status());
      if (listenerFirst) await release.promise;
      return route.abort();
    });
    const chat = first.locator('#extensions');
    const notice = chat.getByRole('status').filter({ hasText: /approval.*unconfirmed/i });
    const open = chat.getByRole('button', { name: 'Remote chat', exact: true });
    try {
      await tap('Approve chat proposal');
      if (listenerFirst) {
        await tap('Close chat settings');
        assert.ok(await open.isDisabled());
        forward.resolve();
        await first.getByText('Revision 2', { exact: true }).waitFor();
        assert.ok(await open.isDisabled());
        assert.doesNotMatch(await chat.innerText(), /unconfirmed|new proposal/i);
      } else {
        await notice.waitFor();
        await first.getByText('Revision 1', { exact: true }).waitFor();
        // The server has consumed the grant, but the updated plan is in flight.
        await tap('Check for proposals');
        await first.getByLabel('Allow proposals').waitFor();
        assert.ok(await notice.isVisible());
      }
    } finally {
      forward.resolve();
      release.resolve();
    }
    for (const page of [first, second]) {
      await page.getByText('Revision 2', { exact: true }).waitFor();
      const days = page.locator('#plan section');
      assert.equal(await days.first().locator('article').count(), 0);
      assert.deepEqual(await days.nth(1).locator('article strong').allTextContents(), ['Harbor']);
    }
    await notice.waitFor();
    assert.match(await notice.innerText(), /check.*itinerary/i);
    assert.doesNotMatch(await chat.innerText(), /new proposal|Grant chat access|Approve chat proposal|Harbor|Canary/i);
    assert.doesNotMatch(await second.locator('#extensions').innerText(), /unconfirmed/i);
    assert.deepEqual(approvals, [200]);
    assert.equal((await db.collection('trips').doc(tripId).collection('versions').get()).size, 2);
    await open.tap();
    await first.getByLabel('Allow proposals').waitFor();
    assert.ok(await notice.isVisible());
    await tap('Sign out');
    await first.getByText('Signed out', { exact: true }).waitFor();
    assert.doesNotMatch(await first.locator('body').innerText(), /unconfirmed/i);
  });
}

test('an unavailable approval requires a fresh status check and explicit review before retrying', async t => {
  const phones = await mobilePair(t);
  const { first, second, tap, tripId } = phones;
  await tap('Remote chat');
  await reviewFromPhone(phones);
  let attempts = 0;
  await first.route('**/shared/api', route => {
    const { action, input } = route.request().postDataJSON();
    if (action === 'extension' && input.input.action === 'approve' && ++attempts === 1) {
      return route.fulfill({ status: 503 });
    }
    return route.continue();
  });
  await tap('Approve chat proposal');
  const chat = first.locator('#extensions');
  await chat.getByText(/approval.*unconfirmed/i).waitFor();
  assert.doesNotMatch(await chat.innerText(), /new proposal|Approve chat proposal|Harbor|Canary/i);
  await tap('Check for proposals');
  await tap('Review chat proposal');
  assert.equal((await plans.load('owner', tripId)).trip.revision, 1);
  assert.equal(attempts, 1);
  await tap('Approve chat proposal');
  for (const page of [first, second]) await page.getByText('Revision 2', { exact: true }).waitFor();
  assert.equal(attempts, 2);
  assert.doesNotMatch(await chat.innerText(), /unconfirmed|new proposal/i);
});

test('a competing edit during an approval request explains how to recover after rejection', async t => {
  const phones = await mobilePair(t);
  const { first, tap, trip, tripId } = phones;
  await tap('Remote chat');
  await reviewFromPhone(phones);
  const release = Promise.withResolvers();
  const isApproval = req => req.postDataJSON()?.input?.input?.action === 'approve';
  const waiting = first.waitForRequest(isApproval);
  const reply = first.waitForResponse(res => isApproval(res.request()));
  await first.route('**/shared/api', async route => {
    if (isApproval(route.request())) await release.promise;
    await route.continue();
  });
  try {
    await tap('Approve chat proposal');
    await waiting;
    await renameFromSecondPhone(phones, 'Harbor', 'West pier');
  } finally { release.resolve(); }
  assert.equal((await reply).status(), 409);
  const chat = first.locator('#extensions');
  await chat.getByText(/shared plan changed/i).waitFor();
  assert.doesNotMatch(await chat.innerText(), /Harbor|Canary|Approve chat proposal/);
  const saved = (await plans.load('owner', tripId)).trip;
  assert.equal(saved.revision, trip.revision + 1);
  assert.equal(saved.days[0].visits[0].name, 'West pier');
  assert.deepEqual(saved.days[1].visits, []);
});

test('chat conflict hints and private reviews disappear on revocation or sign-out', async t => {
  const phones = await mobilePair(t);
  const { first, tap } = phones;
  const chat = first.locator('#extensions');
  await tap('Remote chat');
  const revoked = await reviewFromPhone(phones);
  await tap('Revoke chat access');
  await first.getByText('Chat access revoked.').waitFor();
  assert.doesNotMatch(await chat.innerText(), /Harbor|Canary|Approve chat proposal/);
  await assert.rejects(tool(revoked, read));
  await renameFromSecondPhone(phones, 'Harbor', 'Pier');
  assert.doesNotMatch(await chat.innerText(), /shared plan changed/i);
  await tap('Remote chat');
  await reviewFromPhone(phones);
  await tap('Close chat settings');
  await renameFromSecondPhone(phones, 'Pier', 'Bay');
  await chat.getByText(/shared plan changed/i).waitFor();
  assert.doesNotMatch(await chat.innerText(), /Pier|Canary/);
  await tap('Sign out');
  await first.getByText('Signed out', { exact: true }).waitFor();
  assert.doesNotMatch(await first.locator('body').innerText(), /shared plan changed|Pier|Bay|Canary|Remote chat/i);
});

test('membership removal clears the chat review instead of inviting a new grant', async t => {
  const phones = await mobilePair(t);
  const { first, tap, tripId } = phones;
  await tap('Remote chat');
  await reviewFromPhone(phones);
  await access.revoke('owner', tripId, 'guest');
  await first.getByText('Access ended', { exact: true }).waitFor();
  assert.doesNotMatch(await first.locator('body').innerText(), /shared plan changed|Harbor|Canary|Remote chat|grant chat access/i);
});

test('a consented brief can add relative days without sharing a private title or accepting direct writes', async () => {
  const local = createTrip({ title: 'Canary' });
  const { tripId } = local;
  await plans.migrate('owner', local);
  const native = (action, input = {}) => server.extension({
    token: 'owner', tripId, input: { action, clientId: 'tablet', ...input },
  });
  const { consentId } = await native('preview', { fields });
  await native('grant', { consentId });
  const token = await sign(await server.authorization({ token: 'owner', tripId, clientId: 'tablet' }));
  const { baseRevision } = await tool(token, read);
  const options = await tool(token, preview, { baseRevision, brief: { text: 'Two days in Bay' } });
  await tool(token, submit, { candidateId: options.candidates[0].candidateId, baseRevision, idempotencyKey: 'first' });
  const { pendingId, impactDigest } = await native('review');
  assert.equal((await plans.load('owner', tripId)).trip.days.length, 0);
  await native('approve', { pendingId, impactDigest, key: 'accepted' });
  assert.deepEqual((await plans.load('owner', tripId)).trip.days.map(day => day.visits.length), [2, 2]);
});

test('credential expiry at submission prevents a later pending approval', async () => {
  const { grant, tripId } = await fixture();
  const { claims, token } = await grant();
  const { baseRevision } = await tool(token, read);
  const result = await tool(token, preview, { baseRevision, brief: { text: 'Two days' } });
  const short = await sign(claims, { exp: seconds() + 60 });
  await tool(short, submit, { baseRevision, candidateId: result.candidates[0].candidateId, idempotencyKey: 'short' });
  const afterExpiry = createRemoteMcp({ ...config, access: createEmulatorAccess({
    app, now: () => Date.now() + 70000, verifyIdToken: async uid =>
      ({ uid, email_verified: true, firebase: { sign_in_provider: 'password' } }),
  }) });
  await assert.rejects(afterExpiry.extension({ token: 'guest', tripId, input: { clientId: 'phone', action: 'review' } }));
});

test('the Node host accepts only its configured TLS edge and an authenticated JSON request', async t => {
  const { token } = await (await fixture()).grant();
  assert.equal(typeof server.nodeHandler, 'function');
  const http = createServer(createRemoteMcp({ ...config, trustedTlsEdge: true }).nodeHandler);
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  t.after(() => { http.closeAllConnections(); http.close(); });
  const call = (host, url = '/mcp') => new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port: http.address().port, path: url, method: 'POST',
      headers: { host, authorization: 'Bearer ' + token, 'content-type': 'application/json',
        accept: 'application/json, text/event-stream' } }, res => {
      let body = '';
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject);
    req.end(JSON.stringify({ jsonrpc: '2.0', method: 'tools/call', params: { name: read, arguments: {} }, id: 4 }));
  });
  assert.equal((await call('other.invalid')).status, 403);
  assert.equal((await call('planner.invalid', '/mcp?fake=marker')).status, 404);
  const result = await call('planner.invalid');
  assert.equal(result.status, 200);
  assert.equal(JSON.parse(JSON.parse(result.body).result.content[0].text).days.length, 2);
  assert.doesNotMatch(result.body, /Private|Harbor|Canary/);
});

test('missed-visit recovery reuses the planner candidate check across hosts', async () => {
  const { trip: local } = bookshop();
  // Close the original day for a test that also runs before the trip begins.
  local.routeData.days[0].startTime = '23:59';
  const { tripId } = local;
  await plans.migrate('owner', local);
  const native = (action, input = {}) => server.extension({
    token: 'owner', tripId, input: { action, clientId: 'tablet', ...input },
  });
  const { consentId } = await native('preview', { fields: { ...fields, times: true, costs: true } });
  await native('grant', { consentId });
  const token = await sign(await server.authorization({ token: 'owner', tripId, clientId: 'tablet' }));
  const { pending: [stop], baseRevision } = await tool(token, read);
  const report = await tool(token, preview, { baseRevision, recovery: { visitId: stop.visitId } });
  assert.equal(report.candidates[0].extraTravelMinutes, 5);
  assert.equal(report.candidates[0].deltaMinor, 2300);
  await tool(token, submit, {
    candidateId: report.candidates[0].candidateId, baseRevision, idempotencyKey: 'recover',
  }, createRemoteMcp(config));
  const { pendingId, impactDigest } = await native('review');
  await native('approve', { pendingId, impactDigest, key: 'accepted' });
  assert.deepEqual((await plans.load('owner', tripId)).trip.pendingVisits, []);
});

test('costs cannot be delegated or reviewed beyond the current guest permissions', async () => {
  const { native, grant } = await fixture();
  await assert.rejects(native('preview', { fields: { ...fields, costs: true } }), /unavailable/);
  const { token } = await grant();
  await pending(token);
  const result = await native('review');
  assert.doesNotMatch(JSON.stringify(result), /estimateMinor|fare|deltaMinor|incomplete/);
});

async function booked(status, { reservations = false, spending = false, day = 0, reminder = false } = {}) {
  // Save the owner's original record. Migration strips the private fields.
  const { trip: pilot } = await plans.migrate('owner', createTrip({ title: 'Pilot' }));
  const library = createLibrary({ db, access, ownerUid: 'owner', pilotTripId: pilot.tripId });
  const source = createTrip({ title: 'Canary', participants: ['Private traveler'], currency: 'EUR',
    startDate: '2038-04-01', endDate: '2038-04-02' });
  const { dayId, date } = source.days[day];
  const plan = addVisit(source, dayId, { name: 'Harbor', note: 'Private note', time: '10:15', timeZone: 'UTC',
    durationMinutes: 45, estimateMinor: 3100 });
  let bookedTrip = saveReservation(plan, {
    dayId, date, visitId: plan.days[day].visits[0].visitId, status, time: '17:45', timeZone: 'UTC',
    attendeeIds: [plan.participants[0].id], deadline: reminder ? date + 'T12:01' : '', providerReference: 'Private reference',
    amountMinor: 4200, depositMinor: 0, feeMinor: 0, penaltyMinor: 0, paymentIds: [],
  });
  if (reminder) {
    const { reservationId } = bookedTrip.reservations[0];
    bookedTrip = saveTask(bookedTrip, { reservationId });
  }
  const { trip } = await library({ uid: 'owner', token: 'owner' },
    { action: 'save', expectedRevision: null, trip: bookedTrip });
  return invited(trip, 'editor', { spending, reservations, ...(spending && { spendingVersion: 2 }) });
}

test('delegated reads disclose a confirmed stop only within the guest reservation permission', async () => {
  for (const reservations of [false, true]) {
    const { tripId, grant, native } = await booked('confirmed', { reservations });
    const owner = (await plans.load('owner', tripId)).trip;
    assert.equal(owner.reservations[0].providerReference, 'Private reference');
    assert.equal(owner.days[0].visits[0].note, 'Private note');
    const view = (await plans.load('guest', tripId)).trip;
    assert.equal(view.days[0].visits[0].fixed, reservations);
    assert.equal(view.reservations?.[0].time, reservations ? '17:45' : undefined);
    assert.doesNotMatch(JSON.stringify(view), /Private|providerReference|amountMinor|estimateMinor/);
    if (!reservations) await assert.rejects(native('preview', { fields }), /unavailable/);
    const { token } = await grant({ ...fields, times: true, proposals: false });
    const context = await tool(token, read, {}, createRemoteMcp(config));
    assert.equal(context.days[0].visits[0].fixed, reservations);
    assert.equal(context.days[0].visits[0].time, '10:15');
    assert.doesNotMatch(JSON.stringify(context), /17:45|estimateMinor|reservation|attendeeIds/);
    await assert.rejects(tool(token, preview, { baseRevision: context.baseRevision, operations: [] }));
  }
});

test('a canceled reservation permits itinerary-only delegated proposals and stays private through approval', async () => {
  const { trip, tripId, grant, native } = await booked('canceled');
  const { token } = await grant({ ...fields, times: true });
  const context = await tool(token, read);
  assert.equal(context.days[0].visits[0].fixed, false);
  await pending(token);
  const review = await native('review');
  assert.doesNotMatch(JSON.stringify({ context, review }), /Private|17:45|estimateMinor|providerReference|amountMinor|reservation/i);
  const { pendingId, impactDigest } = review;
  await native('approve', { pendingId, impactDigest, key: 'itinerary-move' });
  const owner = (await plans.load('owner', tripId)).trip;
  assert.equal(owner.days[1].visits[0].visitId, trip.days[0].visits[0].visitId);
  assert.equal(owner.days[1].visits[0].note, 'Private note');
  assert.deepEqual(owner.reservations, trip.reservations);
  const guest = (await plans.load('guest', tripId)).trip;
  assert.equal(guest.days[1].visits[0].name, 'Harbor');
  assert.doesNotMatch(JSON.stringify(guest), /Private|17:45|estimateMinor|reservation/i);
  await assert.rejects(tool(token, read));
});

test('a canceled reservation cannot change the estimate shown by a spending-only delegation', async () => {
  const { grant, native, tripId, trip } = await booked('canceled', { spending: true });
  const { token } = await grant({ ...fields, costs: true });
  const { baseRevision, days } = await tool(token, read);
  const [{ visitId, estimateMinor }] = days[0].visits;
  const operations = [{ type: 'editVisit', visitId, changes: { estimateMinor: estimateMinor + 800 } }];
  const { candidates: [offer] } = await tool(token, preview, { baseRevision, operations });
  // A canceled booking supersedes the estimate in the owner's full forecast.
  // The guest can see only the itinerary estimate and its change.
  assert.equal(offer.deltaMinor, 800);
  const submission = { baseRevision, candidateId: offer.candidateId, idempotencyKey: 'estimate' };
  assert.deepEqual(await tool(token, submit, submission, createRemoteMcp(config)), { status: 'pending' });
  const review = await native('review');
  assert.equal(review.deltaMinor, 800);
  assert.doesNotMatch(JSON.stringify(review), /Private|17:45|reservation|providerReference/i);
  const { pendingId, impactDigest } = review;
  await native('approve', { pendingId, impactDigest, key: 'estimate-change' });
  const owner = (await plans.load('owner', tripId)).trip;
  assert.equal(owner.days[0].visits[0].estimateMinor, estimateMinor + 800);
  assert.deepEqual(owner.reservations, trip.reservations);
  // A second editor cannot reverse the protected amount through a route undo.
  const invite = await access.issueInvitation('owner', tripId, { recipientUid: 'route', role: 'editor' });
  await access.redeemInvitation('route', tripId, invite.code);
  assert.equal((await plans.load('route', tripId)).trip.undo, null);
  const undo = { key: 'undo-offer', base: baseOf(owner), operation: { type: 'undo' } };
  await assert.rejects(plans.apply('route', tripId, undo), /Undo is unavailable|access denied/);
  assert.deepEqual((await plans.load('owner', tripId)).trip, owner);
  assert.equal((await plans.load('guest', tripId)).trip.undo, 'approval');
  await plans.apply('guest', tripId, undo);
  assert.equal((await plans.load('owner', tripId)).trip.days[0].visits[0].estimateMinor, estimateMinor);
});

test('guest chat in a mobile browser moves an activity without displaying the canceled booking', async t => {
  const phones = await mobilePair(t, () => booked('canceled'));
  const { first, second, tripId, tap } = phones;
  const hidden = /Private note|Private reference|17:45|4200|31\.00/;
  assert.doesNotMatch(await first.locator('#plan').innerText(), hidden);
  await tap('Remote chat');
  const token = await reviewFromPhone(phones);
  const review = await first.locator('#extensions').innerText();
  assert.match(review, /Harbor/);
  assert.doesNotMatch(review, hidden);
  await tap('Approve chat proposal');
  for (const page of [first, second]) {
    await page.locator('#plan section').nth(1).getByText('Harbor', { exact: true }).waitFor();
  }
  assert.doesNotMatch(await first.locator('#plan').innerText(), hidden);
  assert.equal((await plans.load('owner', tripId)).trip.reservations[0].providerReference, 'Private reference');
  await assert.rejects(tool(token, read));
});

test('chat status reports current proposal eligibility separately from the active grant', async () => {
  for (const [setup, expected] of [
    [() => fixture('viewer'), false],
    [() => booked('confirmed'), false],
    [() => booked('confirmed', { reservations: true }), true],
    [() => booked('canceled'), true],
    [() => fixture('editor'), true],
  ]) {
    const { native, grant } = await setup();
    const before = await native('status');
    assert.equal(before.proposalsAllowed, expected);
    assert.equal(before.proposals, false);
    assert.doesNotMatch(JSON.stringify(before), /17:45|Private|providerReference|reservation/i);
    await grant({ ...fields, proposals: false });
    const active = await native('status');
    assert.equal(active.enabled, true);
    assert.equal(active.proposals, false);
    assert.equal(active.proposalsAllowed, expected);
  }
});

test('protected timing disables proposals while a guest can still preview and grant read access', async t => {
  const { first, tap, native, tripId } = await mobilePair(t, () => booked('confirmed'));
  await tap('Remote chat');
  const proposals = first.getByLabel('Allow proposals');
  await proposals.waitFor();
  assert.equal(await proposals.isDisabled(), true);
  assert.equal(await first.getByLabel('Estimates and forecast changes').isDisabled(), true);
  await first.getByLabel('Visit and travel times').check();
  await tap('Preview chat access');
  const consent = first.locator('#extensions pre');
  await consent.waitFor();
  const outgoing = JSON.parse(await consent.innerText());
  assert.equal(outgoing.access, 'read');
  assert.equal(outgoing.days[0].visits[0].fixed, false);
  assert.doesNotMatch(await first.locator('#extensions').innerText(), /Chat unavailable|17:45|Private/);
  await tap('Grant chat access');
  await first.getByRole('button', { name: 'Revoke chat access' }).waitFor();
  const claims = await server.authorization({ token: 'guest', tripId, clientId: 'phone' });
  assert.equal(claims.scope, 'trip:read');
  assert.deepEqual(await tool(await sign(claims), read), outgoing);
  await assert.rejects(native('preview', { fields }), /unavailable/);
  await tap('Revoke chat access');
  await proposals.waitFor();
  assert.equal(await proposals.isDisabled(), true);
});

test('a hidden booking on the second day still restricts whole-trip delegation', async () => {
  const { native, grant } = await booked('confirmed', { day: 1 });
  assert.equal((await native('status')).proposalsAllowed, false);
  await assert.rejects(native('preview', { fields }), /unavailable/);
  const { token } = await grant({ ...fields, proposals: false, times: true });
  const context = await tool(token, read);
  assert.equal(context.days[1].visits[0].fixed, false);
  assert.doesNotMatch(JSON.stringify(context), /17:45|reservation|attendee|estimateMinor/i);
  await assert.rejects(tool(token, preview, { baseRevision: context.baseRevision, operations: [] }));
});

test('a protected reminder permits delegated cost reads and blocks whole-trip proposals', async () => {
  const { native, grant, trip } = await booked('confirmed', { day: 1, spending: true, reminder: true });
  assert.equal(trip.checklist[0].reservationId, trip.reservations[0].reservationId);
  await assert.rejects(native('preview', { fields: { ...fields, costs: true } }),
    error => error.status === 422 && /unavailable/.test(error.message));
  const { token } = await grant({ ...fields, proposals: false, times: true, costs: true });
  const context = await tool(token, read);
  const [visit] = context.days[1].visits;
  assert.equal(visit.fixed, false);
  assert.equal(visit.estimateMinor, 3100);
  assert.doesNotMatch(JSON.stringify(context), /17:45|12:01|4200|reservation|checklist|remind|attendee/i);
  await assert.rejects(tool(token, preview, { baseRevision: context.baseRevision, operations: [] }));
  await assert.rejects(booked('canceled', { spending: true, reminder: true }), /confirmed reservation/);
});

test('itinerary restore records an approved chat move without reviving the grant, edit or old approval', async () => {
  const { grant, tripId, native, trip } = await fixture();
  const { token } = await grant();
  await pending(token);
  const { pendingId, impactDigest } = await native('review');
  const approval = { pendingId, impactDigest, key: 'approved-move' };
  await native('approve', approval);
  const changed = (await plans.load('owner', tripId)).trip;
  const library = createLibrary({ db, access, ownerUid: 'owner', pilotTripId: tripId });
  const call = input => library({ uid: 'owner', token: 'owner' }, { ...input, tripId });
  const { versions: [{ id, revision }] } = await call({ action: 'itineraries' });
  assert.equal(revision, trip.revision);
  const input = { id, expectedRevision: changed.revision };
  const { review } = await call({ ...input, action: 'previewItinerary' });
  assert.ok(review);
  await call({ ...input, action: 'restoreItinerary', review, key: 'restore-chat' });
  const current = (await plans.load('owner', tripId)).trip;
  assert.deepEqual(current.days, trip.days);
  assert.deepEqual(current.proposalReceipts, changed.proposalReceipts);
  assert.equal(current.proposalUndo, undefined);
  assert.equal(current.routeUndo, undefined);
  assert.equal(current.revision, changed.revision + 1);
  assert.equal((await native('approve', approval)).replayed, true);
  await assert.rejects(tool(token, read));
  await assert.rejects(tool(token, 'restoreItinerary', input));
  await assert.rejects(plans.apply('guest', tripId, { key: 'stale-undo', base: baseOf(changed), operation: { type: 'undo' } }));
  assert.deepEqual((await plans.load('owner', tripId)).trip, current);
});

test('language changes preserve chat client, consent input and the current preview', async t => {
  const { shared } = await import('../../src/i18n/shared.mjs');
  const { first, tap } = await mobilePair(t);
  const menu = first.locator('#language');
  await tap('Remote chat');
  await first.getByLabel('Allow proposals').waitFor();
  await first.getByLabel('Chat client').selectOption('tablet');
  await first.getByLabel('Allow proposals').check();
  await menu.selectOption('es');
  assert.equal(await first.getByLabel(shared['Chat client']).inputValue(), 'tablet');
  assert.ok(await first.getByLabel(shared['Allow proposals']).isChecked());
  await tap(shared['Preview chat access']);
  const preview = first.locator('#extensions pre');
  const original = await preview.innerText();
  await menu.selectOption('en');
  assert.equal(await preview.innerText(), original);
  assert.equal(await first.getByLabel('Chat client').inputValue(), 'tablet');
  await first.getByRole('button', { name: 'Grant chat access' }).waitFor();
});

test('a rejected queued write cannot restore an old chat approval after reconnecting', async t => {
  const phones = await mobilePair(t);
  const { first, tap } = phones;
  await tap('Remote chat');
  await reviewFromPhone(phones);
  let firstAttempt = true;
  await first.route('**/shared/api', route => {
    if (route.request().postDataJSON().action !== 'apply') return route.continue();
    if (firstAttempt) {
      firstAttempt = false;
      return;
    }
    return route.fulfill({ status: 422 });
  });
  await tap('Rename Harbor');
  await first.getByLabel('Activity name').fill('Late sail');
  const applying = first.waitForRequest(req => req.url().endsWith('/shared/api') && req.postDataJSON().action === 'apply');
  await tap('Save activity');
  await applying;
  await first.getByText(/Pending · waiting/).waitFor();
  await first.context().setOffline(true);
  await first.waitForFunction(() => !navigator.onLine);
  const rejected = first.waitForResponse(res => res.status() === 422);
  await first.context().setOffline(false);
  await rejected;
  await first.getByText('Confirmed', { exact: true }).waitFor();
  await first.getByRole('button', { name: 'Remote chat', exact: true }).waitFor();
  assert.equal(await first.getByRole('button', { name: 'Approve chat proposal' }).count(), 0);
});

test('chat consent binds the preview, heading and grant to the same client across languages', async t => {
  const { shared } = await import('../../src/i18n/shared.mjs');
  const { first, tap, tripId } = await mobilePair(t);
  const menu = first.locator('#language');
  await tap('Remote chat');
  const clients = first.getByLabel('Chat client');
  await clients.selectOption('tablet');
  await tap('Preview chat access');
  const preview = first.locator('#extensions pre');
  await preview.waitFor();
  assert.ok(await clients.isDisabled());
  await tap('Cancel');
  assert.ok(await clients.isEnabled());
  await clients.selectOption('phone');
  await first.getByLabel('Allow proposals').waitFor();
  await clients.selectOption('tablet');
  await tap('Preview chat access');
  const context = await preview.innerText();
  // A form restore can change the selected option without a change event.
  await clients.evaluate(node => { node.value = 'phone'; });
  await menu.selectOption('es');
  assert.equal(await preview.innerText(), context);
  await first.getByText(shared['Outgoing context for '] + 'tablet', { exact: true }).waitFor();
  assert.equal(await first.getByText(shared['Outgoing context for '] + 'phone', { exact: true }).count(), 0);
  const selected = first.getByLabel(shared['Chat client']);
  assert.equal(await selected.inputValue(), 'tablet');
  assert.ok(await selected.isDisabled());
  await selected.evaluate(node => { node.value = 'phone'; });
  await tap(shared['Grant chat access']);
  await first.getByRole('button', { name: shared['Revoke chat access'] }).waitFor();
  await server.authorization({ token: 'guest', tripId, clientId: 'tablet' });
  await assert.rejects(server.authorization({ token: 'guest', tripId, clientId: 'phone' }));
  const active = first.getByLabel(shared['Chat client']);
  assert.equal(await active.inputValue(), 'tablet');
  assert.ok(await active.isEnabled());
});
