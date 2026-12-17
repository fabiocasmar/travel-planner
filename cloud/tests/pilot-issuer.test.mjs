import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { createLocalJWKSet, jwtVerify } from 'jose';
import { createPilotIssuer } from '../pilot-issuer.mjs';

const origin = 'https://planner.invalid';
const issuer = 'https://issuer.invalid';
const metadata = '/.well-known/oauth-authorization-server';
const resource = origin + '/mcp';
const client = 'claude-pilot';
const nonce = () => randomBytes(32).toString('base64url');
const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const env = {
  VERCEL_ENV: 'production', PILOT_ISSUER: issuer, PILOT_ORIGIN: origin, PILOT_EXCHANGE_KEY: nonce(),
  PILOT_SIGNING_JWK: JSON.stringify({ ...privateKey.export({ format: 'jwk' }), kid: 'pilot' }),
};
const fields = {
  code: nonce(), code_verifier: nonce(), client_id: client, resource,
  redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
};
const form = new URLSearchParams({ grant_type: 'authorization_code', ...fields }).toString();
const claims = {
  sub: nonce(), client_id: client, grant_id: randomUUID(), scope: 'trip:read trip:propose',
  binding: 'header..nonce.ciphertext.tag',
};

async function call(handler, { method = 'POST', url = '/token', body = form, headers } = {}) {
  const req = Readable.from([Buffer.from(body)]);
  Object.assign(req, { method, url, headers: {
    host: 'issuer.invalid', 'content-type': 'application/x-www-form-urlencoded; charset=UTF-8', ...headers,
  } });
  const response = {
    headers: new Headers(),
    setHeader(k, v) { this.headers.set(k, v); },
    writeHead(status) { this.status = status; return this; },
    end(data) { this.body = data && JSON.parse(data); },
  };
  await handler(req, response);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  return response;
}

test('discovery advertises the registered public code flow without exposing secrets or registration', async () => {
  const handler = createPilotIssuer(env, assert.fail);
  const reply = await call(handler, { method: 'GET', url: metadata });
  assert.equal(reply.status, 200);
  assert.deepEqual(reply.body, {
    issuer, authorization_endpoint: origin + '/oauth/authorize', token_endpoint: issuer + '/token',
    scopes_supported: ['trip:read', 'trip:propose'], response_types_supported: ['code'],
    grant_types_supported: ['authorization_code'], token_endpoint_auth_methods_supported: ['none'],
    code_challenge_methods_supported: ['S256'],
  });
});

test('one-time exchange produces a short-lived, resource-bound token verified with the pinned public key', async () => {
  let redeemed = false;
  const handler = createPilotIssuer(env, async (url, options) => {
    const req = new Request(url, options);
    assert.equal(req.url, origin + '/oauth/redeem');
    assert.equal(req.method, 'POST');
    assert.equal(req.headers.get('Authorization'), 'Bearer ' + env.PILOT_EXCHANGE_KEY);
    assert.equal(req.headers.get('content-type'), 'application/json');
    assert.equal(req.headers.has('cookie'), false);
    assert.equal(req.redirect, 'error');
    assert.deepEqual(await req.json(), fields);
    if (redeemed) return Response.json({ error: 'invalid_grant' }, { status: 400 });
    redeemed = true;
    return Response.json(claims);
  });
  const start = Math.floor(Date.now() / 1000);
  const { status, body } = await call(handler);
  assert.equal(status, 200);
  assert.deepEqual(Object.keys(body).sort(), ['access_token', 'expires_in', 'scope', 'token_type']);
  assert.equal(body.token_type, 'Bearer');
  assert.equal(body.scope, claims.scope);
  const keys = createLocalJWKSet({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'pilot' }] });
  const { payload, protectedHeader } = await jwtVerify(body.access_token, keys, {
    issuer, audience: resource, typ: 'at+jwt', algorithms: ['ES256'],
  });
  assert.equal(protectedHeader.kid, 'pilot');
  const { jti, iat, exp, ...bound } = payload;
  assert.ok(Number.isSafeInteger(iat) && iat >= start && iat <= Date.now() / 1000);
  assert.ok(Number.isSafeInteger(exp) && exp > iat && exp - iat <= 300);
  assert.equal(body.expires_in, exp - iat);
  assert.ok(jti);
  assert.deepEqual(bound, { iss: issuer, aud: resource, ...claims });
  const replay = await call(handler);
  assert.equal(replay.status, 400);
  assert.deepEqual(replay.body, { error: 'invalid_grant' });
});

