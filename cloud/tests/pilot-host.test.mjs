import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import { after, test } from 'node:test';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { createTrip } from '../../src/domain/trips.mjs';
import { createEmulatorAccess } from '../access.mjs';
import { createPilotHost } from '../pilot-host.mjs';
import { createPilotConsent } from '../pilot-consent.mjs';
import { createPilotSessions } from '../pilot-sessions.mjs';

const projectId = process.env.GCLOUD_PROJECT;
assert.equal(projectId, 'demo-planner-test');
assert.match(process.env.FIRESTORE_EMULATOR_HOST, /^127\.0\.0\.1:\d+$/);
const app = initializeApp({ projectId }, 'pilot-host');
after(() => deleteApp(app));

const host = 'pilot.invalid';
const origin = 'https://' + host;
const hash = createHash('sha256').update('void 0').digest('base64');
const loginPage = {
  html: '<p>Sign in</p><script>void 0</script>',
  csp: "default-src 'none'; script-src 'sha256-" + hash + "'; frame-ancestors 'none'",
};
const assets = ['', 'app.mjs', 'client.mjs', 'money.mjs', 'payments.mjs', 'activity.mjs', 'polls.mjs', 'itinerary.mjs', 'transport.mjs', 'start.mjs', 'style.css', 'offline-ui.mjs',
  'domain/today.mjs', 'ui/today.mjs', 'ui/print.mjs',
  'i18n/language.mjs', 'i18n/shared.mjs', 'i18n/domain.mjs'];
const start = Date.UTC(2031, 0, 1);
const seconds = start / 1000;
const claims = new Map([
  ['owner', {}], ['viewer', { uid: 'viewer', exp: seconds + 90 }],
  ['outsider', { uid: 'outsider' }], ['unlisted', { uid: 'unlisted' }],
  ['old', { auth_time: seconds - 301 }], ['future', { auth_time: seconds + 1 }],
  ['expired', { exp: seconds }], ['unverified', { email_verified: false }],
  ['bad-time', { auth_time: null }], ['boundary', { auth_time: seconds - 300 }],
]);

async function verify(token) {
  if (!claims.has(token)) throw new Error('Invalid fixture ' + token);
  return {
    uid: 'owner', email_verified: true, firebase: { sign_in_provider: 'password' },
    auth_time: seconds, exp: seconds + 3600, ...claims.get(token),
  };
}
const access = createEmulatorAccess({ app, verifyIdToken: verify });

