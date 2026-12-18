import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import { after, beforeEach, test } from 'node:test';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { createPilotConsent } from '../pilot-consent.mjs';
import { owner } from '../../src/i18n/owner.mjs';

const projectId = process.env.GCLOUD_PROJECT;
assert.equal(projectId, 'demo-planner-test');
assert.match(process.env.FIRESTORE_EMULATOR_HOST, /^127\.0\.0\.1:\d+$/);
const app = initializeApp({ projectId }, 'pilot-consent');
const db = getFirestore(app);
const records = db.collection('pilotCodes');
beforeEach(async () => {
  const snapshot = await records.select().get();
  await Promise.all(snapshot.docs.map(doc => doc.ref.delete()));
});
after(() => deleteApp(app));

const origin = 'https://planner.invalid';
const callback = 'https://claude.ai/api/mcp/auth_callback';
const exchangeKey = randomBytes(32).toString('base64url');
const verifier = randomBytes(48).toString('base64url') + '~.-_';
const client = { client_id: 'claude-pilot', redirect_uri: callback, resource: origin + '/mcp' };
const params = {
  ...client, response_type: 'code', state: 'opaque+state/=',
  code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'),
};
const claims = { sub: 'pseudonym', binding: 'opaque-binding', client_id: 'claude-pilot',
  grant_id: 'active-grant', scope: 'trip:read trip:propose' };
const start = Date.UTC(2031, 0, 1);
const identity = { token: 'fictional-token', uid: 'fictional-user', tripId: 'fictional-trip', expiresAt: start + 600000 };

function fixture(config = {}) {
  let time = start;
  const handler = createPilotConsent({
    origin, db, exchangeKey, now: () => time, session: async () => identity,
    authorization: async ({ token, tripId, clientId }) => {
      if (token !== identity.token || tripId !== identity.tripId || clientId !== client.client_id) throw new Error();
      return claims;
    },
    ...config,
  });
  const send = async (url, body, headers) => {
    const req = Readable.from(body ? [Buffer.from(body)] : []);
    req.method = body == null ? 'GET' : 'POST';
    req.url = url;
    req.headers = { host: 'planner.invalid', ...headers };
    const response = {
      status: 200, headers: {},
      setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
      writeHead(status, values = {}) {
        this.status = status;
        for (const [name, value] of Object.entries(values)) this.setHeader(name, value);
        return this;
      },
      end(data = '') { this.body = data.toString(); },
    };
    await handler(req, response);
    assert.match(response.headers['cache-control'], /no-store/);
    return response;
  };
  const consent = (fields = {}, headers, extra = '') => send('/oauth/authorize',
    new URLSearchParams({ ...params, confirm: 'allow', ...fields }) + extra,
    { origin, 'content-type': 'application/x-www-form-urlencoded', ...headers });
  const redeem = (code, fields, headers, raw) => send('/oauth/redeem',
    raw ?? JSON.stringify({ ...client, code, code_verifier: verifier, ...fields }),
    { 'content-type': 'application/json', authorization: 'Bearer ' + exchangeKey, ...headers });
  return { send, consent, redeem, tick: ms => { time += ms; } };
}

function issued(response) {
  assert.equal(response.status, 303);
  const url = new URL(response.headers.location);
  assert.equal(url.origin + url.pathname, callback);
  assert.equal(url.searchParams.get('state'), params.state);
  const code = url.searchParams.get('code');
  assert.match(code, /^[\w-]{43}$/);
  return code;
}

test('an explicit authorization issues one opaque code for the registered client across cold starts', async () => {
  const { consent } = fixture();
  const code = issued(await consent());
  const snapshot = await records.get();
  assert.equal(snapshot.size, 1);
  const [doc] = snapshot.docs;
  assert.equal(doc.id, createHash('sha256').update(code).digest('hex'));
  for (const value of [code, verifier, identity.token, identity.uid, identity.tripId, params.state, exchangeKey]) {
    assert.equal(JSON.stringify(doc.data()).includes(value), false);
  }
  const replies = await Promise.all([fixture().redeem(code), fixture().redeem(code)]);
  assert.deepEqual(replies.map(reply => reply.status).sort(), [200, 400]);
  assert.deepEqual(JSON.parse(replies.find(reply => reply.status === 200).body), claims);
  assert.equal((await records.get()).size, 0);
});

