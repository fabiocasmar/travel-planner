import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { chromium, webkit } from 'playwright-core';
import { installAsset, installPage } from '../install.mjs';

async function site(t) {
  const state = { online: true, version: 1 };
  const server = createServer((req, res) => {
    if (!state.online) return req.socket.destroy();
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.url === '/install-worker.js' && state.version === 2) {
      res.setHeader('Content-Type', 'text/javascript');
      return res.end(readFileSync(new URL('../install-worker.mjs', import.meta.url), 'utf8')
        .replace('You are offline', 'You are still offline'));
    }
    if (installAsset(req.url, res)) return;
    if (req.url === '/planner/api') return res.end('Private response');
    if (req.url !== '/' && req.url !== '/planner/') return res.writeHead(404).end();
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(installPage('<!doctype html><html lang="en"><head><title>Travel Planner</title></head>'
      + '<body><main><h1>Private title</h1></main></body></html>'));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { state, url: 'http://127.0.0.1:' + server.address().port };
}

test('Chromium opens, updates and recovers offline without persisting a single private response', { timeout: 45000 }, async t => {
  const { state, url } = await site(t);
  const other = await site(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 320, height: 750 }, locale: 'en-US' });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.name));
  const deep = url + '/planner/#trip=synthetic';
  await page.goto(deep);
  await page.getByText('Install Travel Planner', { exact: true }).click();
  const guide = await page.locator('details').innerText();
  assert.match(guide, /Safari.*Add to Home Screen/);
  assert.match(guide, /Chrome.*Install app/);
  await page.waitForFunction(() => navigator.serviceWorker.controller);
  assert.equal(await page.evaluate(async () => (await navigator.serviceWorker.ready).scope), url + '/');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  const cdp = await page.context().newCDPSession(page);
  const report = await cdp.send('Page.getAppManifest');
  assert.deepEqual(report.errors, []);
  assert.equal(JSON.parse(report.data).start_url, '/');
  const maskable = JSON.parse(report.data).icons.find(icon => icon.purpose === 'maskable');
  assert.equal(maskable?.sizes, '512x512');
  const mark = await page.evaluate(async path => {
    const image = new Image();
    image.src = path;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = image.naturalWidth;
    const draw = canvas.getContext('2d');
    draw.drawImage(image, 0, 0);
    const size = canvas.width;
    const rgba = draw.getImageData(0, 0, size, size).data;
    let radius = 0, transparent = false;
    for (let offset = 0; offset < rgba.length; offset += 4) {
      if (rgba[offset + 3] !== 255) transparent = true;
      if (rgba[offset] === 18 && rgba[offset + 1] === 89 && rgba[offset + 2] === 78) continue;
      const pixel = offset / 4;
      radius = Math.max(radius, Math.hypot(pixel % size + 0.5 - size / 2,
        Math.floor(pixel / size) + 0.5 - size / 2) / size);
    }
    return { radius, transparent };
  }, maskable.src);
  assert.equal(mark.transparent, false);
  assert.ok(mark.radius > 0.3 && mark.radius <= 0.4);

  assert.deepEqual(await page.evaluate(async () => Promise.all([180, 192, 512].map(async n => {
    const icon = new Image();
    icon.src = '/app-' + n + '.png';
    await icon.decode();
    return [icon.naturalWidth, icon.naturalHeight];
  }))), [[180, 180], [192, 192], [512, 512]]);
  const data = () => page.evaluate(async () => (await fetch('/planner/api', { method: 'POST' })).text());
  assert.equal(await data(), 'Private response');
  await page.reload();
  assert.equal(page.url(), deep);
  assert.deepEqual(await page.evaluate(() => caches.keys()), []);
  state.online = false;
  await assert.rejects(data());
  const offline = await page.reload();
  assert.equal(offline.status(), 503);
  assert.equal(page.url(), deep);
  assert.match(await page.locator('main').innerText(), /You are offline/);
  assert.doesNotMatch(await page.locator('body').innerText(), /Private|synthetic/);
  assert.equal(await page.evaluate(() => fetch('/oauth/authorize').then(() => true, () => false)), false);
  for (const path of ['/planner/api', '/planner/?external=1', '/oauth/authorize', '/session']) {
    const isolated = await page.context().newPage();
    await assert.rejects(isolated.goto(url + path));
    await isolated.close();
  }
  const retry = page.getByRole('button', { name: 'Try again', exact: true });
  assert.ok(await retry.isVisible());
  assert.ok((await retry.boundingBox()).height >= 44);
  const html = await offline.text();
  const headers = offline.headers();
  const policy = headers['content-security-policy'];
  assert.equal(headers['cache-control'], 'no-store');
  assert.doesNotMatch(html, /Private|synthetic/);
  assert.doesNotMatch(policy, /unsafe-inline|unsafe-eval|https?:|\*/);
  for (const directive of ['default-src', 'base-uri', 'frame-ancestors', 'form-action']) {
    assert.ok(policy.split('; ').includes(directive + " 'none'"));
  }
  for (const tag of ['script', 'style']) {
    const [[, source]] = [...html.matchAll(new RegExp('<' + tag + '>([^<]+)</' + tag + '>', 'g'))];
    const digest = createHash('sha256').update(source).digest('base64');
    assert.ok(policy.split('; ').includes(tag + "-src 'sha256-" + digest + "'"));
  }
  // A retry while still disconnected must offer the same recovery path.
  const repeated = page.waitForNavigation();
  await retry.click();
  assert.equal((await repeated).status(), 503);
  assert.equal(page.url(), deep);
  assert.deepEqual(await page.evaluate(() => caches.keys()), []);
  state.online = true;
  await retry.click();
  await page.getByText('Private title').waitFor();
  assert.equal(page.url(), deep);
  state.version++;
  await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.ready;
    const changed = new Promise(resolve => navigator.serviceWorker.addEventListener('controllerchange', () => resolve(), { once: true }));
    await reg.update();
    await changed;
  });
  state.online = false;
  await page.reload();
  await page.getByText('You are still offline').waitFor();
  assert.deepEqual(await page.evaluate(() => caches.keys()), []);
  await page.goto(other.url + '/outside');
  assert.equal(await page.evaluate(() => navigator.serviceWorker.controller), null);
  assert.deepEqual(errors, []);
});