// Simulate an isolated HTTPS edge. The actual HTTP socket is loopback only.
async function fixture(t) {
  let current = start;
  const now = () => current;
  const sessions = createPilotSessions({ db: getFirestore(app), key: randomBytes(32), now });
  const trip = createTrip({ title: 'Pilot harbor', relativeDays: 2 });
  const { tripId } = trip;
  const config = { origin, sessions, access, tripId, allowedUids: ['owner', 'viewer', 'outsider'], verify, now, loginPage };
  let pilot = createPilotHost(config);
  await pilot.plans.migrate('owner', trip);
  for (const recipientUid of ['viewer', 'unlisted']) {
    const invite = await access.issueInvitation('owner', tripId, { recipientUid, role: 'viewer' });
    await access.redeemInvitation(recipientUid, tripId, invite.code);
  }
  const server = createServer((req, res) => pilot.handler(req, res));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const send = (path, { body, cookie, headers } = {}) => new Promise((resolve, reject) => {
    const post = body !== undefined;
    const call = request({
      host: '127.0.0.1', port: server.address().port, path, method: post ? 'POST' : 'GET',
      headers: { host, ...(post && { origin, 'content-type': 'application/json' }), ...(cookie && { cookie }), ...headers },
    }, res => {
      let text = '';
      res.on('data', chunk => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    call.on('error', reject);
    call.end(typeof body === 'string' ? body : JSON.stringify(body));
  });
  const login = async (token, previous) => {
    const response = await send('/session', { body: { token }, cookie: previous });
    assert.equal(response.status, 204);
    assert.equal(response.text, '');
    // Password pilots and Google shared-only hosts issue no owner draft cookie.
    assert.equal(response.headers['set-cookie'].length, 1);
    const [set] = response.headers['set-cookie'];
    assert.match(set, /^__Host-pilot=[a-zA-Z0-9_-]{43};/);
    for (const part of ['Secure', 'HttpOnly', 'SameSite=Strict', 'Path=/']) assert.ok(set.split('; ').includes(part));
    assert.doesNotMatch(set, /Domain=/i);
    return { cookie: set.split(';')[0], set };
  };
  return { send, login, config, tick: ms => { current += ms; },
    restart: options => { pilot = createPilotHost({ ...config, ...options }); } };
}

test('only a fixed HTTPS origin and a nonempty server allowlist enable the host', async t => {
  const { config, send } = await fixture(t);
  for (const bad of ['http://' + host, origin + '/', origin + '?test', origin + '/shared/']) {
    assert.throws(() => createPilotHost({ ...config, origin: bad }));
  }
  for (const allowedUids of [[], 'owner', ['bad/path']]) {
    assert.throws(() => createPilotHost({ ...config, allowedUids }));
  }
  const page = await send('/', { headers: { referer: 'https://example.invalid/' } });
  assert.equal(page.status, 200);
  assert.equal(page.text, loginPage.html);
  assert.equal(page.headers['content-security-policy'], loginPage.csp);
  assert.equal(page.headers['referrer-policy'], 'no-referrer');
  assert.match(page.headers['cache-control'], /no-store/);
  for (const path of ['/', '/shared/']) {
    const wrong = await send(path, { headers: { host: 'other.invalid', 'x-forwarded-host': host } });
    assert.equal(wrong.status, 403);
  }
  for (const name of assets) assert.equal((await send('/shared/' + name)).status, 401);
  for (const path of ['/?x=1', '/shared/?x=1', '/mcp', '/cloud/access.mjs', '/shared/offline-worker.mjs',
    '/oauth/authorize?client_id=claude-pilot', '/.well-known/oauth-protected-resource/mcp']) {
    assert.equal((await send(path)).status, 404);
  }
  for (const path of ['/oauth/authorize', '/oauth/redeem', '/mcp']) {
    assert.equal((await send(path, { body: {} })).status, 404);
  }
  assert.equal((await send('/shared/api', { body: { action: 'load' } })).status, 401);
});

async function remoteFixture(t) {
  const pilot = await fixture(t);
  const { publicKey, privateKey } = await generateKeyPair('ES256');
  const remote = {
    db: getFirestore(app), issuer: 'https://issuer.invalid', jwks: { keys: [await exportJWK(publicKey)] },
    bindingKey: randomBytes(32), exchangeKey: randomBytes(32).toString('base64url'),
    createConsent: createPilotConsent,
  };
  pilot.restart({ remote });
  return { ...pilot, remote, privateKey };
}

test('remote discovery is public but chat needs a session and the resource needs a separate grant', async t => {
  const { send, login, remote } = await remoteFixture(t);
  const metadata = '/.well-known/oauth-protected-resource/mcp';
  const discovery = await send(metadata);
  assert.equal(discovery.status, 200);
  assert.deepEqual(JSON.parse(discovery.text).authorization_servers, [remote.issuer]);
  assert.equal(JSON.parse(discovery.text).resource, origin + '/mcp');
  assert.equal((await send(metadata, { body: {} })).status, 404);
  assert.equal((await send('/mcp')).status, 405);
  assert.equal((await send('/oauth/redeem', { body: {} })).status, 401);
  for (const path of ['/oauth/redeem', '/mcp?trip=other', '/oauth/authorize/other', '/oauth/authorizeX']) {
    assert.equal((await send(path)).status, 404);
  }
  const { cookie } = await login('owner');
  const module = '/shared/remote-chat.mjs';
  assert.equal((await send(module)).status, 401);
  assert.equal((await send(module, { cookie })).status, 200);
  const noToken = await send('/mcp', { cookie, body: { jsonrpc: '2.0', id: 1, method: 'ping' } });
  assert.equal(noToken.status, 401);
  assert.ok(noToken.headers['www-authenticate'].includes(origin + metadata));
});

test('an authorized pilot grant cannot outlive removal from the allowlist or a change of trip', async t => {
  const { send, restart, login, remote, privateKey } = await remoteFixture(t);
  const { cookie } = await login('owner');
  const clientId = 'claude-pilot';
  const client = { client_id: clientId, redirect_uri: 'https://claude.ai/api/mcp/auth_callback', resource: origin + '/mcp' };
  const verifier = randomBytes(32).toString('base64url');
  const params = { ...client, response_type: 'code', state: 'test-client-state',
    code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url') };
  const authorize = (session, site = origin) => send('/oauth/authorize', {
    cookie: session, body: String(new URLSearchParams({ ...params, confirm: 'allow' })),
    headers: { origin: site, 'content-type': 'application/x-www-form-urlencoded' },
  });
  assert.equal((await send('/oauth/authorize?' + new URLSearchParams(params))).status, 200);
  assert.equal((await authorize()).status, 403);
  assert.equal((await authorize(cookie)).status, 403);
  const load = await send('/shared/api', { cookie, body: { action: 'load' } });
  const { features, scope } = JSON.parse(load.text);
  assert.deepEqual(features, ['remoteMcp']);
  const command = async input => {
    const body = { action: 'extension', scope, input: { name: 'remoteMcp', input } };
    const res = await send('/shared/api', { cookie, body });
    assert.equal(res.status, 200);
    return JSON.parse(res.text);
  };
  assert.deepEqual((await command({ action: 'clients' })).clients, [clientId]);
  const fields = { dates: false, times: false, proposals: true, costs: false };
  const { consentId } = await command({ action: 'preview', clientId, fields });
  await command({ action: 'grant', clientId, consentId });
  assert.equal((await authorize(cookie, 'https://other.invalid')).status, 403);
  const callback = await authorize(cookie);
  assert.equal(callback.status, 303);
  const code = new URL(callback.headers.location).searchParams.get('code');
  const redeemed = await send('/oauth/redeem', {
    body: { ...client, code, code_verifier: verifier }, headers: { authorization: 'Bearer ' + remote.exchangeKey },
  });
  assert.equal(redeemed.status, 200);
  const token = await new SignJWT(JSON.parse(redeemed.text)).setProtectedHeader({ typ: 'at+jwt', alg: 'ES256' })
    .setIssuer(remote.issuer).setAudience(origin + '/mcp').setIssuedAt().setJti(crypto.randomUUID())
    .setExpirationTime('2m').sign(privateKey);
  const ping = () => send('/mcp', { body: { jsonrpc: '2.0', id: 1, method: 'ping' },
    headers: { authorization: 'Bearer ' + token } });
  assert.equal((await ping()).status, 200);
  for (const change of [{ allowedUids: ['viewer'] }, { tripId: 'other' }]) {
    restart({ remote, ...change });
    assert.equal((await ping()).status, 401);
    assert.equal((await send('/shared/remote-chat.mjs', { cookie })).status, 401);
  }
});

test('the per-instance consent limit ignores forwarded addresses and leaves the planner available', async t => {
  const { send, login, tick } = await remoteFixture(t);
  const { cookie } = await login('owner');
  const prompt = '/oauth/authorize?invalid';
  for (let i = 0; i < 30; i++) {
    assert.equal((await send(prompt, { headers: { 'x-forwarded-for': '192.0.2.' + i } })).status, 400);
  }
  const limited = await send(prompt);
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers['retry-after']) > 0);
  assert.equal((await send('/shared/', { cookie })).status, 200);
  assert.equal((await send('/mcp', { body: {} })).status, 401);
  tick(60000);
  assert.equal((await send(prompt)).status, 400);
});

test('exchange requires same-origin JSON, a fresh verified identity, allowlisting and membership', async t => {
  const { send, login } = await fixture(t);
  const body = { token: 'owner' };
  for (const headers of [{ origin: 'null' }, { origin: 'https://other.invalid' }, { 'content-type': 'text/plain' }]) {
    const result = await send('/session', { body, headers });
    assert.ok([403, 415].includes(result.status));
  }
  for (const invalid of ['{', { ...body, tripId: 'other' }, { ...body, role: 'owner' }, { token: 1 }, {}]) {
    assert.equal((await send('/session', { body: invalid })).status, 400);
  }
  assert.equal((await send('/session', { body: { token: 'x'.repeat(24000) } })).status, 413);
  for (const token of ['unknown', 'old', 'future', 'expired', 'unverified', 'bad-time', 'outsider', 'unlisted']) {
    const denied = await send('/session', { body: { token } });
    assert.ok([401, 403].includes(denied.status));
    assert.equal(denied.headers['set-cookie'], undefined);
    assert.equal(denied.text, '');
  }
  assert.match((await login('boundary')).set, /Max-Age=1800\b/);
});

test('all shared assets stay behind the gate and a rotated cookie cannot read the API', async t => {
  const { login, send, tick } = await fixture(t);
  const previous = await login('owner');
  const { cookie, set } = await login('viewer', previous.cookie);
  assert.match(set, /Max-Age=90\b/);
  const page = await send('/', { cookie });
  assert.equal(page.status, 303);
  assert.equal(page.headers.location, '/shared/');
  for (const name of assets) {
    const response = await send('/shared/' + name, { cookie });
    assert.equal(response.status, 200);
    assert.match(response.headers['cache-control'], /no-store/);
    if (name === 'offline-ui.mjs') {
      assert.match(response.text, /export .*createOfflineDay/);
      assert.doesNotMatch(response.text, /localStorage|serviceWorker/);
    }
  }
  for (const path of ['/shared/offline-worker.mjs', '/shared/remote-chat.mjs', '/mcp']) {
    assert.equal((await send(path, { cookie })).status, 404);
  }
  const body = { action: 'load' };
  for (const invalid of [previous.cookie, cookie + '; ' + previous.cookie]) {
    assert.equal((await send('/shared/api', { body, cookie: invalid })).status, 401);
  }
  const snapshot = JSON.parse((await send('/shared/api', { cookie, body })).text);
  assert.equal(snapshot.role, 'viewer');
  assert.deepEqual(snapshot.features, []);
  tick(90000);
  assert.equal((await send('/shared/', { cookie })).status, 401);
  assert.equal((await send('/shared/api', { cookie, body })).status, 401);
});

test('revocation and configuration changes block existing cookies, while logout still works', async t => {
  const { login, send, config, restart } = await fixture(t);
  const { cookie } = await login('viewer');
  const body = { action: 'load' };
  for (const change of [{ allowedUids: ['owner'] }, { tripId: 'different' }]) {
    restart(change);
    assert.equal((await send('/shared/', { cookie })).status, 401);
    assert.equal((await send('/shared/api', { cookie, body })).status, 401);
  }
  restart({});
  assert.equal((await send('/logout', { cookie, body: {}, headers: { origin: 'null' } })).status, 403);
  assert.equal((await send('/shared/', { cookie })).status, 200);
  await access.revoke('owner', config.tripId, 'viewer');
  for (const name of assets) assert.equal((await send('/shared/' + name, { cookie })).status, 403);
  assert.equal((await send('/shared/api', { cookie, body })).status, 403);
  const exit = await send('/logout', { cookie, body: {} });
  assert.equal(exit.status, 204);
  assert.match(exit.headers['set-cookie'][0], /Max-Age=0\b/);
  assert.equal(await config.sessions.read(cookie.split('=')[1]), null);
});

test('the shared page can sign out directly and cannot replay the cleared cookie', async t => {
  const { login, send } = await fixture(t);
  const { cookie } = await login('owner');
  const load = () => send('/shared/api', { cookie, body: { action: 'load' } });
  const { scope } = JSON.parse((await load()).text);
  const body = { action: 'signOut', scope };
  const blocked = await send('/shared/api', { cookie, body, headers: { origin: 'https://other.invalid' } });
  assert.equal(blocked.status, 403);
  const result = await send('/shared/api', { cookie, body });
  assert.equal(result.status, 200);
  assert.match(result.headers['set-cookie'][0], /Max-Age=0\b/);
  assert.equal((await load()).status, 401);
});

test('the watch renewal sees a separately ended session', async t => {
  const { login, send, config, restart } = await fixture(t);
  const { cookie } = await login('viewer');
  const loaded = await send('/shared/api', { cookie, body: { action: 'load' } });
  const { scope, role, trip } = JSON.parse(loaded.text);
  const started = Promise.withResolvers();
  // Wait until the first access transaction finishes before ending the
  // cookie. Revocation then wakes the listener for its second session check.
  restart({ access: { ...access, async withTrip(...args) {
    const result = await access.withTrip(...args);
    started.resolve();
    return result;
  } } });
  const pending = send('/shared/api', { cookie, body: { action: 'watch', scope, input: { role, revision: trip.revision } } });
  await Promise.race([started.promise, pending]);
  await send('/logout', { cookie, body: {} });
  await access.revoke('owner', config.tripId, 'viewer');
  assert.equal((await pending).status, 401);
});

test('Google-only host rejects prior cookies and password tokens, and binds guests to their current membership', async t => {
  const { send, login, restart, config } = await fixture(t);
  const { cookie: previous } = await login('owner');
  const ids = ['owner', 'unlisted'];
  for (const uid of [...ids, 'outsider']) {
    claims.set('google-' + uid, {
      uid, email: uid + '@example.invalid',
      firebase: { sign_in_provider: 'google.com', identities: { 'google.com': ['subject-' + uid] } },
    });
    t.after(() => claims.delete('google-' + uid));
  }
  const google = {
    script: '/* firebase bootstrap */',
    admit: async value => ids.includes(value.uid) && value.firebase.sign_in_provider === 'google.com',
    isMember: async uid => ids.includes(uid),
    extension: async ({ token, tripId }) => access.withTrip(token, tripId, 'owner', () => ({ members: [] })),
  };
  restart({ google, allowedUids: ['owner'] });
  assert.equal((await send('/shared/', { cookie: previous })).status, 401);
  const opened = await send('/shared/', { headers: { 'sec-fetch-mode': 'navigate', accept: 'text/html' } });
  assert.equal(opened.status, 303);
  assert.equal(opened.headers.location, '/');
  assert.equal(opened.text, '');
  assert.equal((await send('/shared/api', { body: { action: 'load' } })).status, 401);
  assert.equal((await send('/session', { body: { token: 'owner' } })).status, 403);
  assert.equal((await send('/session', { body: { token: 'google-outsider' } })).status, 403);
  assert.equal((await send('/')).headers['cross-origin-opener-policy'], 'same-origin-allow-popups');
  assert.equal((await send('/google-start.mjs')).text, google.script);
  assert.equal((await send('/shared/invitations.mjs')).status, 401);
  const { cookie } = await login('google-owner');
  const { cookie: guest } = await login('google-unlisted');
  const load = async cookie => JSON.parse((await send('/shared/api', { cookie, body: { action: 'load' } })).text);
  const owner = await load(cookie), viewer = await load(guest);
  assert.deepEqual(owner.features, ['invitations']);
  assert.deepEqual(viewer.features, []);
  assert.equal((await send('/shared/invitations.mjs', { cookie })).status, 200);
  const list = (cookie, scope) => send('/shared/api', { cookie, body: {
    action: 'extension', scope, input: { name: 'invitations', input: { action: 'list' } },
  } });
  assert.equal((await list(cookie, owner.scope)).status, 200);
  assert.equal((await list(guest, viewer.scope)).status, 403);
  await access.revoke('owner', config.tripId, 'unlisted');
  const replacement = await access.issueInvitation('owner', config.tripId, { recipientUid: 'unlisted', role: 'editor' });
  await access.redeemInvitation('unlisted', config.tripId, replacement.code);
  assert.equal((await send('/shared/', { cookie: guest })).status, 401);
  assert.equal((await send('/shared/api', { cookie: guest, body: { action: 'load' } })).status, 401);
  assert.equal((await load((await login('google-unlisted')).cookie)).role, 'editor');
});

test('malformed guest permissions deny the shared page, assets, API and another login', async t => {
  const { send, login, config } = await fixture(t);
  const { cookie } = await login('viewer');
  const member = getFirestore(app).doc('tripAccess/' + config.tripId + '/members/viewer');
  for (const permissions of [null, { spending: 1 }, { spending: false }, { reservations: true },
    { spending: 1, reservations: true }, { spending: false, reservations: false, extra: true }]) {
    await member.set({ role: 'viewer', permissions });
    const denied = await Promise.all([
      send('/shared/api', { cookie, body: { action: 'load' } }), send('/shared/', { cookie }),
      send('/shared/app.mjs', { cookie }), send('/session', { body: { token: 'viewer' } }),
    ]);
    assert.deepEqual(denied.map(result => result.status), [403, 403, 403, 403]);
    for (const response of denied) assert.doesNotMatch(response.text, /permissions|Invalid|Unexpected|Pilot harbor/);
  }
  await member.set({ role: 'viewer' });
  const legacy = await send('/shared/api', { body: { action: 'load' }, cookie });
  assert.equal(legacy.status, 200);
  const { trip } = JSON.parse(legacy.text);
  assert.equal('expenses' in trip, false);
  assert.equal('reservations' in trip, false);
});