test('the consent form requires a click and is safe on the first cross-site visit without cookies', async () => {
  const { send } = fixture({ session: async () => null });
  const state = '"><script>hidden</script>&';
  const page = await send('/oauth/authorize?' + new URLSearchParams({ ...params, state }));
  assert.equal(page.status, 200);
  assert.match(page.headers['content-security-policy'], /frame-ancestors 'none'/);
  assert.match(page.headers['content-security-policy'], /form-action 'self' https:\/\/claude.ai/);
  assert.equal(page.headers['referrer-policy'], 'same-origin');
  assert.match(page.body, /<form .*action="\/oauth\/authorize"/);
  assert.match(page.body, /<button .*name="confirm" value="allow"/);
  assert.match(page.body, /&quot;&gt;&lt;script&gt;hidden&lt;\/script&gt;&amp;/);
  assert.doesNotMatch(page.body, /<script|fictional-token|opaque-binding/);
  assert.equal((await records.get()).size, 0);
});

test('a crafted authorization cannot change client, callback, audience, state, PKCE or permissions', async () => {
  const { send, consent } = fixture();
  for (const fields of [
    { client_id: 'other' }, { redirect_uri: callback + '?x' }, { resource: origin + '/other' },
    { response_type: 'token' }, { state: '' }, { state: 'split\nline' }, { code_challenge_method: 'plain' },
    { code_challenge: 'bad' }, { scope: 'trip:propose' }, { scope: 'trip:read unknown' },
  ]) {
    const page = await send('/oauth/authorize?' + new URLSearchParams({ ...params, ...fields }));
    assert.equal(page.status, 400);
    const result = await consent(fields);
    assert.equal(result.status, 400);
    assert.equal(result.headers.location, undefined);
  }
  assert.equal((await consent({ confirm: 'no' })).status, 400);
  assert.equal((await consent({}, {}, '&client_id=claude-pilot')).status, 400);
  assert.equal((await consent({}, {}, '&extra=' + 'x'.repeat(16385))).status, 413);
  assert.equal((await consent({}, { 'content-type': 'text/plain' })).status, 415);
  assert.equal((await consent({}, { origin: 'https://other.invalid' })).status, 403);
  assert.equal((await consent({}, { host: 'other.invalid' })).status, 403);
  assert.equal((await records.get()).size, 0);
});

test('expired sessions and missing trip consent never generate a code or expose upstream errors', async () => {
  for (const config of [
    { session: async () => null },
    { session: async () => ({ ...identity, expiresAt: start }) },
    { authorization: async () => { throw new Error(identity.token); } },
  ]) {
    const reply = await fixture(config).consent();
    assert.equal(reply.status, 403);
    assert.doesNotMatch(reply.body, /fictional-token/);
    assert.equal(reply.headers.location, undefined);
  }
  assert.equal((await records.get()).size, 0);
});

test('a requested or granted read-only scope limits the issued claims', async () => {
  for (const [request, granted] of [['trip:read', claims.scope], [claims.scope, 'trip:read']]) {
    const { consent, redeem } = fixture({ authorization: async () => ({ ...claims, scope: granted }) });
    const code = issued(await consent({ scope: request }));
    const response = await redeem(code);
    assert.equal(JSON.parse(response.body).scope, 'trip:read');
  }
});

test('redeeming a code requires the issuer key, correct audience, client, callback and matching verifier', async () => {
  const { consent, redeem } = fixture();
  const code = issued(await consent());
  for (const authorization of ['', 'Bearer short', 'Bearer ' + randomBytes(32).toString('base64url')]) {
    assert.equal((await redeem(code, {}, { authorization })).status, 401);
  }
  for (const fields of [
    { code_verifier: 'bad' }, { code_verifier: 'v'.repeat(64) }, { resource: origin + '/other' },
    { redirect_uri: callback + '/' }, { client_id: 'other' }, { code: 'bad' }, { extra: 'unknown' },
  ]) assert.equal((await redeem(code, fields)).status, 400);
  const duplicate = '{"code":"other",' + JSON.stringify({ ...client, code, code_verifier: verifier }).slice(1);
  assert.equal((await redeem(code, {}, {}, duplicate)).status, 400);
  assert.equal((await redeem(code)).status, 200);
  const replay = await redeem(code);
  assert.equal(replay.status, 400);
  assert.deepEqual(JSON.parse(replay.body), { error: 'invalid_grant' });
});

