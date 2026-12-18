import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { workspace } from '../client-fixture.mjs';
import { buildClient } from '../../scripts/build.mjs';

test('offline language switch keeps accented input, day, dates and exact minor units at 320px', async t => {
  const { root, dist } = workspace(t);
  await buildClient(root);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 650 }, hasTouch: true,
    timezoneId: 'America/Los_Angeles', locale: 'es-ES', offline: true });
  page.setDefaultTimeout(4000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => { if (!request.url().startsWith('file:')) errors.push('External request'); });
  await page.goto(pathToFileURL(join(dist, 'index.html')).href);
  const language = page.locator('#language');
  const fits = async () => assert.ok(await page.evaluate(() =>
    [document.documentElement, ...document.querySelectorAll('dialog[open]')].every(node => node.scrollWidth <= innerWidth)));
  const click = name => page.getByRole('button', { name, exact: true }).click();
  const download = async () => {
    const file = page.waitForEvent('download');
    await click('Download backup');
    return JSON.parse(readFileSync(await (await file).path(), 'utf8')).trip;
  };
  assert.equal(await language.count(), 1);
  assert.equal(await language.inputValue(), 'en');
  await language.selectOption('es');
  const name = 'Café · ' + 'É'.repeat(120);
  const description = 'Save expense';
  assert.equal(await page.locator('html').getAttribute('lang'), 'es');
  assert.notEqual(await page.locator('#trip-search').getAttribute('aria-label'), 'Search trips');
  await fits();
  await page.locator('#create').tap();
  for (const [key, value] of Object.entries({ title: name, startDate: '2030-08-01', endDate: '2030-08-02',
    currency: 'EUR', travelers: 'Zoë', budget: '12,34' })) await page.locator('dialog [name=' + key + ']').fill(value);
  await page.locator('dialog [type=submit]').tap();
  await page.locator('select[name=day]').selectOption('1');
  assert.match(await page.locator('select[name=day] option:checked').innerText(), /02\/08\/2030/);
  await page.locator('#section-costs button').first().tap();
  const amount = page.locator('[name=amount]');
  await page.locator('[name=description]').fill(description);
  await amount.fill('1.234,50');
  await page.locator('dialog [type=submit]').tap();
  const message = await page.locator('dialog [role=alert]').innerText();
  assert.ok(message && !message.includes('nonnegative'));
  await fits();
  await amount.fill('2,30');
  await page.locator('dialog [type=submit]').tap();
  await page.getByText(description, { exact: true }).waitFor();
  await fits();
  await language.selectOption('en');
  assert.equal(await page.locator('[name=day]').inputValue(), '1');
  const before = await download();
  assert.equal(before.title, name);
  assert.equal(before.budgetMinor, 1234);
  assert.equal(before.expenses[0].amountMinor, 230);
  assert.equal(before.expenses[0].date, '2030-08-02');
  await click('Edit expense');
  assert.equal(await amount.inputValue(), '2.30');
  await click('Cancel');
  await language.selectOption('es');
  await page.reload();
  await page.locator('.trip-link').waitFor();
  assert.equal(await language.inputValue(), 'es');
  await page.locator('.trip-link').tap();
  await page.locator('[name=day]').selectOption('1');
  await page.locator('#section-costs li').filter({ hasText: description }).first().locator('button').first().tap();
  assert.equal(await amount.inputValue(), '2,30');
  assert.equal(await page.locator('[name=description]').inputValue(), description);
  await page.keyboard.press('Escape');
  await language.selectOption('en');
  assert.deepEqual(await download(), before);
  assert.deepEqual(errors, []);
});

