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
  const { tripId } = trip;
  const invite = async () => {
    const invitation = await access.issueInvitation('owner', tripId, { recipientUid: 'guest', role });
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
    await assert.rejects(native('approve', { pendingId, impactDigest, key: 'once' }));
    assert.equal((await plans.load('owner', tripId)).trip.days[1].visits.length, 0);
  }
});

test('two isolated mobile viewports see exactly one change after explicit traveler approval', { timeout: 30000 }, async t => {
  const { tripId, trip } = await fixture();
  const http = createServer();
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  const origin = 'http://127.0.0.1:' + http.address().port;
  let available = true;
  const handler = createSyncHandler({
    origin, access, session: req => ({ token: req.headers.cookie === 'phone=first' ? 'guest' : 'owner', tripId }),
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
  await tap('Remote chat');
  await first.getByLabel('Allow proposals').check();
  await tap('Preview chat access');
  await first.locator('#extensions pre').waitFor();
  assert.doesNotMatch(await first.locator('#extensions pre').innerText(), /Harbor|Private|Canary/);
  await tap('Grant chat access');
  await first.getByRole('button', { name: 'Revoke chat access' }).waitFor();
  const claims = await server.authorization({ token: 'guest', tripId, clientId: 'phone' });
  const token = await sign(claims);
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
  available = false;
  await second.getByRole('button', { name: 'Remote chat', exact: true }).tap();
  await second.getByText(/Continue planning manually/).waitFor();
  await second.getByRole('button', { name: 'Add activity for day 1' }).tap();
  await second.getByLabel('Activity name').fill('Walk');
  await second.getByRole('button', { name: 'Save activity' }).tap();
  await first.locator('#plan').getByText('Walk', { exact: true }).waitFor();
  assert.deepEqual(errors, []);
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
