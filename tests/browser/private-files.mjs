import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { workspace } from '../client-fixture.mjs';

test('an opt-in file controller checks downloads, never sends filenames and discards private state on exit', async t => {
  const { root } = workspace(t);
  await build({
    absWorkingDir: root, entryPoints: ['src/integrations/private-files.mjs'], bundle: true, format: 'iife',
    globalName: 'privateClient', outfile: join(root, 'test.js'),
  });
  const entry = join(root, 'test.html');
  writeFileSync(entry, '<main></main><script src="test.js"></script>');
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ offline: true, viewport: { width: 375, height: 812 } });
  page.setDefaultTimeout(3500);
  const requests = [];
  const downloads = [];
  const input = Buffer.from('Fictional document');
  let current;
  let corrupt = false;
  await page.exposeFunction('fileRequest', async (key, request) => {
    requests.push({ key, request });
    assert.equal(key, 'privateFiles');
    if (request.op === 'upload') {
      const { mediaType, sha256 } = request.file;
      current = { fileId: 'sample', mediaType, sha256, size: input.length,
        createdAt: Date.now(), expiresAt: Date.now() + 86400000 };
      return current;
    }
    if (request.op === 'list') return current ? [current] : [];
    if (request.op === 'download') {
      return { ...current, base64: (corrupt ? Buffer.alloc(input.length) : input).toString('base64') };
    }
    if (request.op === 'remove') {
      current = null;
      return { removed: true };
    }
    throw new Error('Private identity detail');
  });
  page.on('download', event => downloads.push(event));
  await page.goto(pathToFileURL(entry).href);
  await page.evaluate(() => {
    const client = { extension: window.fileRequest };
    const main = document.querySelector('main');
    window.dispose = privateClient.mountPrivateFiles(main, { enabled: true, client, role: 'owner' });
  });
  const click = name => page.getByRole('button', { name, exact: true }).click();
  assert.deepEqual(requests, []);
  await page.getByLabel('Private attachment').setInputFiles({
    name: 'never-send-this-name.txt', mimeType: 'text/plain', buffer: input,
  });
  await click('Save private file');
  await page.getByRole('button', { name: 'Download file' }).waitFor();
  assert.equal(requests[0].request.file.sha256, createHash('sha256').update(input).digest('hex'));
  assert.doesNotMatch(JSON.stringify(requests), /never-send-this-name/);
  const download = page.waitForEvent('download');
  await click('Download file');
  assert.deepEqual(readFileSync(await (await download).path()), input);
  corrupt = true;
  await click('Download file');
  await page.getByRole('alert').waitFor();
  assert.equal(downloads.length, 1);
  await click('List my files');
  page.once('dialog', prompt => prompt.accept());
  await click('Delete file');
  await page.getByText('No active files.').waitFor();
  await click('Save recovery copy');
  await page.getByRole('alert').waitFor();
  assert.doesNotMatch(await page.locator('body').innerText(), /Private identity detail|Fictional document/);
  await page.evaluate(() => window.dispose());
  assert.equal(await page.locator('main').innerText(), '');
});