test('bad configuration, aliases and malformed requests never reach the planner', async () => {
  let attempts = 0;
  const request = async () => { attempts++; return Response.json(claims); };
  const jwk = JSON.parse(env.PILOT_SIGNING_JWK);
  for (const invalid of [
    { VERCEL_ENV: 'preview' }, { PILOT_ORIGIN: issuer }, { PILOT_ORIGIN: 'http://planner.invalid' },
    { PILOT_ISSUER: issuer + '/extra' }, { PILOT_EXCHANGE_KEY: '' },
    { PILOT_SESSION_KEY: nonce() }, { PILOT_BINDING_KEY: nonce() }, { GOOGLE_APPLICATION_CREDENTIALS: 'config' },
    { PILOT_EXCHANGE_KEY: jwk.d }, { PILOT_EXCHANGE_KEY: 'Z'.repeat(43) },
    { PILOT_SIGNING_JWK: JSON.stringify({ ...jwk, kid: { key: 'wrong' } }) },
    { PILOT_SIGNING_JWK: JSON.stringify({ ...jwk, alg: 'ES384' }) },
    { PILOT_SIGNING_JWK: JSON.stringify(publicKey.export({ format: 'jwk' })) },
  ]) assert.throws(() => createPilotIssuer({ ...env, ...invalid }, request));
  const handler = createPilotIssuer(env, request);
  for (const headers of [
    { host: 'alias.invalid' }, { origin: 'https://other.invalid' }, { authorization: 'Basic invalid' },
    { 'content-type': 'application/json' }, { 'content-length': '9000' },
  ]) assert.ok((await call(handler, { headers })).status >= 400);
  for (const path of ['/token?query', '/mcp', '/', metadata]) {
    assert.equal((await call(handler, { url: path })).status, 404);
  }
  for (const change of [
    { client_id: 'another' }, { grant_type: 'refresh_token' }, { code_verifier: 'x' },
    { code: 'Z'.repeat(43) },
    { code_verifier: 'x'.repeat(129) }, { code_verifier: nonce() + '/' }, { code: '' },
    { resource: resource + '/' }, { redirect_uri: fields.redirect_uri + '/other' },
  ]) {
    const body = new URLSearchParams({ grant_type: 'authorization_code', ...fields, ...change }).toString();
    assert.equal((await call(handler, { body })).status, 400);
  }
  for (const body of [form + '&code=' + fields.code, form + '&extra=x', 'x'.repeat(8192)]) {
    assert.ok((await call(handler, { body })).status >= 400);
  }
  assert.equal(attempts, 0);
});

test('malformed and denied exchanges never leak upstream details or issue a token', async () => {
  for (const change of [
    { client_id: 'another' }, { scope: 'trip:admin' }, { sub: '' }, { binding: '' },
    { grant_id: null }, { trip_id: 'private' },
  ]) {
    const handler = createPilotIssuer(env, async () => Response.json({ ...claims, ...change }));
    const response = await call(handler);
    assert.ok(response.status >= 400);
    assert.deepEqual(Object.keys(response.body), ['error']);
  }
  for (const request of [
    async () => new Response('private info', { status: 401 }),
    async () => { throw new Error('private info'); },
    async () => new Response('private info'),
  ]) {
    const response = await call(createPilotIssuer(env, request));
    assert.ok(response.status >= 400);
    assert.deepEqual(Object.keys(response.body), ['error']);
    assert.ok(!JSON.stringify(response.body).includes('private info'));
  }
});

test('a busy issuer bounds redemption calls per instance and recovers in the next minute', async () => {
  let now = Date.now();
  const handler = createPilotIssuer(env, async () => Response.json({}, { status: 400 }), () => now);
  let status;
  for (let i = 0; i < 100 && status !== 429; i++) status = (await call(handler)).status;
  assert.equal(status, 429);
  now += 61000;
  assert.equal((await call(handler)).status, 400);
});

test('the issuer deployment contains one standalone function and routes only metadata and exchange', async t => {
  const { buildPilotIssuer } = await import('../../scripts/build-pilot-issuer.mjs');
  const root = mkdtempSync(join(tmpdir(), 'issuer-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'cloud'));
  const source = join(root, 'cloud', 'pilot-issuer.mjs');
  cpSync(new URL('../pilot-issuer.mjs', import.meta.url), source);
  writeFileSync(join(root, 'cloud', 'pilot-runtime.mjs'), 'must not ship');
  writeFileSync(join(root, 'cloud', '.env'), 'must not ship');

  const output = join(buildPilotIssuer(root), '.vercel/output');
  const files = readdirSync(output, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name).slice(output.length + 1));
  const func = 'functions/issuer.func/';
  assert.deepEqual(files.sort(), ['config.json', func + '.vc-config.json', func + 'pilot-issuer.mjs']);
  const json = file => JSON.parse(readFileSync(join(output, file), 'utf8'));
  const { version, routes } = json('config.json');
  assert.equal(version, 3);
  const match = (method, path) => routes.find(route =>
    (!route.methods || route.methods.includes(method)) && new RegExp(route.src).test(path));
  assert.equal(match('GET', metadata).dest, '/issuer');
  assert.equal(match('POST', '/token').dest, '/issuer');
  for (const [method, path] of [['POST', metadata], ['GET', '/token'], ['GET', '/mcp'], ['GET', '/issuer'],
    ['GET', '/xwell-known/oauth-authorization-server'], ['POST', '/oauth/redeem']]) {
    assert.equal(match(method, path).status, 404);
  }
  const runtime = json(func + '.vc-config.json');
  const { createPilotIssuer: deployed } = await import(join(output, func, runtime.handler));
  assert.equal((await call(deployed(env), { method: 'GET', url: metadata })).status, 200);
  rmSync(source);
  symlinkSync(join(root, 'cloud', '.env'), source);
  assert.throws(() => buildPilotIssuer(root), /linked/i);
  rmSync(source);
  writeFileSync(source, 'unsafe' + '@example.invalid');
  assert.throws(() => buildPilotIssuer(root), /private/i);
});
