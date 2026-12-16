import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { buildClient } from './build.mjs';

// Generate candidates separately. Updating a reviewed file or fingerprint
// always requires a person to inspect the new image first.
const root = fileURLToPath(new URL('../', import.meta.url));
const scratch = join(root, '.private');
mkdirSync(scratch, { recursive: true });
const output = mkdtempSync(join(scratch, 'screenshots-'));
const client = join(output, 'client');
const browser = await chromium.launch();
try {
  cpSync(join(root, 'src'), join(client, 'src'), { recursive: true });
  cpSync(join(root, 'LICENSE'), join(client, 'LICENSE'));
  await buildClient(client);
  const url = pathToFileURL(join(client, 'dist') + '/').href;
  const page = await browser.newPage({
    offline: true, locale: 'en-US', timezoneId: 'UTC', viewport: { width: 1152, height: 760 }, deviceScaleFactor: 1,
  });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.name));
  page.on('request', request => {
    if (!request.url().startsWith(url)) errors.push('Unexpected resource');
  });
  await page.goto(url + 'index.html');
  const click = name => page.getByRole('button', { name, exact: true }).click();
  const fill = (name, value) => page.getByLabel(name, { exact: true }).fill(value);

  async function capture(name) {
    await page.mouse.move(0, 0);
    await page.evaluate(() => document.fonts.ready);
    const image = await page.screenshot({ type: 'png', animations: 'disabled' });
    assert.deepEqual(errors, []);
    // Allow image data and color information only. No text, EXIF or other metadata.
    for (let i = 8; i < image.length; i += 12 + image.readUInt32BE(i)) {
      assert.ok(['IHDR', 'IDAT', 'IEND', 'sRGB', 'gAMA', 'cHRM'].includes(image.toString('ascii', i + 4, i + 8)));
    }
    const path = join(output, name);
    writeFileSync(path, image, { flag: 'wx' });
    console.log(relative(root, path), createHash('sha256').update(image).digest('hex'));
  }

  console.log('Chromium', browser.version());
  await page.getByRole('heading', { name: 'No trips yet' }).waitFor();
  await capture('start.png');
  await click('Create my trip');
  await fill('Trip name', 'A weekend by the sea');
  await fill('Destinations', 'Willow Bay');
  await fill('Start date', '2031-05-17');
  await fill('End date', '2031-05-18');
  await fill('Currency', 'EUR');
  await fill('Budget', '240');
  await click('Create trip');
  await click('Add activity');
  await fill('Activity name', 'Harbor market');
  await fill('Location', 'East pier');
  await fill('City', 'Willow Bay');
  await fill('Local time', '10:00');
  await fill('Duration in minutes', '60');
  await click('Save activity');
  await click('Add expense');
  await fill('Description', 'Breakfast');
  await fill('Amount', '12.50');
  await click('Save expense');
  await page.getByText('Breakfast', { exact: true }).first().waitFor();
  await page.setViewportSize({ width: 1152, height: 949 });
  await page.reload();
  await click('A weekend by the sea');
  await page.getByText('Harbor market', { exact: true }).first().waitFor();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await capture('day-plan.png');
} finally {
  await browser.close();
  rmSync(client, { recursive: true, force: true });
}
