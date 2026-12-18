import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, request as httpRequest } from 'node:http';
import { randomBytes } from 'node:crypto';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { after, test } from 'node:test';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { createTrip, addVisit } from '../../src/domain/trips.mjs';
import { createEmulatorAccess } from '../access.mjs';
import { createPrivateHost } from '../private-host.mjs';

const projectId = process.env.GCLOUD_PROJECT;
assert.equal(projectId, 'demo-planner-test');
assert.match(process.env.FIRESTORE_EMULATOR_HOST, /^127\.0\.0\.1:\d+$/);
const app = initializeApp({ projectId }, 'host-rehearsal');
after(() => deleteApp(app));
const access = createEmulatorAccess({ app, verifyIdToken: async uid =>
  ({ uid, email_verified: true, firebase: { sign_in_provider: 'password' } }) });

test('a clone has no host and configuration never infers a public URL from a request', () => {
  assert.equal(createPrivateHost(), null);
  const options = { enabled: true, access, session: () => null, signOut: () => {} };
  for (const origin of ['http://host.invalid', 'https://host.invalid/other', 'https://host.invalid?token=x']) {
    assert.throws(() => createPrivateHost({ ...options, origin }));
  }
  assert.throws(() => createPrivateHost({ ...options, origin: 'https://host.invalid', signOut: undefined }));
});

