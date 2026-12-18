import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { webkit } from 'playwright-core';
import { buildClient } from '../../scripts/build.mjs';
import { workspace } from '../client-fixture.mjs';

test('WebKit can read an exported file after the user spends time on the download prompt', async t => {
  const { root, dist } = workspace(t);
  await buildClient(root);
  const browser = await webkit.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 740 }, hasTouch: true });
  await page.route('**/*', route => route.request().url().startsWith('file:') ? route.continue() : route.abort());
  page.setDefaultTimeout(6000);
  await page.clock.install();
  await page.goto(pathToFileURL(join(dist, 'index.html')).href);
  const click = name => page.getByRole('button', { name, exact: true }).click();
  const fill = (name, value) => page.getByLabel(name, { exact: true }).fill(value);
  await click('Create my trip');
  await fill('Trip name', 'Hilltop');
  await fill('Start date', '2030-03-10');
  await fill('End date', '2030-03-10');
  await click('Create trip');
  await click('Add activity');
  await fill('Activity name', 'Lookout');
  await click('Save activity');
  await click('Export calendar');
  await page.getByRole('checkbox', { name: /Lookout/ }).check();
  await page.evaluate(() => {
    const create = URL.createObjectURL.bind(URL);
    const revoke = URL.revokeObjectURL.bind(URL);
    const files = new Map();
    URL.createObjectURL = blob => {
      const url = create(blob);
      files.set(url, blob);
      return url;
    };
    URL.revokeObjectURL = url => { files.delete(url); revoke(url); };
    window.readDownload = () => files.get(document.body.dataset.file)?.text() ?? 'expired';
    HTMLAnchorElement.prototype.click = function () {
      document.body.dataset.file = this.href;
      document.body.dataset.attached = String(this.isConnected);
    };
  });
  await click('Download .ics');
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await page.clock.fastForward(5000);
  const read = () => page.evaluate(() => window.readDownload());
  assert.match(await read(), /SUMMARY:Lookout/);
  assert.equal(await page.locator('body').getAttribute('data-attached'), 'true');
  await page.clock.fastForward(60000);
  assert.equal(await read(), 'expired');
});
