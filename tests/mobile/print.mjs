import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { webkit } from 'playwright-core';
import { buildClient } from '../../scripts/build.mjs';
import { workspace } from '../client-fixture.mjs';
import { planner } from '../../src/i18n/planner.mjs';

test('WebKit print cancellation keeps the chosen day and returns focus at 320 px', async t => {
  const { root, dist } = workspace(t);
  await buildClient(root);
  const browser = await webkit.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ hasTouch: true, viewport: { width: 320, height: 680 } });
  await page.route('**/*', route => route.request().url().startsWith('file:') ? route.continue() : route.abort());
  page.setDefaultTimeout(5000);
  await page.goto(pathToFileURL(join(dist, 'index.html')).href);
  const tap = name => page.getByRole('button', { name, exact: true }).tap();
  await tap('Create my trip');
  await page.getByLabel('Trip name').fill('Omitted title');
  await page.getByLabel('Start date').fill('2034-01-08');
  await page.getByLabel('End date').fill('2034-01-10');
  await tap('Create trip');
  await page.getByLabel('Trip day').selectOption('1');
  await page.locator('#language').selectOption('es');
  await page.evaluate(() => {
    const open = window.open;
    window.open = (...args) => {
      const child = open(...args);
      child.print = () => {};
      return child;
    };
  });
  const opener = page.getByRole('button', { name: planner['Print itinerary'] });
  await opener.tap();
  const dialog = page.getByRole('dialog', { name: planner['Print preview'] });
  assert.deepEqual(await dialog.locator('.print-days input').evaluateAll(items => items.map(item => item.checked)),
    [false, true, false]);
  assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth));
  const submit = dialog.getByRole('button', { name: planner['Print or save PDF'] });
  assert.ok(await submit.evaluate(node => node.getBoundingClientRect().height >= 44));
  const [output] = await Promise.all([page.waitForEvent('popup'), submit.tap()]);
  assert.equal(output.url(), 'about:blank');
  assert.equal(await output.title(), planner.Itinerary);
  assert.match(await output.locator('body').innerText(), /09|9/);
  assert.ok((await output.locator('body').innerText()).includes(planner['No planned activities']));
  assert.doesNotMatch(await output.content(), /Omitted title/);
  const closed = output.waitForEvent('close');
  await output.evaluate(() => { setTimeout(() => dispatchEvent(new Event('afterprint'))); });
  await closed;
  assert.ok(await submit.evaluate(node => document.activeElement === node));
  assert.equal(await dialog.locator('.print-days input:checked').count(), 1);
  await tap(planner['Close preview']);
  await dialog.waitFor({ state: 'detached' });
  assert.ok(await opener.evaluate(node => document.activeElement === node));
  assert.equal(await page.locator('select[name=day]').inputValue(), '1');
});