test('rehearse a host upgrade and rollback, two granted sessions and a third denied', async t => {
  let current;
  const server = createServer((req, res) => current.handler(req, res));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const users = new Map();
  const who = req => req.headers.cookie?.slice('demo='.length);
  const options = { enabled: true, access, origin, session: req => users.get(who(req)),
    signOut: req => users.delete(who(req)) };
  const original = createPrivateHost(options);
  const candidate = createPrivateHost({ ...options, files: true });
  current = original;
  const fresh = createTrip({ title: 'Harbor', startDate: '2036-08-01', endDate: '2036-08-02', currency: 'EUR' });
  const local = addVisit(fresh, fresh.days[0].dayId, { name: 'Ferry', note: 'Private draft' });
  const { trip } = await original.plans.migrate('owner', local);
  for (const uid of ['owner', 'guest', 'outside']) users.set(uid, { token: uid, tripId: trip.tripId });
  const grant = await access.issueInvitation('owner', trip.tripId, { recipientUid: 'guest', role: 'editor' });
  await access.redeemInvitation('guest', trip.tripId, grant.code);
  const request = (id, body = { action: 'load' }) => fetch(origin + '/shared/api', {
    method: 'POST', headers: { Origin: origin, Cookie: 'demo=' + id, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const owner = await (await request('owner')).json();
  const guest = await (await request('guest')).json();
  assert.equal(guest.role, 'editor');
  assert.deepEqual(guest.trip.days, owner.trip.days);
  assert.equal(guest.trip.currency, undefined);
  assert.equal(guest.trip.expenses, undefined);
  assert.equal(guest.trip.reservations, undefined);
  assert.doesNotMatch(JSON.stringify(guest.trip), /Private draft/);
  assert.deepEqual(owner.features, []);
  assert.equal((await request('outside')).status, 403);
  assert.equal((await request('none')).status, 401);
  for (const path of ['/', '/cloud/access.mjs', '/shared/../cloud/files.mjs', '/mcp', '/shared/privateFiles']) {
    assert.equal((await fetch(origin + path)).status, 404);
  }
  current = candidate;
  const upgraded = await (await request('owner')).json();
  assert.deepEqual(upgraded.features, ['privateFiles']);
  const extension = (scope, input) => ({ action: 'extension', scope, input: { name: 'privateFiles', input } });
  const backup = await request('owner', extension(owner.scope, { op: 'saveRecovery', ttlMs: 86400000 }));
  assert.equal(backup.status, 200);
  assert.deepEqual(await (await request('guest', extension(guest.scope, { op: 'list' }))).json(), []);
  const { fileId } = await backup.json();
  assert.ok(fileId);
  assert.equal((await fetch(origin + '/privateFiles/' + fileId)).status, 404);
  const apply = await request('guest', {
    action: 'apply', scope: guest.scope,
    input: { key: 'finish', base: { revision: trip.revision, routeRevision: trip.routeRevision,
      factsRevision: trip.factsRevision, currentVersionId: trip.currentVersionId },
    operation: { type: 'complete', visitId: trip.days[0].visits[0].visitId, actualDate: trip.startDate } },
  });
  assert.equal(apply.status, 200);
  current = original;
  const restored = await (await request('owner')).json();
  assert.deepEqual(restored.features, []);
  assert.equal(restored.trip.visitFacts.length, 1);
  assert.equal((await request('owner', extension(owner.scope, { op: 'list' }))).status, 404);
  await access.revoke('owner', trip.tripId, 'guest');
  assert.equal((await request('guest')).status, 403);
  assert.equal((await request('owner', { action: 'signOut', scope: owner.scope })).status, 200);
  assert.equal((await request('owner')).status, 401);
});

test('the simulated TLS edge binds shared consent to the host and revokes chat before rollback', async t => {
  const host = 'planner.invalid';
  const origin = 'https://' + host;
  const issuer = 'https://issuer.invalid';
  const resource = origin + '/mcp';
  const metadata = '/.well-known/oauth-protected-resource/mcp';
  const clientId = 'handset';
  const draft = createTrip({ title: 'Synthetic trip', relativeDays: 2 });
  const local = addVisit(draft, draft.days[0].dayId, { name: 'Ferry', note: 'Private draft' });
  const session = { token: 'owner', tripId: local.tripId };
  const settings = {
    enabled: true, access, origin, signOut: () => {},
    session: req => req.headers.cookie === 'demo=owner' ? session : null,
  };
  const original = createPrivateHost({ ...settings, trustedTlsEdge: true });
  const { trip } = await original.plans.migrate('owner', local);
  const { publicKey, privateKey } = await generateKeyPair('ES256');
  const candidate = createPrivateHost({
    ...settings, trustedTlsEdge: true, files: true,
    remote: { enabled: true, issuer, clients: [clientId], bindingKey: randomBytes(32),
      jwks: { keys: [{ ...await exportJWK(publicKey), kid: 'trial' }] } },
  });

  // Plain HTTP is confined to loopback. The public HTTPS origin is a fixture.
  let current = createPrivateHost(settings);
  const server = createServer((req, res) => current.handler(req, res));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const send = (path, body, headers = {}) => new Promise((resolve, reject) => {
    const req = httpRequest({
      host: '127.0.0.1', port: server.address().port, path, method: body ? 'POST' : 'GET',
      headers: { host, 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
    }, res => {
      let text = '';
      res.on('data', chunk => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, json: () => JSON.parse(text) }));
    });
    req.on('error', reject);
    req.end(body && JSON.stringify(body));
  });
  const shared = (action, options) => send('/shared/api', { action, ...options }, { origin, cookie: 'demo=owner' });
  const tool = (name, args, credentials = {}) => send('/mcp', {
    jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args },
  }, credentials);
  assert.equal((await send('/shared/', null, { 'x-forwarded-proto': 'https' })).status, 403);
  current = candidate;
  for (const path of ['/shared/', metadata, '/mcp']) {
    assert.equal((await send(path, null, { host: 'other.invalid' })).status, 403);
  }
  const info = (await send(metadata)).json();
  assert.equal(info.resource, resource);
  assert.deepEqual(info.authorization_servers, [issuer]);
  const unauthenticated = await tool('get_trip_context', {}, { cookie: 'demo=owner' });
  assert.equal(unauthenticated.status, 401);
  assert.ok(unauthenticated.headers['www-authenticate'].includes(origin + metadata));
  const { scope, features } = (await shared('load')).json();
  assert.deepEqual(features, ['privateFiles', 'remoteMcp']);
  const chat = (action, fields = {}) => shared('extension', {
    scope, input: { name: 'remoteMcp', input: { clientId, action, ...fields } },
  });
  const authorize = () => current.authorization({ ...session, clientId });
  await assert.rejects(authorize());
  const selection = (await chat('preview', {
    fields: { dates: false, times: false, costs: false, proposals: true },
  })).json();
  await assert.rejects(authorize());
  assert.equal((await chat('grant', { consentId: selection.consentId })).status, 200);
  const token = await new SignJWT(await authorize())
    .setProtectedHeader({ alg: 'ES256', typ: 'at+jwt', kid: 'trial' }).setIssuer(issuer).setAudience(resource)
    .setJti(crypto.randomUUID()).setIssuedAt().setExpirationTime('4m').sign(privateKey);
  const bearer = { authorization: 'Bearer ' + token };
  assert.equal((await send('/shared/api', { action: 'load' }, { origin, ...bearer })).status, 401);
  const invoke = async (name, args) => {
    const response = await tool(name, args, bearer);
    assert.equal(response.status, 200);
    const result = response.json().result;
    assert.ok(!result.isError);
    return JSON.parse(result.content[0].text);
  };
  const context = await invoke('get_trip_context', {});
  assert.deepEqual(context, selection.context);
  assert.doesNotMatch(JSON.stringify(context), /Ferry|Private draft|Synthetic trip/);
  const { baseRevision, days: [first, second] } = context;
  const { candidates } = await invoke('preview_trip_changes', {
    baseRevision, operations: [{ type: 'moveVisit', visitId: first.visits[0].visitId, dayId: second.dayId }],
  });
  assert.deepEqual(await invoke('submit_trip_proposal', {
    baseRevision, candidateId: candidates[0].candidateId, idempotencyKey: 'release-trial',
  }), { status: 'pending' });
  const { pendingId, impactDigest } = (await chat('review')).json();
  assert.ok(pendingId && impactDigest);
  assert.equal((await chat('revoke')).status, 200);
  await assert.rejects(authorize());
  assert.equal((await tool('get_trip_context', {}, bearer)).status, 401);
  assert.ok((await chat('approve', { pendingId, impactDigest, key: 'withdrawn' })).status >= 400);

  current = original;
  assert.equal(current.authorization, undefined);
  assert.equal((await send(metadata)).status, 404);
  assert.equal((await tool('get_trip_context', {}, bearer)).status, 404);
  assert.equal((await chat('status')).status, 404);
  const restored = (await shared('load')).json();
  assert.deepEqual(restored.features, []);
  assert.equal(restored.trip.revision, trip.revision);
  assert.equal(restored.trip.days[0].visits[0].name, 'Ferry');
  current = candidate;
  assert.equal((await tool('get_trip_context', {}, bearer)).status, 401);
  assert.equal((await chat('status')).json().enabled, false);
});
