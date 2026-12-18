import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium, webkit } from 'playwright-core';
import { owner } from '../../src/i18n/owner.mjs';
import { setup } from './helpers/owner-page.mjs';

const success = 'Itinerary restored. Reopen the trip to see the latest revision.';

async function held(t, engine, { action = 'restoreItinerary', status = 200 } = {}) {
  const { page, url, click, button, requests, errors } = await setup(t, { engine });
  page.setDefaultTimeout(7000);
  const entered = Promise.withResolvers();
  const resume = Promise.withResolvers();
  t.after(() => resume.resolve());
  const stop = name => ({ day: 1, position: 1, name, mode: 'walking' });
  const replies = {
    itineraries: { versions: [{ revision: 1, id: 'old', at: Date.UTC(2035, 1, 12) }] },
    previewItinerary: { changes: [{ before: stop('Current stop'), after: stop('Earlier stop') }], review: 'review' },
    restoreItinerary: { revision: 2 },
  };
  const sent = [];
  await page.route('**/planner/api', async route => {
    const body = route.request().postDataJSON();
    if (!Object.hasOwn(replies, body.action)) return route.fallback();
    if (body.action === action) {
      sent.push(body);
      if (sent.length === 1) {
        entered.resolve();
        await resume.promise;
        if (status !== 200) return route.fulfill({ status, json: {} });
      }
    }
    await route.fulfill({ json: replies[body.action] });
  });
  await page.goto(url);
  await click('Itinerary versions');
  if (action !== 'itineraries') await click('Compare revision 1');
  if (action === 'restoreItinerary') await click('Restore as new revision');
  await entered.promise;
  const dialog = page.locator('dialog.itinerary-versions');
  const detach = () => page.locator('#workspace .history-control').filter({ hasText: 'Itinerary versions' })
    .evaluate(node => node.remove());
  const release = async () => {
    const response = page.waitForResponse(r => r.url().endsWith('/planner/api') && r.request().postDataJSON().action === action);
    resume.resolve();
    await (await response).finished();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  };
  return { dialog, detach, release, sent, errors, requests, button, click, page, url };
}

for (const [engine, status] of [[chromium, 200], [webkit, 503], [chromium, 403]]) {
  test('detached itinerary opener unlocks a completed restore on ' + engine.name() + ' with status ' + status, async t => {
    const { dialog, page, url, detach, release, sent, click, requests, errors } = await held(t, engine, { status });
    await page.evaluate(() => { location.hash = '#trip=other'; });
    await page.waitForURL(url);
    await detach();
    await page.keyboard.press('Escape');
    assert.ok(await dialog.isVisible());
    assert.ok(await dialog.locator('button').isDisabled());
    await release();
    assert.equal(await dialog.getAttribute('closedby'), null);
    assert.equal(await dialog.locator('button:disabled').count(), 0);
    if (status === 503) {
      await dialog.getByText(/restore is unconfirmed/).waitFor();
      await click('Retry same restore');
      await dialog.getByText(success).waitFor();
      assert.deepEqual(sent, [sent[0], sent[0]]);
    } else assert.equal(sent.length, 1);
    if (status === 403) {
      await dialog.getByText(/itinerary is unavailable/).waitFor();
      assert.equal(await dialog.getByRole('button', { name: /Retry|Reload/ }).count(), 0);
    } else {
      await dialog.getByText(success).waitFor();
      if (engine === webkit) {
        await page.locator('#language').selectOption('es', { force: true });
        await dialog.getByText(owner[success]).waitFor();
      }
    }
    assert.doesNotMatch(await dialog.innerText(), /Earlier stop|Current stop/);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    assert.equal(requests.filter(row => row.action === 'load').length, 1);
    assert.deepEqual(errors, []);
  });
}

for (const action of ['itineraries', 'previewItinerary', 'restoreItinerary']) {
  test('leaving the active trip closes restricted itinerary details during ' + action, async t => {
    const { dialog, page, detach, release, sent, requests, errors } = await held(t, chromium, { action });
    await detach();
    const old = await dialog.elementHandle();
    await page.locator('#workspace').evaluate((node, step) => {
      if (step === 'itineraries') node.hidden = true;
      else if (step === 'previewItinerary') node.remove();
      else node.dataset.active = 'other';
    }, action);
    assert.equal(await dialog.count(), 0);
    assert.equal(await old.evaluate(node => node.textContent), '');
    await release();
    assert.equal(await dialog.count(), 0);
    assert.equal(await old.evaluate(node => node.textContent), '');
    assert.equal(sent.length, 1);
    assert.equal(requests.filter(row => row.action === 'load').length, 1);
    assert.deepEqual(errors, []);
  });
}

test('cancelled itinerary comparison ignores a late preview and keeps focus on the opener', async t => {
  const { dialog, click, release, button, errors, sent } = await held(t, chromium, { action: 'previewItinerary' });
  await click('Cancel');
  await dialog.waitFor({ state: 'detached' });
  await release();
  assert.equal(await dialog.count(), 0);
  assert.ok(await button('Itinerary versions').evaluate(node => node === document.activeElement));
  assert.equal(sent.length, 1);
  assert.deepEqual(errors, []);
});

for (const action of ['previewItinerary', 'restoreItinerary']) {
  for (const status of [413, 422]) {
    test('a rejected itinerary version returns to the list after ' + action + ' status ' + status, async t => {
      const { dialog, release, click, sent, page, errors } = await held(t, chromium, { action, status });
      await release();
      const message = status === 413 ? 'This version is too large to restore. Choose another version.'
        : 'This version cannot be restored. Choose another version.';
      assert.equal(await dialog.getByRole('alert').innerText(), message);
      assert.doesNotMatch(await dialog.innerText(), /Earlier stop|Current stop|Reload trip|Retry same restore/);
      await page.locator('#language').selectOption('es', { force: true });
      await dialog.getByText(owner[message], { exact: true }).waitFor();
      await click(owner['Back to versions']);
      await dialog.getByRole('button', { name: owner['Compare revision {0}'].replace('{0}', '1') }).waitFor();
      assert.equal(sent.length, 1);
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'detached' });
      assert.deepEqual(errors, []);
    });
  }
}
