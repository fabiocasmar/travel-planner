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
  enabled: true, issuer, resource, access, clients: ['phone', 'tablet'],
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
  const tools = (await (await rpc(token, 'tools/list')).json()).result.tools;
  assert.deepEqual(tools.map(item => item.name), [read, preview, submit]);
  for (const name of [preview, submit, 'approve', 'undo', 'save', 'book', 'pay']) {
    await assert.rejects(tool(token, name, { marker: 'Canary' }));
  }
  const another = await fixture();
  for (const invalid of [
    { exp: seconds() - 1 }, { exp: seconds() + 7200 }, { iat: seconds() + 120 }, { aud: issuer },
    { iss: resource }, { sub: 'owner' }, { client_id: 'tablet' }, { trip_id: another.tripId },
    { scope: 'unrelated' }, { grant_id: 'stale' }, { scope: 'trip:read trip:propose' },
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
