import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import handler, { configureFederation } from '../pilot-runtime.mjs';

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
