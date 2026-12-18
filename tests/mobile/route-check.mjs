import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { chromium, webkit } from 'playwright-core';
import { buildRouteCheck } from '../../scripts/route-check.mjs';
import { workspace } from '../client-fixture.mjs';

test('the one-file route check preserves the print hint and embeds all three images with its panel', async t => {
  const { root } = workspace(t);
  const html = readFileSync(await buildRouteCheck(root), 'utf8');
  const markup = html.split('<script>')[0];
  assert.ok(/<body [^>]*data-print-hint="[^"]+"[^>]*>\s*<aside id="route-check"/.test(markup));
  assert.equal(markup.match(/(?:href|src)="data:image\/svg\+xml;base64,/g)?.length, 3);
  assert.equal(/(?:href|src)="\.\//.test(markup), false);
});

async function start(t, engine) {
  const { root } = workspace(t);
  const file = pathToFileURL(await buildRouteCheck(root));
  const browser = await engine.launch();
  const errors = [];
  t.after(async () => {
    await browser.close();
    assert.deepEqual(errors, []);
  });
  const context = await browser.newContext({
    viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true, serviceWorkers: 'block',
  });
  // WebKit's offline mode blocks file navigation too. Permit only this document.
  await context.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.protocol === 'file:' && url.pathname === file.pathname && request.isNavigationRequest()) {
      return route.continue();
    }
    errors.push('Unexpected resource request');
    return route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  page.on('pageerror', error => errors.push(error.name));
  await page.goto(file.href);
  await page.locator('#route-check[data-result="initial"]').waitFor();
  await page.evaluate(() => { window.initialRouteDocument = true; });
  return page;
}

async function inspectRoute(page) {
  const ids = nodes => nodes.map(node => node.dataset.visitId);
  const visits = await page.locator('.agenda li[data-visit-id]').evaluateAll(ids);
  const markers = await page.locator('.agenda svg [data-visit-id]').evaluateAll(ids);
  const legs = await page.locator('.agenda a[data-leg-id]').evaluateAll(links => links.map(link => ({
    id: link.dataset.legId, href: link.href, label: link.parentElement.querySelector('small').textContent,
  })));
  assert.equal(visits.length, 16);
  assert.equal(new Set(visits).size, 16);
  assert.deepEqual(markers, visits);
  assert.equal(legs.length, 15);
  assert.equal(new Set(legs.map(leg => leg.id)).size, 15);
  const itinerary = await page.locator('#section-plan a').evaluateAll(links => links.map(link => link.href));
  assert.deepEqual(itinerary, legs.map(leg => leg.href));
  for (const [i, leg] of legs.entries()) {
    const url = new URL(leg.href);
    assert.equal(url.protocol, 'https:');
    assert.deepEqual(leg.id.split(':').slice(1, 3), visits.slice(i, i + 2));
    assert.deepEqual([url.searchParams.get('origin'), url.searchParams.get('destination')], leg.label.split(' → '));
  }
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  return { visits, legs };
}

async function checkAgain(page, outcome) {
  await page.getByRole('button', { name: 'Check again after reload', exact: true }).tap();
  const report = page.locator('#route-check[data-result="' + outcome + '"]');
  await report.waitFor();
  if (outcome === 'failed') {
    assert.doesNotMatch(await report.innerText(), /16\/16|15\/15|Route verified twice/);
    assert.equal(await report.locator('details').isVisible(), false);
  }
  return report.innerText();
}

for (const engine of [chromium, webkit]) {
  test(engine.name() + ' reopens the saved route with all 16 markers and 15 original links', async t => {
    const page = await start(t, engine);
    const before = await inspectRoute(page);
    const report = await checkAgain(page, 'passed');
    assert.equal(await page.evaluate(() => window.initialRouteDocument), undefined);
    assert.match(report, /16\/16/);
    assert.match(report, /15\/15/);
    assert.deepEqual(await inspectRoute(page), before);
  });
}

test('the device check rejects a wrong destination even when all 15 links remain', async t => {
  const page = await start(t, chromium);
  // Both views have the same bad URL. Checking for agreement alone must fail.
  for (const selector of ['.agenda a[data-leg-id]', '#section-plan a']) {
    await page.locator(selector).nth(7).evaluate(link => {
      const url = new URL(link.href);
      url.searchParams.set('destination', 'Wrong pier');
      link.href = url.href;
    });
  }
  await checkAgain(page, 'failed');
});

test('the device check rejects markers switched out of visit order', async t => {
  const page = await start(t, chromium);
  await page.locator('.agenda svg [data-visit-id]').evaluateAll(nodes => nodes[6].before(nodes[7]));
  await checkAgain(page, 'failed');
});

test('a line segment that misses its marker fails even with all stop IDs intact', async t => {
  const page = await start(t, chromium);
  await page.locator('#day-map polyline').evaluate(path => { path.points.getItem(5).x += 20; });
  await checkAgain(page, 'failed');
});

test('a missing trip after reload cannot be replaced with a fresh copy to pass', async t => {
  const page = await start(t, chromium);
  await page.evaluate(async () => {
    const databases = await indexedDB.databases();
    const db = databases.find(item => item.name.startsWith('travel-planner:trips:'));
    if (!db) throw new Error('Expected a saved trip before the reload');
    await new Promise((resolve, reject) => {
      const request = indexedDB.deleteDatabase(db.name);
      request.onsuccess = resolve;
      request.onerror = request.onblocked = () => reject(new Error('Could not remove the test database'));
    });
  });
  await checkAgain(page, 'failed');
  assert.equal(await page.evaluate(() => window.initialRouteDocument), undefined);
});