test('a Spanish offline launch retries on reconnect without a browser reload control', async t => {
  const { url, state } = await site(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ locale: 'es-ES', viewport: { width: 320, height: 700 } });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  await page.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }));
  await page.goto(url);
  await page.waitForFunction(() => navigator.serviceWorker.controller);
  state.online = false;
  const deep = url + '/#trip=synthetic';
  // Navigate from a different path so the request reaches the worker.
  await page.goto(url + '/planner/');
  assert.equal((await page.goto(deep)).status(), 503);
  assert.equal(await page.locator('html').getAttribute('lang'), 'es');
  assert.ok(await page.getByRole('button', { name: 'Reintentar', exact: true }).isVisible());
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.doesNotMatch(await page.locator('body').innerText(), /Private|synthetic/);
  // The loopback server drops real requests. Toggle only the page's
  // connectivity signal so the worker is reachable when Chromium fires online.
  const session = await context.newCDPSession(page);
  const connection = offline => session.send('Network.overrideNetworkState', {
    offline, latency: 0, uploadThroughput: -1, downloadThroughput: -1,
  });
  await connection(true);
  await page.waitForFunction(() => !navigator.onLine);
  state.online = true;
  const retry = page.waitForNavigation();
  await connection(false);
  assert.equal((await retry).status(), 200);
  await session.detach();
  await page.getByRole('heading', { name: 'Private title' }).waitFor();
  assert.equal(page.url(), deep);
  assert.deepEqual(await page.evaluate(() => caches.keys()), []);
  assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0);
});

