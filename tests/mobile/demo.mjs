import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium, webkit } from 'playwright-core';
import { button, demoFile, fits, money, tap } from '../demo-fixture.mjs';

for (const engine of [chromium, webkit]) {
  test('demo walkthrough, bilingual balances and repeated offline resets with blocked storage · ' + engine.name(), async t => {
    const { open, failures } = await demoFile(t, engine, 320);
    const page = await open(true);
    const day = number => page.locator('[data-day="' + number + '"]');
    const start = await page.locator('main').innerText();
    assert.equal(await page.locator('input, form, textarea, a, iframe, [contenteditable]').count(), 0);
    assert.match(start, /Briar Quay/);
    assert.equal(await money(page.locator('#spent')), '€18.00');
    await fits(page);
    await tap(page, 'Move to day 2');
    assert.doesNotMatch(await day(1).innerText(), /Lantern lookout/);
    assert.match(await day(2).innerText(), /Lantern lookout/);
    await tap(page, 'Mark as visited');
    assert.match(await day(1).innerText(), /Visited/);
    await page.getByRole('combobox', { name: 'Paid by', exact: true }).selectOption('2');
    assert.deepEqual(await page.locator('#shares [data-money]').allTextContents(), ['€10.01', '€10.00', '€10.00']);
    await page.locator('#language').selectOption('es');
    const { demo } = await import('../../src/i18n/demo.mjs');
    assert.equal(await page.locator('html').getAttribute('lang'), 'es');
    assert.equal(await page.locator('#payer').inputValue(), '2');
    assert.match(await money(page.locator('#shares')), /10,01€/);
    await fits(page);
    await tap(page, demo['Save lunch split']);
    assert.equal(await money(page.locator('#spent')), '48,01€');
    await page.getByRole('heading', { name: demo['Walkthrough complete'] }).waitFor();
    const balances = await money(page.locator('#balances'));
    for (const amount of ['1,99€', '16,00€', '14,01€']) assert.ok(balances.includes(amount));
    assert.equal(await page.locator('#expenses li').count(), 2);
    await fits(page);
    await tap(page, demo['Try the other trip']);
    assert.equal(await page.locator('#trip').inputValue(), '1');
    assert.equal(await money(page.locator('#spent')), '18,00€');
    await tap(page, demo['Move to day 2']);
    for (let i = 0; i < 3; i++) {
      await tap(page, demo['Reset demo']);
      assert.equal(await page.locator('#trip').inputValue(), '0');
      assert.equal(await page.locator('#expenses li').count(), 1);
      await button(page, demo['Move to day 2']).waitFor();
    }
    await page.locator('#language').selectOption('en');
    assert.equal(await page.locator('main').innerText(), start);
    await page.locator('#trip').selectOption('1');
    await button(page, 'Move to day 2').waitFor();
    await tap(page, 'Move to day 2');
    await tap(page, 'Mark as visited');
    await page.locator('#amount').selectOption('4200');
    await tap(page, 'Save lunch split');
    assert.equal(await money(page.locator('#spent')), '€60.00');
    assert.deepEqual(await page.evaluate(() => window.demoProbes), []);
    await page.reload();
    await button(page, 'Move to day 2').waitFor();
    assert.equal(await page.locator('main').innerText(), start);
    assert.deepEqual(failures, []);
  });
}
