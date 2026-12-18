import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { pilot } from '../../src/i18n/pilot.mjs';
import { createPilotLogin } from '../pilot-login.mjs';

const key = randomUUID();
const origin = 'https://pilot.invalid';
const signIn = 'https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=' + key;

test('only a well-formed public Web API key can be embedded in the page', () => {
  for (const bad of [undefined, [key], 'x'.repeat(29), 'x'.repeat(65), key + '&x=1', key + '</script>']) {
    assert.throws(() => createPilotLogin(bad), TypeError);
  }
  for (const valid of ['_'.repeat(30), '-'.repeat(64)]) assert.ok(createPilotLogin(valid).html);
});

test('the login policy allows only the generated script, style and two request destinations', () => {
  const { csp } = createPilotLogin(key);
  const policies = csp.split(';').map(value => value.trim());
  for (const rule of ["default-src 'none'", "connect-src 'self' https://identitytoolkit.googleapis.com",
    "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'"]) assert.ok(policies.includes(rule));
  for (const type of ['style', 'script']) {
    assert.match(policies.find(rule => rule.startsWith(type + '-src ')), /^[a-z]+-src 'sha256-[A-Za-z0-9+/]{43}='$/);
  }
});

test('sign-in exchanges only a valid ID token, hides denials and opens the trip only on 204', async t => {
  const { html, csp } = createPilotLogin(key);
  // Intercept every request and prevent DNS resolution even if interception regresses.
  const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP * ~NOTFOUND'] });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 640 }, serviceWorkers: 'block' });
  page.setDefaultTimeout(5000);
  const email = [randomUUID(), 'example.invalid'].join('@');
  const password = randomUUID(), idToken = randomUUID(), refreshToken = randomUUID();
  const sent = [], logs = [];
  page.on('console', event => logs.push(event.text()));
  page.on('pageerror', error => logs.push(error.message));
  // Observe the browser's request policy before interception changes caching.
  await page.addInitScript(() => {
    const send = window.fetch;
    window.policies = [];
    window.fetch = (...args) => {
      const { credentials, cache, redirect, referrerPolicy } = new Request(...args);
      window.policies.push({ credentials, cache, redirect, referrerPolicy });
      return send(...args);
    };
  });
  let auth = { status: 400, json: { error: { message: 'EMAIL_NOT_FOUND' } } };
  let status = 403;
  await page.route('**/*', async route => {
    const request = route.request();
    const url = request.url();
    if (url === origin + '/') return route.fulfill({ contentType: 'text/html', body: html,
      headers: { 'Content-Security-Policy': csp, 'Referrer-Policy': 'no-referrer' } });
    if (url === origin + '/shared/') return route.fulfill({ contentType: 'text/html', body: 'Shared trip' });
    sent.push({ url, method: request.method(), headers: await request.allHeaders(), body: request.postDataJSON() });
    if (url === signIn) return route.fulfill({ ...auth, headers: { 'Access-Control-Allow-Origin': origin } });
    if (url === origin + '/session') return route.fulfill({ status });
    return route.abort();
  });

  await page.goto(origin);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const input = page.getByLabel('Password');
  const submit = page.getByRole('button', { name: 'Sign in' });
  const alert = page.getByRole('alert');
  assert.ok((await submit.boundingBox()).height >= 44);
  await page.getByLabel('Email').fill(email);
  const attempt = async () => {
    await input.fill(password);
    await submit.click();
  };

  let denial;
  const rejected = async expected => {
    sent.length = 0;
    await attempt();
    await alert.waitFor({ state: 'visible' });
    assert.deepEqual(sent.map(request => request.url), expected);
    assert.equal(page.url(), origin + '/');
    assert.equal(await input.inputValue(), '');
    assert.ok(await submit.isEnabled());
    denial ??= await alert.innerText();
    assert.ok(denial && !denial.includes('EMAIL_NOT_FOUND'));
    assert.equal(await alert.innerText(), denial);
  };

  await rejected([signIn]);
  auth = { status: 200, json: { refreshToken } };
  await rejected([signIn]);
  auth.json = { idToken, refreshToken };
  await rejected([signIn, origin + '/session']);
  status = 200;
  await rejected([signIn, origin + '/session']);
  const policy = { cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer' };
  assert.deepEqual(await page.evaluate(() => window.policies.slice(-2)), [
    { ...policy, credentials: 'omit' }, { ...policy, credentials: 'same-origin' },
  ]);

  sent.length = 0;
  status = 204;
  await attempt();
  await page.waitForURL(origin + '/shared/');
  assert.deepEqual(sent.map(request => request.url), [signIn, origin + '/session']);
  assert.deepEqual(sent[0].body, { email, password, returnSecureToken: true });
  assert.deepEqual(sent[1].body, { token: idToken });
  for (const { method, headers } of sent) {
    assert.equal(method, 'POST');
    assert.equal(headers['content-type'], 'application/json');
    assert.equal(headers.referer, undefined);
    assert.equal(headers.origin, origin);
  }
  assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0);
  for (const secret of [email, password, idToken, refreshToken]) {
    assert.ok(!logs.join(' ').includes(secret));
    assert.ok(!denial.includes(secret));
  }
});