for (const engine of [chromium, webkit]) {
  test(engine.name() + ' keeps the guide and a visible warning when workers are missing', async t => {
    const { url } = await site(t);
    const browser = await engine.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 320, height: 700 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.name));
    await page.addInitScript(() => { delete Navigator.prototype.serviceWorker; });
    await page.goto(url);
    assert.ok(await page.evaluate(() => isSecureContext && !('serviceWorker' in navigator)));
    const summary = page.getByText('Install Travel Planner', { exact: true });
    assert.ok(await summary.isVisible());
    assert.equal(await page.locator('details').getAttribute('open'), null);
    const status = page.getByRole('status');
    assert.ok(await status.isVisible());
    assert.match(await status.innerText(), /Offline launch is unavailable/);
    await page.evaluate(() => { document.documentElement.lang = 'es'; });
    assert.match(await status.innerText(), /No se pudo activar/);
    await page.getByText('Instalar Travel Planner', { exact: true }).click();
    assert.match(await page.locator('details').innerText(), /Safari.*Compartir/);
    await page.evaluate(() => window.dispatchEvent(new Event('appinstalled')));
    assert.ok(await summary.isHidden());
    assert.match(await status.innerText(), /Usa la aplicación en línea/);
    await page.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }));
    await page.reload();
    assert.ok(await summary.isHidden());
    assert.equal(await status.innerText(), 'Offline launch is unavailable. Use the app online.');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.deepEqual(errors, []);
  });
}

async function offerInstallation(page) {
  return page.evaluate(() => {
    const event = new Event('beforeinstallprompt', { cancelable: true });
    window.requests = 0;
    event.prompt = async () => { window.requests++; };
    event.userChoice = Promise.resolve({ outcome: 'dismissed' });
    return !window.dispatchEvent(event);
  });
}

test('a captured prompt stays reachable while the installation guide is closed', async t => {
  const { url } = await site(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 700 }, hasTouch: true });
  await page.goto(url);
  const button = page.getByRole('button', { name: 'Install app', exact: true });
  assert.ok(await button.isHidden());
  assert.ok(await page.evaluate(() => window.dispatchEvent(new Event('beforeinstallprompt', { cancelable: true }))));
  assert.ok(await button.isHidden());
  assert.ok(await offerInstallation(page));
  assert.equal(await page.locator('details').getAttribute('open'), null);
  assert.ok(await button.isVisible());
  await page.evaluate(() => { document.documentElement.lang = 'es'; });
  const localized = page.getByRole('button', { name: 'Instalar aplicación', exact: true });
  assert.ok(await localized.isVisible());
  await localized.tap();
  assert.equal(await page.evaluate(() => window.requests), 1);
  assert.ok(await localized.isHidden());
  assert.ok(await page.locator('summary').evaluate(node => node === document.activeElement));
});

test('installation guidance follows the app language, prompt dismissal and standalone launch', async t => {
  const { url } = await site(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.goto(url);
  await page.evaluate(() => { document.documentElement.lang = 'es'; });
  await page.getByText('Instalar Travel Planner').click();
  assert.match(await page.locator('details').innerText(), /Safari.*Compartir/);
  assert.ok(await offerInstallation(page));
  await page.getByRole('button', { name: 'Instalar aplicación' }).click();
  assert.equal(await page.evaluate(() => window.requests), 1);
  assert.equal(await page.locator('summary').evaluate(e => e === document.activeElement), true);
  await page.evaluate(() => window.dispatchEvent(new Event('appinstalled')));
  assert.equal(await page.locator('details').isVisible(), false);
  await page.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }));
  await page.reload();
  assert.equal(await page.locator('details').isVisible(), false);
  assert.equal(await offerInstallation(page), false);
  assert.ok(await page.getByRole('button', { name: 'Install app' }).isHidden());
});

