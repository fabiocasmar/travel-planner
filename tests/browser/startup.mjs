import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { buildClient } from '../../scripts/build.mjs';
import { sample, workspace } from '../client-fixture.mjs';

let browser;
before(async () => { browser = await chromium.launch(); });
after(async () => { await browser?.close(); });

async function open(t, dist, width = 1280) {
  const page = await browser.newPage({ offline: true, viewport: { width, height: 820 } });
  t.after(() => page.close());
  page.setDefaultTimeout(3000);
  const requests = [];
  const errors = [];
  page.on('request', request => requests.push(request.url()));
  page.on('pageerror', error => errors.push(error.name));
  await page.goto(pathToFileURL(join(dist, 'index.html')).href);
  await page.locator('#library:visible, #error:visible').first().waitFor();
  t.after(() => {
    assert.deepEqual(errors, []);
    assert.ok(requests.every(url => url.startsWith('file:')));
  });
  return { page, requests };
}

for (const width of [360, 1280]) {
  test(`empty My trips at ${width}px from disk, without templates or network`, async t => {
    const { root, dist } = workspace(t);
    await buildClient(root);
    const { page } = await open(t, dist, width);
    assert.equal(await page.locator('h1').innerText(), 'My trips');
    assert.ok(await page.getByText('No trips yet', { exact: true }).isVisible());
    assert.equal(await page.getByRole('button', { name: /example/i }).count(), 0);
    assert.equal(await page.getByRole('button', { name: /cloud usage/i }).count(), 0);
    assert.equal(await page.locator('#trips > *').count(), 0);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.ok(await page.evaluate(() => [...document.images].every(img => img.naturalWidth)));
    const input = page.locator('#template');
    await input.setInputFiles({ name: 'invalid.json', mimeType: 'application/json', buffer: Buffer.from('{}') });
    await page.getByRole('alert').waitFor();
    const template = structuredClone(sample);
    template.title = '<i>Local preview</i>';
    template.currency = 'USD';
    template.days[0].stops[0].estimateMinor = 9007199254740991;
    await input.setInputFiles({ name: 'valid.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(template)) });
    const preview = page.getByRole('dialog');
    await preview.waitFor();
    assert.ok(await preview.getByText(template.title, { exact: true }).isVisible());
    assert.match(await preview.innerText(), /USD\s*90,071,992,547,409\.91/);
    assert.ok(await page.evaluate(() => document.querySelector('dialog').scrollWidth <= innerWidth));
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#trips > *').count(), 0);
  });
}

test('only a request loads the optional preview and returning creates no trip', async t => {
  const { root, dist, putExample } = workspace(t);
  putExample(sample);
  await buildClient(root, { withExample: true });
  const { page, requests } = await open(t, dist);
  const exampleRequests = () => requests.filter(url => url.endsWith('/example.js')).length;
  assert.equal(exampleRequests(), 0);
  await page.getByRole('button', { name: /example/i }).click();
  await page.getByRole('dialog').waitFor();
  assert.equal(exampleRequests(), 1);
  assert.match(await page.getByRole('dialog').innerText(), /Waterfront/);
  assert.match(await page.getByRole('dialog').innerText(), /JPY\s*50/);
  await page.getByRole('button', { name: /close/i }).click();
  assert.ok(await page.getByText('No trips yet', { exact: true }).isVisible());
  assert.equal(await page.locator('#trips > *').count(), 0);
});

test('removing the optional resource leaves the empty screen usable and reports a failed request', async t => {
  const { root, dist, putExample } = workspace(t);
  putExample(sample);
  await buildClient(root, { withExample: true });
  rmSync(join(dist, 'example.js'));
  const { page } = await open(t, dist);
  assert.equal(await page.getByRole('alert').count(), 0);
  await page.getByRole('button', { name: /example/i }).click();
  await page.getByRole('alert').waitFor();
  assert.ok(await page.getByText('No trips yet', { exact: true }).isVisible());
  assert.ok(await page.getByRole('button', { name: /example/i }).isEnabled());
});

for (const attribute of ['data-storage="remote"', 'data-unexpected="hidden"']) {
  test(`unsupported configuration is visible and blocks startup (${attribute})`, async t => {
    const { root, dist } = workspace(t);
    await buildClient(root);
    const file = join(dist, 'index.html');
    writeFileSync(file, readFileSync(file, 'utf8').replace('data-storage="local"', attribute));
    const { page } = await open(t, dist);
    assert.match(await page.getByRole('alert').innerText(), /unsupported configuration/i);
    assert.equal(await page.getByRole('button').count(), 0);
    assert.doesNotMatch(await page.locator('body').innerText(), /remote|hidden/);
  });
}
