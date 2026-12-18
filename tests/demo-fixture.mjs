import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildDemo } from '../scripts/build.mjs';
import { workspace } from './client-fixture.mjs';

export const button = (page, name) => page.getByRole('button', { name, exact: true });
export const tap = (page, name) => button(page, name).tap();
export const money = async element => (await element.innerText()).replace(/\s/g, '');
export const fits = async page => assert.deepEqual(await page.evaluate(() =>
  [...document.querySelectorAll('html, section, article, button, select')].filter(el => el.scrollWidth > el.clientWidth + 1)
    .map(el => el.tagName + ' ' + el.id)), []);

export async function demoFile(t, engine, width) {
  const { root, dist } = workspace(t);
  await buildDemo(root);
  const browser = await engine.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ hasTouch: true, viewport: { width, height: 780 } });
  const url = pathToFileURL(join(root, 'dist-demo', 'index.html')).href;
  const allowed = new Set(['index.html', 'styles.css', 'app.js', 'icon.svg', 'landscape.svg']
    .map(file => new URL(file, url).href));
  const failures = [];
  await context.route('**/*', route => {
    const req = route.request();
    if (req.url().startsWith('file:') && req.method() === 'GET') return route.continue();
    failures.push('Non-file request');
    return route.abort();
  });
  const open = async blocked => {
    const page = await context.newPage();
    page.setDefaultTimeout(4500);
    page.on('pageerror', error => failures.push(error.name));
    page.on('request', request => { if (!allowed.has(request.url())) failures.push('Unlisted resource'); });
    page.on('popup', () => failures.push('Popup'));
    await page.addInitScript(block => {
      window.demoProbes = [];
      document.addEventListener('securitypolicyviolation', e => window.demoProbes.push(e.violatedDirective));
      if (!block) return;
      for (const key of ['localStorage', 'sessionStorage', 'indexedDB', 'caches', 'BroadcastChannel']) {
        Object.defineProperty(window, key, { configurable: true, get() {
          window.demoProbes.push(key);
          throw new DOMException('Blocked', 'SecurityError');
        } });
      }
    }, blocked);
    await page.goto(url);
    await button(page, 'Reset demo').waitFor();
    t.after(async () => {
      if (!page.isClosed()) assert.deepEqual(await page.evaluate(() => window.demoProbes), []);
      assert.deepEqual(failures, []);
    });
    return page;
  };
  return { root, dist, context, open, failures };
}
