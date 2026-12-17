import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import handler, { configureFederation, configureRemote } from '../pilot-runtime.mjs';

test('the remote resource needs explicit opt-in and separate, valid verification and binding keys', () => {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' });
  const secret = () => randomBytes(32).toString('base64url');
  const env = {
    PILOT_ORIGIN: 'https://pilot.invalid', PILOT_ISSUER: 'https://issuer.invalid',
    PILOT_BINDING_KEY: secret(), PILOT_EXCHANGE_KEY: secret(), PILOT_SESSION_KEY: secret(),
    PILOT_PUBLIC_JWK: JSON.stringify(jwk),
  };
  assert.equal(configureRemote(env), undefined);
  env.PILOT_REMOTE = 'claude';
  const remote = configureRemote(env);
  assert.deepEqual(remote.jwks, { keys: [jwk] });
  assert.equal(remote.issuer, env.PILOT_ISSUER);
  assert.equal(remote.bindingKey.toString('base64url'), env.PILOT_BINDING_KEY);
  assert.equal(remote.exchangeKey, env.PILOT_EXCHANGE_KEY);
  for (const invalid of [
    { PILOT_REMOTE: 'true' }, { PILOT_ISSUER: env.PILOT_ORIGIN }, { PILOT_ISSUER: undefined },
    { PILOT_ISSUER: env.PILOT_ISSUER + '/' }, { PILOT_ISSUER: 'http://issuer.invalid' },
    { PILOT_BINDING_KEY: secret().slice(0, 42) }, { PILOT_EXCHANGE_KEY: undefined },
    { PILOT_EXCHANGE_KEY: env.PILOT_BINDING_KEY }, { PILOT_SESSION_KEY: env.PILOT_EXCHANGE_KEY },
    { PILOT_SIGNING_JWK: 'private' }, { PILOT_PUBLIC_JWK: 'null' }, { PILOT_PUBLIC_JWK: 'broken' },
    { PILOT_PUBLIC_JWK: JSON.stringify({ ...jwk, kid: 'wrong/key' }) },
    { PILOT_PUBLIC_JWK: JSON.stringify(privateKey.export({ format: 'jwk' })) },
    { PILOT_PUBLIC_JWK: JSON.stringify({ ...jwk, alg: 'ES384' }) },
    { PILOT_PUBLIC_JWK: JSON.stringify({ ...jwk, y: 'not-a-point' }) },
  ]) assert.throws(() => configureRemote({ ...env, ...invalid }), /Invalid pilot/);
});

test('an unconfigured deployment cannot serve the planner or return environment values', async () => {
  const response = { setHeader() {}, writeHead(code) { this.code = code; return this; }, end(body) { this.body = body; } };
  await handler({ headers: { host: 'pilot.invalid' }, method: 'GET', url: '/' }, response);
  assert.equal(response.code, 503);
  assert.equal(response.body, undefined);
});

test('the Google credential file refers only to a rotating deployment identity', t => {
  const folder = mkdtempSync(join(tmpdir(), 'qa-test-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const create = (id, number) => configureFederation(folder, id, number);
  assert.throws(() => create('unrelated', '123456789012'));
  assert.throws(() => create('travel-planner-qa-123456', 'invalid'));
  const { file, rotate } = create('travel-planner-qa-123456', '123456789012');
  const cfg = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(cfg.type, 'external_account');
  assert.equal(cfg.token_url, 'https://sts.googleapis.com/v1/token');
  assert.match(cfg.audience, /projects\/123456789012\/locations\/global\/workloadIdentityPools\/tp-pilot-vercel\/providers\/vercel$/);
  assert.match(cfg.service_account_impersonation_url, /planner-qa@travel-planner-qa-123456\.iam\.gserviceaccount\.com:generateAccessToken$/);
  assert.throws(() => rotate(undefined));
  for (const value of ['one.two.three', 'four.five.six']) {
    rotate(value);
    assert.equal(readFileSync(cfg.credential_source.file, 'utf8'), value);
    assert.equal(statSync(cfg.credential_source.file).mode & 0o777, 0o600);
    assert.equal(readFileSync(file, 'utf8').includes(value), false);
  }
});