test('default English explains required, step and range constraints in a Spanish browser', async t => {
  const { root, dist } = workspace(t);
  await buildClient(root);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ locale: 'es-ES', offline: true, viewport: { width: 320, height: 680 } });
  page.setDefaultTimeout(4000);
  await page.goto(pathToFileURL(join(dist, 'index.html')).href);
  assert.equal(await page.locator('#language').inputValue(), 'en');
  assert.equal(await page.evaluate(() => navigator.language), 'es-ES');
  await page.locator('#idea').click();
  await page.locator('dialog [type=submit]').click();
  const title = page.locator('dialog [name=title]');
  assert.equal(await title.evaluate(node => node.validationMessage), 'Please complete this field.');
  await title.fill('Café');
  assert.ok(await title.evaluate(node => node.validity.valid));
  await page.keyboard.press('Escape');
  await page.locator('#create').click();
  await title.fill('Harbor');
  await page.locator('dialog [name=startDate]').fill('2030-08-01');
  await page.locator('dialog [name=endDate]').fill('2030-08-02');
  await page.locator('dialog [type=submit]').click();
  await page.getByText('Prepare for departure', { exact: true }).click();
  await page.getByRole('button', { name: 'Add task' }).click();
  const days = page.getByLabel('Days before departure');
  for (const [value, expected] of [
    ['1.5', 'Enter a whole number.'], ['-1', 'Enter a value of at least 0.'],
    ['3651', 'Enter a value of at most 3650.'], ['2', ''],
  ]) {
    await days.fill(value);
    assert.equal(await days.evaluate(node => {
      node.checkValidity();
      return node.validationMessage;
    }), expected);
    assert.equal(await days.inputValue(), value);
  }
});

test('invalid stored choice defaults to English and restricted storage keeps the language usable', async t => {
  const { root, dist } = workspace(t);
  await buildClient(root);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ locale: 'en-US' });
  page.setDefaultTimeout(4000);
  await page.addInitScript(() => {
    localStorage.setItem('travel-planner:language', 'unknown');
    Storage.prototype.setItem = () => { throw new DOMException('Storage disabled'); };
  });
  await page.goto(pathToFileURL(join(dist, 'index.html')).href);
  const menu = page.locator('#language');
  assert.equal(await menu.inputValue(), 'en');
  await menu.selectOption('es');
  await page.locator('#idea').click();
  await page.locator('dialog [type=submit]').click();
  const message = await page.locator('dialog [name=title]').evaluate(input => input.validationMessage);
  assert.ok(message && !message.includes('fill out'));
  await page.locator('dialog [name=title]').fill('Trip title');
  assert.ok(await page.locator('dialog [name=title]').evaluate(input => input.validity.valid));
  await page.keyboard.press('Escape');
  assert.equal(await menu.inputValue(), 'es');
  await page.reload();
  assert.equal(await menu.inputValue(), 'en');
});

test('approved suggestions use the displayed language and remain unchanged on later switches', async t => {
  const { planner } = await import('../../src/i18n/planner.mjs');
  const { root, dist } = workspace(t);
  await buildClient(root);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ offline: true });
  page.setDefaultTimeout(3000);
  await page.goto(pathToFileURL(join(dist, 'index.html')).href);
  const click = name => page.getByRole('button', { name, exact: true }).first().click();
  await click('Save an idea');
  await page.locator('[name=title]').fill('Lunch nearby');
  await click('Save idea');
  await page.locator('#language').selectOption('es');
  await click(planner['Plan from a brief']);
  await page.locator('[name=brief]').fill('Gallery');
  await click(planner['Suggest a plan']);
  const preview = page.locator('dialog [aria-live=polite]');
  await preview.getByText(/60 min/).first().waitFor();
  assert.ok((await preview.innerText()).includes(planner['Lunch nearby']));
  await click(planner['Review in planner']);
  await click(planner['Approve changes']);
  await page.locator('#section-plan').waitFor();
  await page.getByText(planner['Prepare for departure'], { exact: true }).click();
  await click(planner['Suggest tasks']);
  await click(planner['Add missing tasks']);
  await page.locator('dialog[open]').waitFor({ state: 'detached' });
  await page.locator('#language').selectOption('en');
  assert.equal(await page.locator('h1').innerText(), 'Lunch nearby');
  await page.getByText(planner['Lunch nearby'], { exact: true }).first().waitFor();
  const tasks = page.locator('details').filter({ has: page.getByText('Prepare for departure', { exact: true }) });
  assert.ok((await tasks.textContent()).includes(planner['Review travel documents']));
  await click('Suggest tasks');
  await click('Add missing tasks');
  await page.locator('dialog[open]').waitFor({ state: 'detached' });
  assert.equal(await tasks.locator('li').count(), 7);
});