test('password pilot language stays on the device and retains the typed email', async t => {
  const { html, csp } = createPilotLogin(key);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 680 } });
  await page.route('**/*', route => route.request().url() === origin + '/' ? route.fulfill({
    contentType: 'text/html', body: html, headers: { 'Content-Security-Policy': csp },
  }) : route.abort());
  await page.goto(origin);
  const language = page.locator('#language');
  assert.equal(await language.count(), 1);
  const email = [randomUUID(), 'example.invalid'].join('@');
  await page.locator('#email').fill(email);
  await language.selectOption('es');
  assert.equal(await page.locator('#email').inputValue(), email);
  const input = page.locator('#email');
  const password = page.locator('#password');
  await input.fill('invalid');
  await page.locator('button').click();
  assert.equal(await input.evaluate(field => field.validationMessage), pilot['Enter a valid email address.']);
  assert.equal(await password.evaluate(field => field.validationMessage), pilot['Please complete this field.']);
  await input.fill(email);
  assert.equal(await input.evaluate(field => field.validationMessage), '');
  assert.notEqual(await page.locator('button').innerText(), 'Sign in');
  await page.reload();
  assert.equal(await language.inputValue(), 'es');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.deepEqual(await page.evaluate(() => Object.values(localStorage)), ['es']);
  await page.locator('#email').fill(email);
  await page.locator('#password').fill(randomUUID());
  await page.locator('button').click();
  const alert = page.getByRole('alert');
  await alert.waitFor();
  const denial = 'Could not sign in. Check your test account details and try again.';
  assert.equal(await alert.innerText(), pilot[denial]);
  await language.selectOption('en');
  assert.equal(await alert.innerText(), denial);
});

test('password login covers bound elements and script messages, and missing shell keys fall back to English', async t => {
  const { html } = createPilotLogin(key);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route('**/*', route => route.abort());
  await page.setContent(html);
  const keys = await page.locator('title,h1,.mode,#hint,label,.reminder')
    .evaluateAll(nodes => nodes.map(node => node.lastChild.data.trim()));
  for (const [, message] of html.matchAll(/\bt\('([^']+)'/g)) keys.push(message);
  for (const message of keys) assert.ok(Object.hasOwn(pilot, message) && pilot[message].trim(), message);
  const missing = await browser.newPage();
  await missing.route('**/*', route => route.abort());
  await missing.setContent(html.replace(/<h1[^>]*>[^<]*<\/h1>/, '<h1>New sign-in heading</h1>'));
  await missing.locator('#language').selectOption('es');
  assert.equal(await missing.locator('h1').innerText(), 'New sign-in heading');
  assert.equal(await missing.locator('button').innerText(), pilot['Sign in']);
});
