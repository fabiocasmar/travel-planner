import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { chromium, webkit } from 'playwright-core';
import { buildClient } from '../../scripts/build.mjs';
import { planner } from '../../src/i18n/planner.mjs';
import { fits, focused, keyboardTarget, scale, treeNode, visibleFocus } from '../accessibility.mjs';
import { workspace } from '../client-fixture.mjs';

async function session(t, engine, language) {
  const { root, dist } = workspace(t);
  await buildClient(root);
  const browser = await engine.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 600 }, hasTouch: true, reducedMotion: 'reduce' });
  page.setDefaultTimeout(6000);
  await page.route('**/*', route => route.request().url().startsWith('file:') ? route.continue() : route.abort());
  await page.goto(pathToFileURL(join(dist, 'index.html')).href);
  await page.locator('#language').selectOption(language);
  const text = key => language === 'es' ? planner[key] : key;
  const button = key => page.getByRole('button', { name: text(key), exact: true });
  const field = key => ['Move to day', 'Position', 'Split'].includes(key)
    ? page.getByRole('combobox', { name: text(key), exact: true }) : page.getByLabel(text(key), { exact: true });
  const enter = async key => {
    await keyboardTarget(page, button(key));
    await page.keyboard.press('Enter');
  };
  return { page, button, field, text, enter };
}

for (const language of ['en', 'es']) {
  test('keyboard creation and validation expose field errors to Chromium · ' + language, async t => {
    const { page, field, button, text, enter } = await session(t, chromium, language);
    await enter('Save an idea');
    const title = field('Trip name');
    const native = await title.evaluate(input => input.validationMessage);
    assert.ok(native);
    await page.keyboard.press('Enter');
    await focused(title);
    const node = await treeNode(page, 'textbox', text('Trip name'));
    assert.equal(node.properties.invalid, 'true');
    assert.equal(node.description, language === 'es' ? text('Please complete this field.') : native);
    await visibleFocus(title);
    await page.keyboard.type('River walk');
    assert.equal(await title.getAttribute('aria-invalid'), null);
    await page.keyboard.press('Escape');
    await focused(button('Save an idea'));
    await enter('Create my trip');
    await page.keyboard.type('Cove');
    await enter('Create trip');
    await page.getByRole('heading', { name: 'Cove' }).waitFor();
    await focused(page.locator('h1'));
    await enter('Edit trip');
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('Quiet cove');
    await enter('Save changes');
    await page.getByRole('heading', { name: 'Quiet cove' }).waitFor();
    await visibleFocus(button('Edit trip'));
  });

  test('keyboard reorders an activity, preserves focus and describes the confirmation · ' + language, async t => {
    const { page, button, field, text, enter } = await session(t, chromium, language);
    await enter('Save an idea');
    await page.keyboard.type('Waterfront');
    await keyboardTarget(page, field('Approximate days'));
    await page.keyboard.type('1');
    await enter('Save idea');
    for (const name of ['Pier', 'Ferry']) {
      await enter('Add activity');
      await page.keyboard.type(name);
      await page.keyboard.press('Enter');
      await page.getByRole('strong').filter({ hasText: name }).first().waitFor();
    }
    const stops = page.locator('#section-plan ol > li');
    const move = stops.nth(1).getByRole('button', { name: text('Move'), exact: true });
    await keyboardTarget(page, move);
    await visibleFocus(move);
    await page.keyboard.press('Enter');
    await focused(field('Move to day'));
    await page.keyboard.press('Tab');
    await focused(field('Position'));
    await page.keyboard.type(text('Before ').slice(0,3));
    assert.equal(await field('Position').inputValue(), '0');
    await enter('Move activity');
    const first = stops.first();
    await first.getByText('Ferry', { exact: true }).waitFor();
    await visibleFocus(first.getByRole('button', { name: text('Move'), exact: true }));
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    const dialog = await treeNode(page, 'dialog', text('Postpone activity?'));
    assert.match(dialog.description, /Ferry/);
    await focused(button('Cancel'));
    await page.keyboard.press('Escape');
    await focused(first.getByRole('button', { name: text('Postpone'), exact: true }));
  });

  for (const engine of [chromium, webkit]) {
    test(engine.name() + ' touch creation, expense, zoom and large text at 320 px · ' + language, async t => {
      const { page, field, button, text } = await session(t, engine, language);
      await scale(page);
      assert.ok(await button('Create my trip').evaluate(el => parseFloat(getComputedStyle(el).fontSize) >= 28));
      await button('Create my trip').tap();
      await field('Trip name').fill('Long coastal journey');
      await field('Start date').fill('2031-04-01');
      await field('End date').fill('2031-04-02');
      await field('Travelers').fill('Sky, Rain');
      await field('Currency').fill('EUR');
      await fits(page);
      await button('Create trip').tap();
      await button('Add expense').waitFor();
      await fits(page);
      await button('Add expense').tap();
      await field('Description').fill('Fare');
      await field('Amount').fill(language === 'es' ? '4,50' : '4.50');
      const date = field('Payment date');
      const selected = input => input.evaluate(node => {
        const note = node.closest('label').querySelector('.full-value');
        if (note?.getBoundingClientRect().height) return JSON.parse(getComputedStyle(note, '::after').content);
      });
      assert.equal(await selected(date), language === 'es' ? '01/04/2031' : '2031-04-01');
      const split = field('Split');
      assert.equal(await selected(split), text('One budget'));
      await split.selectOption('equal');
      assert.equal(await selected(split), text('Equal shares'));
      await fits(page);
      await button('Save expense').tap();
      await button('Edit expense').waitFor();
      await fits(page);
      await scale(page, 'zoom');
      await button('Edit expense').tap();
      await fits(page);
      assert.ok((await page.getByRole('dialog').ariaSnapshot()).includes(text('Amount')));
      await button('Cancel').tap();
      await focused(button('Edit expense'));
      await scale(page, 'normal');
      assert.ok(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches
        && !document.getAnimations().length && getComputedStyle(document.documentElement).scrollBehavior === 'auto'));
    });
  }
}