test('switching languages keeps a restore failure visible until another action', async t => {
  const { planner } = await import('../../src/i18n/planner.mjs');
  const { root, dist } = workspace(t);
  await buildClient(root);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ offline: true });
  page.setDefaultTimeout(3500);
  await page.goto(pathToFileURL(join(dist, 'index.html')).href);
  await page.locator('#restore-file').setInputFiles({ name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from('{}') });
  await page.locator('#error').waitFor();
  const message = await page.locator('#error').innerText();
  assert.match(message, /Restore failed/);
  await page.locator('#language').selectOption('es');
  assert.ok(await page.locator('#error').isVisible());
  assert.equal(await page.locator('#error').innerText(), planner[message]);
  await page.locator('#language').selectOption('en');
  assert.equal(await page.locator('#error').innerText(), message);
});

async function spanishIdea(t) {
  const { planner } = await import('../../src/i18n/planner.mjs');
  const { root, dist } = workspace(t);
  await buildClient(root);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ offline: true, viewport: { width: 320, height: 740 } });
  page.setDefaultTimeout(4000);
  await page.goto(pathToFileURL(join(dist, 'index.html')).href);
  const menu = page.locator('#language');
  await menu.selectOption('es');
  const click = key => page.getByRole('button', { name: planner[key], exact: true }).click();
  await click('Save an idea');
  await page.locator('[name=title]').fill('Weekend');
  await page.locator('[name=currency]').fill('EUR');
  await click('Save idea');
  await page.locator('#workspace').waitFor();
  return { page, click, planner };
}

for (const kind of ['Traveler profile', 'Trip preferences']) {
  test('the Spanish ' + kind + ' removal question is complete and canceling keeps the data', async t => {
    const { page, click, planner } = await spanishIdea(t);
    const profile = kind === 'Traveler profile';
    if (profile) await click('My trips');
    await click(kind);
    await page.locator('[name=interests]').fill('Coffee');
    await click(profile ? 'Save profile' : 'Save preferences');
    await page.locator('dialog[open]').waitFor({ state: 'detached' });
    await click(kind);
    const action = profile ? 'Delete profile' : 'Delete trip preferences';
    const pending = page.waitForEvent('dialog');
    const pressing = click(action);
    const dialog = await pending;
    const question = dialog.message();
    await dialog.dismiss();
    await pressing;
    assert.ok(question.startsWith('¿' + planner[action] + '? '));
    assert.equal(question, planner['{0}? Copies on other trips will stay unchanged.'].replace('{0}', planner[action]));
    assert.equal(await page.locator('dialog[open] [name=interests]').inputValue(), 'Coffee');
    await click('Cancel');
    await click(kind);
    assert.equal(await page.locator('dialog[open] [name=interests]').inputValue(), 'Coffee');
  });
}

for (const kind of ['Review request', 'Track prices']) {
  test('the Spanish ' + kind + ' dialog uses an action label distinct from task status', async t => {
    const { page, click, planner } = await spanishIdea(t);
    if (kind === 'Review request') {
      await click('Compare destinations');
      await click('Set criteria');
      await page.locator('[name=brief]').fill('Quiet time');
      await click('Save criteria');
    } else {
      await click('Compare scenarios');
      await click('New scenario');
      await page.locator('dialog[open] [name=name]').fill('Short break');
      await page.locator('dialog[open] [name=destination]').fill('Harbor');
      await click('Save scenario');
    }
    await click(kind);
    const dialog = page.getByRole('dialog', { name: planner[kind], exact: true });
    await dialog.waitFor();
    assert.equal(await dialog.getByRole('button', { name: planner.Done, exact: true }).count(), 0);
    await dialog.getByRole('button', { name: planner.Close, exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    await page.keyboard.press('Escape');
    await page.getByText(planner['Prepare for departure'], { exact: true }).click();
    await click('Add task');
    assert.equal(await page.locator('[name=status] option[value=done]').innerText(), planner.Done);
  });
}
