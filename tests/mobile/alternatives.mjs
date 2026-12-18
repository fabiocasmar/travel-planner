import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { webkit } from 'playwright-core';
import { buildClient } from '../../scripts/build.mjs';
import { planner } from '../../src/i18n/planner.mjs';
import { workspace } from '../client-fixture.mjs';

test('compare saved plans offline in Spanish on a 320 px WebKit screen', async t => {
  const { root, dist } = workspace(t);
  await buildClient(root);
  const browser = await webkit.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 680 }, hasTouch: true });
  page.setDefaultTimeout(5000);
  await page.route('**/*', route => route.request().url().startsWith('file:') ? route.continue() : route.abort());
  await page.goto(pathToFileURL(join(dist, 'index.html')).href);
  const tap = name => page.getByRole('button', { name, exact: true }).tap();
  const fill = (name, text) => page.getByLabel(name, { exact: true }).fill(text);
  for (const title of ['Café', 'Cliff']) {
    await tap('Create my trip');
    await fill('Trip name', title);
    await fill('Start date', '2035-08-01');
    await fill('End date', '2035-08-02');
    await fill('Currency', 'EUR');
    await tap('Create trip');
    await tap('Add activity');
    await fill('Activity name', 'Coast');
    await fill('Estimate · EUR', '12.50');
    await tap('Save activity');
    if (title === 'Café') await tap('My trips');
    else {
      await tap('Add activity');
      await fill('Activity name', 'Itinerary');
      await tap('Save activity');
    }
  }
  await page.locator('#language').selectOption('es');
  await tap(planner['Compare trips']);
  const dialog = page.getByRole('dialog', { name: planner['Compare trips'] });
  const source = dialog.locator('select[name=saved-trip]');
  const item = source.locator('option').filter({ hasText: 'Café' });
  await source.selectOption(await item.getAttribute('value'));
  await dialog.getByLabel(planner['Add a saved plan']).selectOption({ label: planner['Trip · '] + 'Café' });
  await tap(planner['Add plan']);
  assert.match(await dialog.getByRole('table').innerText(), /12,50/);
  const prices = dialog.getByRole('row').filter({ hasText: planner['Total with buffer'] });
  assert.match(await prices.innerText(), /Itinerary/);
  assert.match(await prices.innerText(), /Tarifa de transporte/);
  assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth));
  const scroll = dialog.getByRole('region', { name: planner['Plan details'] });
  assert.ok(await scroll.evaluate(node => node === document.activeElement));
  assert.ok(await scroll.evaluate(node => node.scrollWidth > node.clientWidth));
  await scroll.evaluate(node => { node.scrollLeft = node.scrollWidth; });
  await tap(planner['Start from {0}'].replace('{0}', 'Café'));
  await fill(planner['New trip name'], 'Árbol');
  await tap(planner['Create private trip']);
  await dialog.waitFor({ state: 'detached' });
  await page.getByText('Árbol', { exact: true }).first().waitFor();
  await page.reload();
  await page.getByRole('button', { name: 'Árbol', exact: true }).waitFor();
});
