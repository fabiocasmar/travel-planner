import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium, webkit } from 'playwright-core';
import { login } from '../../src/i18n/login.mjs';
import { createGoogleLogin } from '../google-login.mjs';
import { buildGoogleLogin } from '../../scripts/build-google-login.mjs';

const origin = 'https://planner.invalid';
const root = fileURLToPath(new URL('../../', import.meta.url));
const projectId = ['demo', randomUUID().slice(0, 8)].join('-');
const config = { projectId, apiKey: randomUUID(), authDomain: projectId + '.firebaseapp.com' };

test('login accepts only public Firebase settings and a project-bound frame origin', () => {
  const other = 'elsewhere.invalid';
  for (const bad of [
    { apiKey: null }, { apiKey: config.apiKey + '" onerror="' }, { projectId: [projectId] },
    { authDomain: other }, { authDomain: config.authDomain + '/extra' },
    { authDomain: config.authDomain + '; script-src *' },
  ]) assert.throws(() => createGoogleLogin({ ...config, ...bad }), TypeError);
  const secret = randomUUID();
  const { html, csp } = createGoogleLogin({ ...config, secret });
  assert.ok(!html.includes(secret));
  assert.doesNotMatch(html, /type="password"|type="email"/);
  assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval|\*/);
  const policies = csp.split('; ');
  for (const rule of ["default-src 'none'", "frame-ancestors 'none'", "form-action 'none'",
    "base-uri 'none'", 'frame-src https://' + config.authDomain]) assert.ok(policies.includes(rule));
});

// Exercise the real, locally bundled Firebase popup flow. Stand in for the
// external iframe's event bridge and identity API at the network boundary.
function bridge() {
  let notify;
  const frame = {
    restyle() {},
    ping() { return Promise.resolve(); },
    register(name, handler) { if (name === 'authEvent') notify = handler; },
    send() {},
  };
  window.gapi = {
    load(name, options) { options.callback(); },
    iframes: { getContext: () => ({ open: (options, ready) => ready(frame) }) },
  };
  window.open = url => {
    if (window.blockPopup) return null;
    const popup = new URL(url);
    window.choice = {
      origin: popup.origin, provider: popup.searchParams.get('providerId'),
      prompt: JSON.parse(popup.searchParams.get('customParameters') || '{}').prompt,
    };
    setTimeout(() => notify({ authEvent: {
      type: 'signInViaPopup', eventId: popup.searchParams.get('eventId'),
      sessionId: crypto.randomUUID(), urlResponse: url,
    } }), 0);
    return { closed: false, focus() {}, close() {} };
  };
  window[new URL(document.currentScript.src).searchParams.get('onload')]();
}

test('Google popup works on a narrow screen and exchanges only the Firebase ID token for a 204 session', async t => {
  const engine = process.env.GOOGLE_LOGIN_ENGINE === 'webkit' ? webkit : chromium;
  const browser = await engine.launch(engine === chromium ? { args: ['--host-resolver-rules=MAP * ~NOTFOUND'] } : {});
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 640 }, serviceWorkers: 'block' });
  page.setDefaultTimeout(5000);
  let { html, csp } = createGoogleLogin(config);
  const bundle = buildGoogleLogin(root);
  const logs = [], requests = [], unexpected = [];
  page.on('console', event => logs.push(event.text()));
  page.on('pageerror', error => logs.push(error.message));
  const idToken = randomUUID(), refreshToken = randomUUID(), localId = randomUUID();
  const email = [randomUUID(), 'example.invalid'].join('@');
  const providerId = 'google.com';
  const user = { localId, email, emailVerified: true, providerUserInfo: [{ providerId, email, rawId: localId }] };
  let refused = true, status = 403;
  await page.context().route('**/*', async route => {
    const request = route.request(), { origin: host, pathname } = new URL(request.url());
    if (host === origin) {
      if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: html, headers: {
        'Content-Security-Policy': csp, 'Referrer-Policy': 'no-referrer',
        'Cross-Origin-Opener-Policy': 'same-origin-allow-popups',
      } });
      if (pathname === '/google-start.mjs') return route.fulfill({ contentType: 'text/javascript', body: bundle });
      if (pathname === '/session') {
        requests.push({ method: request.method(), url: request.url(), body: request.postDataJSON() });
        return route.fulfill({ status });
      }
      if (pathname === '/shared/' || pathname === '/planner/') return route.fulfill({ contentType: 'text/html', body: 'Trip' });
    }
    if (host === 'https://apis.google.com' && pathname === '/js/api.js') {
      return route.fulfill({ contentType: 'text/javascript', body: '(' + bridge.toString() + ')()' });
    }
    if (host === 'https://identitytoolkit.googleapis.com') {
      const respond = (json, status = 200) => route.fulfill({ status, json, headers: { 'Access-Control-Allow-Origin': origin } });
      if (pathname === '/v1/projects') return respond({ authorizedDomains: ['planner.invalid'] });
      if (pathname === '/v1/accounts:signInWithIdp') {
        if (refused) return respond({ error: { message: 'ADMIN_ONLY_OPERATION' } }, 400);
        return respond({ localId, email, idToken, refreshToken, providerId, expiresIn: '3600' });
      }
      if (pathname === '/v1/accounts:lookup') return respond({ users: [user] });
    }
    unexpected.push(pathname);
    return route.abort();
  });
  await page.goto(origin);
  const button = page.getByRole('button', { name: 'Continue with Google' });
  const alert = page.getByRole('alert');
  assert.ok((await button.boundingBox()).height >= 44);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  async function deny() {
    await button.click();
    await alert.waitFor();
    assert.equal(page.url(), origin + '/');
    assert.ok(await button.isEnabled());
    const text = await alert.innerText();
    assert.ok(text && ![email, localId, 'ADMIN_ONLY_OPERATION', idToken].some(value => text.includes(value)));
    return text;
  }
  await page.evaluate(() => { window.blockPopup = true; });
  const blocked = await deny();
  assert.match(blocked, /pop-up/i);
  await page.evaluate(() => { window.blockPopup = false; });
  await page.locator('#language').selectOption('es');
  assert.notEqual(await page.locator('h1').innerText(), 'Open your trip');
  assert.equal(await alert.innerText(), login[blocked]);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.locator('button').click();
  await alert.waitFor();
  const translated = await alert.innerText();
  await page.locator('#language').selectOption('en');
  const denied = await deny();
  assert.notEqual(translated, denied);
  assert.match(denied, /invit/i);
  assert.deepEqual(requests, []);
  assert.deepEqual(await page.evaluate(() => window.choice),
    { origin: 'https://' + config.authDomain, provider: providerId, prompt: 'select_account' });
  refused = false;
  assert.equal(await deny(), denied);
  status = 200;
  await deny();
  status = 204;
  await button.click();
  await page.waitForURL(origin + '/shared/');
  assert.deepEqual(requests, Array(3).fill({ method: 'POST', url: origin + '/session', body: { token: idToken } }));
  ({ html, csp } = createGoogleLogin({ ...config, planner: true }));
  const fragment = '#trip=' + randomUUID();
  await page.goto(origin + '/' + fragment);
  await button.click();
  await page.waitForURL(origin + '/planner/' + fragment);
  assert.deepEqual(requests.at(-1), { method: 'POST', url: origin + '/session', body: { token: idToken } });
  assert.deepEqual(unexpected, []);
  const stored = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]));
  for (const value of [email, idToken, refreshToken, localId]) {
    assert.ok(!stored.includes(value) && !logs.join(' ').includes(value));
  }
});