test('a failed registration keeps sign-in available and explains the limitation', async t => {
  const { url } = await site(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.addInitScript(() => {
    navigator.serviceWorker.register = async () => { throw new Error('Installation disabled'); };
  });
  await page.goto(url);
  assert.equal(await page.locator('details').getAttribute('open'), null);
  const status = page.getByRole('status');
  assert.ok(await status.isVisible());
  assert.match(await status.innerText(), /Offline launch is unavailable/);
  const session = await page.context().newCDPSession(page);
  const { nodes } = await session.send('Accessibility.getFullAXTree');
  const warning = nodes.find(node => !node.ignored && node.role?.value === 'status');
  assert.equal(warning?.properties.find(prop => prop.name === 'live')?.value.value, 'polite');
  assert.equal(warning?.properties.find(prop => prop.name === 'atomic')?.value.value, true);
  await session.detach();
  assert.ok(await offerInstallation(page));
  const install = page.getByRole('button', { name: 'Install app' });
  assert.ok(await install.isVisible());
  await install.click();
  assert.equal(await page.evaluate(() => window.requests), 1);
  assert.match(await page.getByRole('status').innerText(), /Offline launch is unavailable/);
  assert.ok(await page.getByText('Private title').isVisible());
  assert.deepEqual(await page.evaluate(() => caches.keys()), []);
});

test('the static install handler never serves extra sizes, query variants or other endpoints', () => {
  for (const path of ['/app-2048.png', '/install.js?x', '/app.webmanifest/', '/planner/api', '/session',
    '/shared/', '/install-worker.js/../app.webmanifest', 'https://example.test/app.webmanifest']) {
    assert.equal(installAsset(path, {}), false);
  }
  const html = installPage('<html><head></head><body>Unchanged</body></html>');
  assert.ok(html.endsWith('</head><body>Unchanged</body></html>'));
  assert.equal(html.match(/rel="manifest"/g).length, 1);
});

for (const engine of [chromium, webkit]) {
  test(engine.name() + ' uses only the saved interface language when reopening the installed planner offline', async t => {
    const { state, url } = await site(t);
    const browser = await engine.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ locale: 'en-US', viewport: { width: 320, height: 700 }, hasTouch: true });
    page.setDefaultTimeout(7500);
    const errors = [];
    page.on('pageerror', error => errors.push(error.name));
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'standalone', { value: true });
      const get = Storage.prototype.getItem;
      window.readKeys = [];
      Storage.prototype.getItem = function (key) {
        window.readKeys.push(key);
        return get.call(this, key);
      };
    });
    const link = url + '/planner/#trip=test-route';
    await page.goto(link);
    await page.waitForFunction(() => navigator.serviceWorker.controller);
    await page.evaluate(() => {
      localStorage.setItem('travel-planner:language', 'es');
      localStorage.setItem('unrelated', 'Never show this');
    });
    state.online = false;
    await page.reload();
    assert.equal(await page.locator('html').getAttribute('lang'), 'es');
    assert.equal(await page.title(), 'Sin conexión');
    assert.ok(await page.getByRole('button', { name: 'Reintentar' }).isVisible());
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.deepEqual(await page.evaluate(() => window.readKeys), ['travel-planner:language']);
    assert.doesNotMatch(await page.content(), /test-route|Never show|Private title/);
    await page.evaluate(() => localStorage.setItem('travel-planner:language', 'invalid'));
    await page.reload();
    assert.equal(await page.title(), 'You are offline');
    await page.addInitScript(() => {
      Object.defineProperty(window, 'localStorage', { get() { throw new Error('Storage blocked'); } });
    });
    await page.reload();
    assert.ok(await page.getByRole('button', { name: 'Try again' }).isVisible());
    assert.deepEqual(await page.evaluate(() => caches.keys()), []);
    state.online = true;
    await page.getByRole('button', { name: 'Try again' }).tap();
    await page.getByText('Private title').waitFor();
    assert.equal(page.url(), link);
    assert.deepEqual(errors, []);
  });
}
