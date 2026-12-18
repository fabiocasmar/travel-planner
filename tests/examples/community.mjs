import assert from 'node:assert/strict';
import { cpSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { buildClient } from '../../scripts/build.mjs';
import * as distribution from '../../scripts/distribution.mjs';
import { planner } from '../../src/i18n/planner.mjs';
import { parseTemplate } from '../../src/domain/template.mjs';
import { workspace } from '../client-fixture.mjs';

test('the optional catalog includes independently pinned fictional templates only in the example build', async t => {
  const { root, dist } = workspace(t);
  cpSync(new URL('../../examples', import.meta.url), join(root, 'examples'), { recursive: true });
  const choices = ['harbor', 'highlands'].map(name => parseTemplate(readFileSync(join(root, 'examples', name, 'template.json'), 'utf8')));
  for (const content of (await buildClient(root, { write: false })).values()) {
    for (const item of choices) assert.ok(!content.includes(item.title) && !content.includes(item.attribution));
  }
  await buildClient(root, { withExample: true });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ offline: true, viewport: { width: 320, height: 710 } });
  page.setDefaultTimeout(3500);
  await page.goto(pathToFileURL(join(dist, 'index.html')).href);
  const click = name => page.getByRole('button', { name, exact: true }).click();
  await click('View New York example');
  const preview = page.locator('#preview');
  const select = preview.getByRole('combobox', { name: 'Fictional templates', exact: true });
  await select.focus();
  for (const item of choices) {
    // Native macOS selects open a popup on ArrowDown. Type-ahead changes
    // the closed control immediately, as do the arrow keys on Linux.
    if (process.platform !== 'darwin') await page.keyboard.press('ArrowDown');
    else if (item === choices[0]) await page.keyboard.press('a');
    else await select.selectOption({ label: item.title });
    await preview.getByRole('heading', { name: item.title, exact: true }).waitFor();
    assert.ok(await select.evaluate(node => node === document.activeElement));
    assert.ok((await preview.innerText()).includes(item.attribution));
    assert.equal(await preview.locator('li').count(), item.days.flatMap(day => day.stops).length);
    assert.ok(await preview.evaluate(dialog => dialog.scrollWidth <= dialog.clientWidth));
  }
  await page.locator('#language').selectOption('es', { force: true });
  const translated = preview.getByRole('combobox', { name: planner['Fictional templates'], exact: true });
  assert.equal(await translated.count(), 1);
  assert.equal(await translated.inputValue(), '2');
  await translated.selectOption('1');
  await preview.getByRole('heading', { name: choices[0].title }).waitFor();
  await translated.selectOption('2');
  await page.locator('#language').selectOption('en', { force: true });
  await click('Use this template');
  await page.getByLabel('Start date').fill('2036-02-28');
  await click('Create trip');
  await page.getByRole('heading', { name: choices[1].title, level: 1 }).waitFor();
  assert.ok((await page.locator('.summary').innerText()).includes('2036-02-29'));
});

test('the optional inventory rejects changed companion bytes even when their public shape is valid', t => {
  const { root } = workspace(t);
  cpSync(new URL('../../examples', import.meta.url), join(root, 'examples'), { recursive: true });
  const entries = distribution.reviewedExamples(root);
  assert.equal(entries.length, 3);
  assert.equal(entries[0].sha256, 'fc342dd1c20244e00d968e72df3fd42f843aeaf338a6838d2dde2a5197073780');
  assert.equal(new Set(entries.map(row => row.sha256)).size, entries.length);
  const extra = join(root, entries[1].path);
  cpSync(join(root, entries[2].path), extra);
  assert.throws(() => distribution.reviewedExamples(root), /review/);
});
