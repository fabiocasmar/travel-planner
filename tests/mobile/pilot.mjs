import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, webkit } from 'playwright-core';
import { buildClient } from '../../scripts/build.mjs';
import { toBackup } from '../../src/domain/trips.mjs';
import { sample, workspace } from '../client-fixture.mjs';
import { now as delayTime } from '../delay-fixture.mjs';
import { pilotCases } from '../../scripts/pilot-fixtures.mjs';
import { now as recoveryTime } from '../recovery-fixture.mjs';

// No device or human performance claims. These are deterministic checks of
// two browser engines in small touch viewports with all remote loads blocked.
async function session(t, browser, width, { clock, withExample = false } = {}) {
  const { root, dist, putExample } = workspace(t);
  if (withExample) putExample(sample);
  await buildClient(root, { withExample });
  assert.equal(existsSync(join(dist, 'example.js')), withExample);
  const context = await browser.newContext({
    viewport: { width, height: 740 }, isMobile: true, hasTouch: true, locale: 'en-US', timezoneId: 'UTC',
  });
  const errors = [];
  // WebKit also blocks local files in browser-wide offline mode.
  await context.route('**/*', route => {
    if (route.request().url().startsWith('file:')) return route.continue();
    errors.push('Unexpected external request');
    return route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(4500);
  page.on('pageerror', error => errors.push(error.name));
  t.after(async () => {
    await context.close();
    assert.deepEqual(errors, []);
  });
  if (clock) await page.clock.setFixedTime(clock);
  await page.goto(pathToFileURL(join(dist, 'index.html')).href);
  await page.locator('#library').waitFor();
  const button = name => page.getByRole('button', { name, exact: true });
  const tap = name => button(name).tap();
  const field = name => page.getByLabel(name, { exact: true });
  const fill = (name, value) => field(name).fill(value);
  const select = (name, value) => page.getByRole('combobox', { name, exact: true }).selectOption(value);
  const heading = name => page.getByRole('heading', { name, exact: true, level: 1 }).waitFor();
  const dialog = name => page.getByRole('dialog', { name, exact: true });
  const fits = async () => {
    const overflow = await page.evaluate(() =>
      [document.documentElement, ...document.querySelectorAll('dialog[open]')]
        .filter(node => node.scrollWidth > node.clientWidth + 1)
        .map(node => [node.tagName, node.clientWidth, node.scrollWidth]));
    assert.deepEqual(overflow, []);
  };
  const restore = async trip => {
    await page.locator('#restore-file').setInputFiles({
      name: 'synthetic.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(toBackup(trip))),
    });
    await heading(trip.title);
    assert.equal(await button('Chat access').count(), 0);
  };
  const reopen = async title => {
    await page.reload();
    await tap(title);
    await heading(title);
  };
  return { page, tap, button, field, fill, select, heading, dialog, fits, restore, reopen };
}

async function abortNextWrite(page) {
  await page.evaluate(() => {
    const storage = document.getElementById('storage-status');
    window.commitLog = [];
    const observer = new MutationObserver(() => {
      if (storage.textContent === 'Saved locally') window.commitLog.push('saved');
    });
    observer.observe(storage, { childList: true });
    const begin = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (...args) {
      const tx = begin.apply(this, args);
      if (tx.mode === 'readwrite' && tx.objectStoreNames.contains('trips')) {
        tx.addEventListener('complete', () => window.commitLog.push('commit'));
        tx.addEventListener('abort', () => window.commitLog.push('abort'));
      }
      return tx;
    };
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      const request = put.apply(this, args);
      if (this.name === 'trips') {
        IDBObjectStore.prototype.put = put;
        request.addEventListener('success', () => {
          window.statusDuringWrite = document.getElementById('storage-status')?.textContent;
          this.transaction.abort();
        }, { once: true });
      }
      return request;
    };
  });
}

const parties = [
  { type: 'solo', width: 320, names: ['Ari'] },
  { type: 'couple', width: 375, names: ['Ari', 'Lee'] },
  { type: 'group', width: 360, names: ['Ari', 'Lee', 'Jo', 'Kim'] },
];

for (const engine of [chromium, webkit]) describe(engine.name(), () => {
  let browser;
  before(async () => { browser = await engine.launch(); });
  after(async () => browser?.close());

  test('language control fits a 320px phone and reopening the same amount keeps its precision', async t => {
    const { page, tap, fill, fits } = await session(t, browser, 320);
    const menu = page.locator('#language');
    assert.ok((await menu.boundingBox()).height >= 44);
    await tap('Create my trip');
    await fill('Trip name', 'Small trip');
    await fill('Currency', 'KWD');
    await fill('Start date', '2030-01-30');
    await fill('End date', '2030-01-31');
    await tap('Create trip');
    await page.locator('[name=day]').waitFor();
    await menu.selectOption('es');
    await fits();
    await page.locator('#section-costs button').first().tap();
    await page.locator('[name=description]').fill('Trip fee');
    await page.locator('[name=amount]').fill('1,002');
    await fits();
    await page.locator('dialog [type=submit]').tap();
    await page.getByText('Trip fee', { exact: true }).waitFor();
    await menu.selectOption('en');
    await tap('Edit expense');
    assert.equal(await page.locator('[name=amount]').inputValue(), '1.002');
    assert.equal(await page.locator('[name=date]').inputValue(), '2030-01-30');
    await fits();
  });

  test('find and reopen a dated trip and an idea by touch at 320px', async t => {
    const { page, tap, fill, select, heading, fits, field } = await session(t, browser, 320, {
      clock: new Date('2031-04-01T08:00:00Z'),
    });
    await tap('Save an idea');
    await fill('Trip name', 'Village markets');
    await tap('Save idea');
    await tap('My trips');
    await tap('Create my trip');
    await fill('Trip name', 'Spring break');
    await fill('Destinations', 'Quiet cove');
    await fill('Start date', '2031-04-02');
    await fill('End date', '2031-04-03');
    await tap('Create trip');
    await tap('My trips');
    await page.locator('#library').waitFor();
    await fits();
    const controls = page.locator('#trip-controls select');
    const heights = await controls.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().height));
    assert.equal(heights.length, 2);
    assert.ok(heights.every(height => height >= 44), 'Filter and sort need full touch targets');
    await select('Sort trips', 'title');
    const titles = () => page.locator('#trips button').allInnerTexts();
    assert.deepEqual(await titles(), ['Spring break', 'Village markets']);
    await field('Search trips').tap();
    await fill('Search trips', 'cove');
    await select('Filter trips', 'upcoming');
    assert.deepEqual(await titles(), ['Spring break']);
    const footer = await page.locator('#trips .trip-next strong').boundingBox();
    await page.touchscreen.tap(footer.x + footer.width / 2, footer.y + footer.height / 2);
    await heading('Spring break');
    await tap('Archive');
    await page.getByRole('button', { name: 'Unarchive' }).waitFor();
    await tap('My trips');
    await page.getByRole('heading', { name: 'No matching trips' }).waitFor();
    await fits();
    await tap('Clear filters');
    await select('Filter trips', 'undated');
    await fill('Search trips', 'market');
    assert.deepEqual(await titles(), ['Village markets']);
    const stage = await page.locator('#trips .trip-stage').boundingBox();
    await page.touchscreen.tap(stage.x + stage.width / 2, stage.y + stage.height / 2);
    await heading('Village markets');
    await tap('My trips');
    await fill('Search trips', '');
    await select('Filter trips', 'archived');
    assert.deepEqual(await titles(), ['Spring break']);
    await fits();
  });

  for (const bundled of [false, true]) {
    const source = bundled ? 'a bundled example' : 'a file without bundled examples';
    test('deleting a trip copied from ' + source + ' preserves a saved idea', async t => {
      const { page, tap, fill, heading, fits, reopen } =
        await session(t, browser, 375, { withExample: bundled });
      const example = page.getByRole('button', { name: /example/i });
      assert.equal(await example.isVisible(), bundled);
      assert.equal(await page.locator('#trips > li').count(), 0);
      const snapshot = async () => {
        const [file] = await Promise.all([page.waitForEvent('download'), tap('Download backup')]);
        return JSON.parse(readFileSync(await file.path(), 'utf8'));
      };
      await tap('Save an idea');
      await fill('Trip name', 'Untouched idea');
      await fill('Approximate days', '2');
      await fill('Notes', 'Quiet mornings');
      await tap('Save idea');
      await heading('Untouched idea');
      const original = await snapshot();
      assert.equal(original.trip.planning.notes, 'Quiet mornings');
      assert.equal(original.trip.days.length, 2);
      await tap('My trips');
      if (bundled) {
        await example.tap();
      } else {
        const [chooser] = await Promise.all([page.waitForEvent('filechooser'), tap('Open template')]);
        await chooser.setFiles({
          name: 'sample.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(sample)),
        });
      }
      await page.getByRole('dialog', { name: 'One afternoon' }).waitFor();
      await fits();
      await tap('Use this template');
      await fill('Trip name', 'Afternoon copy');
      await fill('Start date', '2031-04-01');
      await fits();
      await tap('Create trip');
      await heading('Afternoon copy');
      await reopen('Afternoon copy');
      const { trip } = await snapshot();
      assert.notEqual(trip.tripId, original.trip.tripId);
      assert.equal(trip.startDate, '2031-04-01');
      assert.deepEqual(trip.days[0].visits.map(visit => visit.name), ['Harbor', 'Snack']);
      assert.deepEqual(trip.expenses, []);
      await tap('Delete trip');
      await tap('Confirm deletion');
      await page.locator('#library').waitFor();
      await page.reload();
      await page.locator('#library').waitFor();
      assert.equal(await page.locator('#trips > li').count(), 1);
      await tap('Untouched idea');
      assert.deepEqual(await snapshot(), original);
    });
  }

  for (const { type, width, names } of parties) test(type + ' · move, purchase, interrupted save and closure at ' + width, async t => {
    const { page, tap, button, field, fill, select, dialog, heading, fits, reopen } = await session(t, browser, width);
    await tap('Create my trip');
    await fill('Trip name', 'Short break');
    await fill('Start date', '2032-02-28');
    await fill('End date', '2032-02-27');
    await fill('Currency', 'EUR');
    await fill('Travelers', names.join(', '));
    await fits();
    await tap('Create trip');
    const warning = page.getByRole('dialog').getByRole('alert');
    await warning.waitFor();
    assert.match(await warning.innerText(), /return date/);
    assert.equal(await field('Trip name').inputValue(), 'Short break');
    await fill('End date', '2032-02-29');
    await tap('Create trip');
    await heading('Short break');
    const summary = await page.locator('.summary').innerText();
    assert.ok(summary.includes(names.length === 1 ? '1 traveler' : names.length + ' travelers'));
    await fits();
    await tap('Add activity');
    await fill('Activity name', 'Pier');
    await tap('Save activity');
    await tap('Move');
    await select('Move to day', { index: 1 });
    await tap('Move activity');
    await page.locator('select[name=day] option:checked').filter({ hasText: '2032-02-29' }).waitFor({ state: 'attached' });
    await tap('Edit activity');
    await fill('Activity name', 'Pier walk');
    await tap('Save activity');
    await page.getByText('Pier walk', { exact: true }).first().waitFor();
    await tap('Costs');
    await tap('Add expense');
    await fill('Description', 'Lunch');
    await fill('Amount', '12.00');
    const split = page.getByRole('combobox', { name: 'Split', exact: true });
    assert.equal(await split.count(), names.length > 1 ? 1 : 0);
    if (names.length > 1) {
      await select('Split', 'equal');
      for (const name of names) assert.ok(await field('Share with ' + name).isChecked());
    }
    await fits();
    await abortNextWrite(page);
    await tap('Save expense');
    await warning.waitFor();
    assert.match(await warning.innerText(), /storage/i);
    assert.equal(await field('Amount').inputValue(), '12.00');
    assert.equal(await page.evaluate(() => window.statusDuringWrite), 'Saving…');
    assert.equal(await page.locator('#storage-status').textContent(), 'Save failed');
    assert.equal(await warning.evaluate(node => node === document.activeElement), true);
    await tap('Save expense');
    await dialog('Add expense · EUR').waitFor({ state: 'detached' });
    assert.equal(await page.locator('#storage-status').textContent(), 'Saved locally');
    assert.deepEqual(await page.evaluate(() => window.commitLog), ['abort', 'commit', 'saved']);
    const panel = page.getByRole('region', { name: 'Expenses', exact: true });
    await panel.getByText(/Spent.*12\.00/).waitFor();
    assert.equal(await panel.getByText('Lunch', { exact: true }).count(), 1);
    await tap('Forecast');
    await tap('Close day');
    await tap('Confirm closure');
    await button('Reopen day').waitFor();
    await reopen('Short break');
    await select('Trip day', '1');
    await button('Reopen day').waitFor();
    assert.equal(await panel.getByText('Lunch', { exact: true }).count(), 1);
    const description = action => action.evaluate(node =>
      document.getElementById(node.getAttribute('aria-describedby'))?.textContent);
    assert.equal(await description(button('Move')), 'Pier walk');
    assert.equal(await description(button('Edit expense')), 'Lunch');
    const shares = await panel.getByText(/^Budgets/).innerText();
    for (const name of names) assert.ok(shares.includes(name + ' EUR'));
    assert.ok(shares.includes((12 / names.length).toFixed(2)));
    await fits();
    const small = await page.locator('#workspace button:visible').evaluateAll(nodes => nodes
      .filter(node => node.offsetWidth < 44 || node.offsetHeight < 44).map(node => node.innerText));
    assert.deepEqual(small, []);
  });

  test('keyboard idea and independently chosen alternative keep relative days', async t => {
    const { page, tap, button, field, fill, heading, fits, reopen } = await session(t, browser, 360);
    const key = value => page.keyboard.press(value);
    const focused = locator => locator.evaluate(node => node === document.activeElement);
    await button('Save an idea').focus();
    await key('Enter');
    assert.ok(await focused(field('Trip name')));
    await page.keyboard.type('Unscheduled');
    await key('Tab');
    assert.ok(await focused(field('Destinations')));
    await key('Shift+Tab');
    assert.ok(await focused(field('Trip name')));
    await key('Escape');
    await page.locator('dialog[aria-label="Save an idea"]').waitFor({ state: 'detached' });
    assert.ok(await focused(button('Save an idea')));
    await key('Enter');
    await fill('Trip name', 'Flexible');
    await fill('Currency', 'EUR');
    await field('Approximate days').focus();
    await page.keyboard.type('2');
    await key('Enter');
    await heading('Flexible');
    assert.equal(await button('Add expense').count(), 0);
    assert.equal(await page.locator('select[name=day] option').count(), 2);
    await button('Plan').focus();
    await key('Enter');
    const itinerary = page.getByRole('region', { name: 'Itinerary' });
    assert.ok(await focused(itinerary.getByRole('heading', { name: 'Itinerary' })));
    // Mac WebKit uses Option-Tab for links and buttons with default keyboard settings.
    await key(engine === webkit && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab');
    assert.ok(await focused(button('Add activity')));
    await key('Enter');
    await page.keyboard.type('Garden');
    await key('Enter');
    await button('Move').waitFor();
    await page.waitForFunction(() => document.activeElement?.id === 'heading-plan');
    assert.match(await itinerary.ariaSnapshot(), /button "Move"/);
    await tap('Compare scenarios');
    await tap('New scenario');
    await fill('Scenario name', 'Greenway');
    await fill('Destination', 'Riverside');
    await fill('Package estimate', '100');
    await tap('Save scenario');
    await tap('Duplicate');
    const other = page.getByRole('article', { name: 'Greenway (copy)' });
    await other.getByRole('button', { name: 'Edit scenario' }).tap();
    await fill('Scenario name', 'Three days');
    await fill('Days', '3');
    await fill('Start date', '2032-02-28');
    await tap('Save scenario');
    await fits();
    await page.getByRole('article', { name: 'Three days' }).getByRole('button', { name: 'Promote' }).tap();
    await tap('Create independent trip');
    await heading('Three days');
    assert.equal(await page.locator('select[name=day] option').count(), 3);
    await reopen('Flexible');
    assert.equal(await page.locator('select[name=day] option').count(), 2);
    await page.getByText('Garden', { exact: true }).first().waitFor();
  });

  test('disconnected delay preview protects dinner, preserves a pending bookshop and undoes approval', async t => {
    const { page, tap, button, fill, select, dialog, fits, restore, reopen } = await session(t, browser, 320, { clock: delayTime });
    const { dinner: trip } = pilotCases(delayTime);
    await restore(trip);
    await tap('Compare after a delay');
    const options = dialog('Compare after a delay');
    await fill('Delay (min)', '50');
    await select('Goal', 'walk');
    assert.match(await options.innerText(), /18:10.*70 min available/);
    assert.match(await options.innerText(), /Dinner starts at 19:30.*Arrive by 19:20/);
    assert.match(await options.innerText(), /85 min.*15 min late/);
    assert.match(await options.innerText(), /10 min left/);
    assert.match(await options.innerText(), /60 min left/);
    assert.doesNotMatch(await options.innerText(), /Private table|Family mode|kid-friendly/);
    assert.equal(await options.getByRole('alert').count(), 0);
    await fits();
    await select('Goal', 'keep');
    await tap('Review Keep one more stop');
    await tap('Decline');
    await tap('Close');
    assert.equal(await button('Undo approved change').count(), 0);
    await tap('Compare after a delay');
    await tap('Review Keep one more stop');
    const review = dialog('Review changes');
    assert.match(await review.innerText(), /Pending.*Bookshop/);
    await fits();
    await tap('Approve changes');
    await options.waitFor({ state: 'detached' });
    await reopen(trip.title);
    await page.getByRole('group', { name: 'Bookshop' }).getByRole('button', { name: 'Where else does it fit?' }).tap();
    const search = dialog('Where else does it fit?');
    assert.match(await search.innerText(), /5 min left/);
    await search.getByLabel('Protect a 10-minute break').check();
    assert.match(await search.innerText(), /No verified slot/);
    await tap('Close');
    await tap('Undo approved change');
    await tap('Undo approval');
    await button('Where else does it fit?').waitFor({ state: 'detached' });
    assert.equal(await button('Move').count(), 3);
    await reopen(trip.title);
    assert.equal(await button('Move').count(), 3);
    assert.match(await page.locator('#workspace').innerText(), /Dinner/);
    await tap('Trip preferences');
    await page.getByRole('checkbox', { name: 'Enable family suggestions' }).check();
    await tap('Save preferences');
    await tap('Compare after a delay');
    await select('Family mode · kid-friendly stop', { label: 'Lookout' });
    await tap('Close');
    await tap('Trip preferences');
    await page.getByRole('checkbox', { name: 'Enable family suggestions' }).uncheck();
    await tap('Save preferences');
    await tap('Compare after a delay');
    assert.doesNotMatch(await options.innerText(), /Family mode|kid-friendly/);
  });

  test('a second local tab changes the delayed day and invalidates a pending approval', async t => {
    const { page, tap, fill, dialog, restore, reopen } = await session(t, browser, 360, { clock: delayTime });
    const { dinner: trip } = pilotCases(delayTime);
    await restore(trip);
    await tap('Compare after a delay');
    await fill('Delay (min)', '50');
    await tap('Review Keep one more stop');
    const review = dialog('Review changes');
    await review.waitFor();
    const other = await page.context().newPage();
    other.setDefaultTimeout(5000);
    await other.goto(page.url());
    const act = name => other.getByRole('button', { name, exact: true }).tap();
    await act(trip.title);
    await act('Compare after a delay');
    await other.getByLabel('Delay (min)').fill('50');
    await act('Review Walk less');
    await act('Approve changes');
    await other.getByRole('button', { name: 'Undo approved change' }).waitFor();
    await other.close();
    await tap('Approve changes');
    await review.getByRole('alert').waitFor();
    await tap('Decline');
    await tap('Close');
    await reopen(trip.title);
    assert.equal(await page.getByRole('button', { name: 'Move', exact: true }).count(), 1);
    await page.getByRole('group', { name: 'Lookout' }).waitFor();
    await page.getByRole('group', { name: 'Bookshop' }).waitFor();
  });

  test('protected rest survives a shorter visit only after both consents, with reload and undo', async t => {
    const { page, tap, button, dialog, fits, restore, reopen } = await session(t, browser, 360, { clock: recoveryTime });
    const { rest: trip } = pilotCases(recoveryTime);
    await restore(trip);
    await tap('Where else does it fit?');
    const search = dialog('Where else does it fit?');
    await search.getByLabel('Protect a 10-minute break').check();
    assert.match(await search.innerText(), /09:40/);
    assert.match(await search.innerText(), /Tight fit/);
    assert.ok(await button('Review this option').isDisabled());
    await search.getByLabel('I agree to shorten this visit').check();
    await tap('Review this option');
    const review = dialog('Review changes');
    assert.ok(await button('Approve changes').isDisabled());
    assert.match(await review.innerText(), /10 min rest/);
    await review.getByRole('checkbox', { name: /Shorten Café/ }).check();
    await fits();
    await tap('Approve changes');
    await button('Undo approved change').waitFor();
    await reopen(trip.title);
    assert.equal(await button('Where else does it fit?').count(), 0);
    await tap('Undo approved change');
    await tap('Undo approval');
    await button('Where else does it fit?').waitFor();
    await fits();
  });
});