test('expired codes are refused at the deadline and pruned on a later authorization', async () => {
  const { consent, redeem, tick } = fixture();
  const code = issued(await consent());
  await consent();
  tick(90000);
  assert.equal((await redeem(code)).status, 400);
  const fresh = issued(await consent());
  assert.equal((await records.get()).size, 1);
  tick(89999);
  assert.equal((await redeem(fresh)).status, 200);
});

test('guided assistant binds the private form to a planner pairing code without echoing it', async () => {
  const received = [];
  const { send, consent } = fixture({ guided: true, authorization: async input => { received.push(input); return claims; } });
  const url = '/oauth/authorize?' + new URLSearchParams(params);
  const page = await send(url, null, { 'accept-language': 'es-CO,es;q=0.9' });
  assert.match(page.body, /<html lang="es"/);
  assert.match(page.body, /Código de vinculación/);
  assert.match(page.body, /input name="pairing"/);
  assert.match((await send(url)).body, /Assistant setup/);
  assert.equal((await consent()).status, 400);
  assert.equal((await consent({ pairing: 'short' })).status, 400);
  assert.equal((await send(url + '&pairing=12345678')).status, 400);
  assert.equal(received.length, 0);
  const result = await consent({ pairing: 'a8ef002c' });
  assert.equal(result.status, 303);
  assert.equal(received[0].pairing, 'A8EF002C');
  assert.ok(!JSON.stringify(result).includes('A8EF002C'));
});

for (const browser of ['en-US', 'es-CO']) for (const surface of ['form', 'denial']) {
  test('guided pairing instructions identify both planner labels and require sign-in · ' + browser + ' · ' + surface, async () => {
    const headers = { 'accept-language': browser };
    const { send, consent } = fixture({ guided: true, session: async () => null });
    const form = surface === 'form';
    const result = form ? await send('/oauth/authorize?' + new URLSearchParams(params), null, headers)
      : await consent({ pairing: '12AACDEF' }, headers);
    assert.equal(result.status, form ? 200 : 403);
    const text = result.body.replace(/<[^>]*>/g, '');
    for (const label of ['Assistant setup', owner['Assistant setup']]) {
      assert.ok(text.includes(label), 'The action must match either planner language');
    }
    assert.match(text, browser === 'es-CO' ? /Inicia sesión/ : /Sign in/);
    assert.equal(result.headers['set-cookie'], undefined);
    assert.equal(result.headers.location, undefined);
    assert.doesNotMatch(result.body, /<script|12AACDEF|fictional|opaque-binding/i);
    const policy = result.headers['content-security-policy'];
    assert.match(policy, /default-src 'none'/);
    assert.match(policy, /frame-ancestors 'none'/);
    if (form) {
      assert.ok(policy.includes("form-action 'self' " + callback + ";"));
      const style = result.body.match(/<style>([^]*?)<\/style>/)[1];
      assert.ok(policy.includes("style-src 'sha256-" + createHash('sha256').update(style).digest('base64') + "'"));
      assert.match(result.body, /name="pairing" required/);
    } else {
      assert.equal(result.headers['referrer-policy'], 'no-referrer');
      assert.doesNotMatch(result.body, /opaque|code_challenge/);
    }
    assert.equal((await records.get()).size, 0);
  });
}

test('guided pairing denials explain how to check the intended trip without revealing which check failed', async () => {
  const pairing = '12AACDEF';
  for (const language of ['en-US', 'es-CO']) {
    const headers = { 'accept-language': language };
    const mismatch = fixture({ guided: true, authorization: async () => { throw new Error('Wrong pairing'); } });
    const missing = fixture({ guided: true, session: async () => null });
    const response = await mismatch.consent({ pairing }, headers);
    assert.equal(response.status, 403);
    assert.equal(response.headers.location, undefined);
    assert.equal(response.body, (await missing.consent({ pairing }, headers)).body);
    assert.doesNotMatch(response.body, /12AACDEF|fictional|Wrong pairing|opaque|grant access/);
    if (language.startsWith('es')) {
      assert.match(response.body, /Configurar asistente/);
      assert.match(response.body, /código de vinculación/);
    } else {
      assert.match(response.body, /Assistant setup/);
      assert.match(response.body, /pairing code/);
    }
  }
  const legacy = fixture({ session: async () => null });
  assert.match((await legacy.consent()).body, /Sign in and grant access/);
  assert.equal((await records.get()).size, 0);
});
