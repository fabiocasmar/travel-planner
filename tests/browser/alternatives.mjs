import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { buildClient } from '../../scripts/build.mjs';
import { createTrip } from '../../src/domain/trips.mjs';
import { setForecastSettings } from '../../src/domain/forecast.mjs';
import { emptyScenarios, upsertScenario } from '../../src/domain/scenarios.mjs';
import { planner } from '../../src/i18n/planner.mjs';
import { alternativesFixture, copyInSpanish, estimate, withPrivateEstimate } from '../alternatives-fixture.mjs';
import { workspace } from '../client-fixture.mjs';

async function openFixture(t, input) {
  const { root, dist } = workspace(t);
  await buildClient(root);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ offline: true, viewport: { width: 360, height: 800 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('request', request => { if (!request.url().startsWith('file:')) errors.push('External request'); });
  page.on('pageerror', error => errors.push(error.name));
  await page.goto(pathToFileURL(join(dist, 'index.html')).href);
  const query = async (action, data) => page.evaluate(({ action, data }) => new Promise((resolve, reject) => {
    const open = indexedDB.open('travel-planner:trips:' + location.pathname, 1);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(['trips', 'metadata'], 'readwrite');
      const trips = tx.objectStore('trips'), meta = tx.objectStore('metadata');
      if (action === 'seed') {
        trips.put(data.first);
        trips.put(data.second);
        meta.put(2, 'revision');
        meta.put(data.list, 'scenarios:v1:' + data.first.tripId);
        localStorage.setItem('travel-planner:preferences:v1:' + location.pathname + ':trip:' + data.first.tripId,
          JSON.stringify({ accessibility: 'Step-free access' }));
      }
      if (action === 'delete') trips.delete(data);
      if (action === 'estimate') meta.put(data, 'scenarios:v1:' + data.tripId);
      const rows = trips.getAll();
      tx.oncomplete = () => { db.close(); resolve(rows.result); };
      tx.onabort = reject;
    };
  }), { action, data });
  const original = await query('seed', input);
  await page.reload();
  await page.getByRole('button', { name: input.first.title, exact: true }).click();
  return { page, query, original, errors };
}

test('compare two saved itineraries and a scenario offline and start independently from the chosen plan', async t => {
  const input = alternativesFixture();
  const { page, query, original, errors } = await openFixture(t, input);
  const click = name => page.getByRole('button', { name, exact: true }).click();
  const open = async () => {
    await click('Compare trips');
    await page.getByLabel('Add a saved plan').selectOption({ label: 'Scenario · Island retreat' });
    await click('Add plan');
    await page.getByRole('dialog').getByLabel('Saved trip').selectOption({ value: input.second.tripId });
    await page.getByLabel('Add a saved plan').selectOption({ label: 'Trip · Mountain trail' });
    await click('Add plan');
  };
  // Both rates point to a third currency, with no native EUR column.
  const rate = { currency: 'EUR', date: '2020-04-01' };
  await query('estimate', {
    ...upsertScenario(emptyScenarios(input.second.tripId), {
      ...estimate, name: 'Mountain lodge', currency: 'USD', conversion: { ...rate, rate: '0.9' },
    }), revision: crypto.randomUUID(),
  });
  await query('estimate', upsertScenario(input.list, {
    ...estimate, conversion: { ...rate, rate: '3.1' },
  }, input.list.scenarios[0].scenarioId));
  await open();
  await page.getByLabel('Add a saved plan').selectOption({ label: 'Scenario · Mountain lodge' });
  await click('Add plan');
  await click('Remove City break');
  await click('Remove Mountain trail');
  assert.deepEqual(await page.getByLabel('Comparison currency').locator('option').allTextContents(), ['KWD', 'USD', 'EUR']);
  await page.getByLabel('Comparison currency').selectOption('EUR');
  const converted = await page.getByRole('dialog').getByRole('table').innerText();
  assert.match(converted, /Per person in EUR/);
  assert.match(converted, /24\.80/);
  assert.match(converted, /Lower cost per person/);
  assert.doesNotMatch(converted, /No dated exchange rate/);
  await click('Cancel');
  await query('estimate', input.list);
  await open();
  const dialog = page.getByRole('dialog', { name: 'Compare trips' });
  assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth));
  const table = dialog.getByRole('table');
  assert.equal(await table.locator('thead th').count(), 4);
  assert.match(await table.innerText(), /10\.51/);
  assert.match(await dialog.innerText(), /exchange rate/i);
  assert.doesNotMatch(await table.innerText(), /Private|Step-free access|1 stops|JPY 0 known/);
  assert.match(await table.innerText(), /No prices entered/);
  await dialog.getByLabel('Accessibility').check();
  assert.match(await table.innerText(), /Step-free access/);
  await click('Start from Island retreat');
  await click('Cancel');
  assert.deepEqual(await query('read'), original);
  await open();
  await click('Start from Island retreat');
  const changed = structuredClone(input.list);
  changed.revision = crypto.randomUUID();
  changed.scenarios[0].packageMinor = 30000;
  await query('estimate', changed);
  await click('Create private trip');
  await dialog.getByRole('alert').getByText(/changed/i).waitFor();
  assert.deepEqual(await query('read'), original);
  await click('Cancel');
  await open();
  await click('Start from Island retreat');
  await dialog.getByLabel('New trip name').fill('https://example.invalid/');
  await click('Create private trip');
  await dialog.getByText(/Remove contact or booking details/).waitFor();
  assert.deepEqual(await query('read'), original);
  await dialog.getByLabel('New trip name').fill('Independent plan');
  await page.evaluate(() => {
    const add = IDBObjectStore.prototype.add;
    window.attempts = [];
    IDBObjectStore.prototype.add = function (value) {
      const result = add.call(this, value);
      window.attempts.push(value.tripId);
      if (window.attempts.length === 1) this.transaction.abort();
      else IDBObjectStore.prototype.add = add;
      return result;
    };
  });
  await click('Create private trip');
  await dialog.getByRole('alert').filter({ hasText: /browser storage/i }).waitFor();
  assert.deepEqual(await query('read'), original);
  assert.ok(await dialog.getByRole('button', { name: 'Back to comparison' }).isEnabled());
  assert.ok(await dialog.getByRole('button', { name: 'Create private trip' }).isEnabled());
  await click('Create private trip');
  await dialog.waitFor({ state: 'detached' });
  await page.getByText('Independent plan', { exact: true }).first().waitFor();
  const all = await query('read');
  assert.equal(all.length, 3);
  const branch = all.find(trip => trip.title === 'Independent plan');
  assert.deepEqual(await page.evaluate(() => window.attempts), [branch.tripId, branch.tripId]);
  assert.equal(branch.days[0].visits[0].name, 'Seabirds');
  assert.equal(branch.participants.length, 3);
  assert.deepEqual(branch.expenses, []);
  assert.deepEqual(all.filter(row => row !== branch), original);
  await click('My trips');
  await page.getByRole('button', { name: input.first.title, exact: true }).click();
  await open();
  await click('Start from City break');
  await query('delete', input.second.tripId);
  await click('Create private trip');
  await dialog.getByRole('alert').getByText(/changed/i).waitFor();
  assert.equal((await query('read')).length, 2);
  assert.deepEqual(errors, []);
});

for (const kind of ['scenario', 'manual']) {
  test('offline comparison creates Spanish generated labels from a ' + kind + ' estimate', async t => {
    const input = alternativesFixture();
    input.first = withPrivateEstimate(input.first);
    const { page, query, original, errors } = await openFixture(t, input);
    const scenario = kind === 'scenario';
    await copyInSpanish(page, scenario ? estimate.name : input.first.title, 'Flights');
    await page.locator('#language').selectOption('en');
    await page.reload();
    const rows = await query('read');
    const copy = rows.find(row => row.title === 'Flights');
    assert.deepEqual(copy.participants.map(person => person.name),
      (scenario ? [1, 2, 3] : [1, 2]).map(n => planner['Traveler '] + n));
    const [item] = copy.forecastSettings.items;
    assert.equal(item.label, scenario ? planner['Complete package'] : planner['Estimate '] + '1');
    assert.equal(item.estimateMinor, scenario ? estimate.packageMinor : 1739);
    assert.doesNotMatch(JSON.stringify(copy), /Private/);
    assert.deepEqual(rows.filter(row => row !== copy), original);
    assert.deepEqual(errors, []);
  });
}

test('a blank plan discloses its buffer and missing itinerary in both comparison languages', async t => {
  const input = alternativesFixture();
  const blank = createTrip({ title: 'Blank', startDate: '2037-10-02', endDate: '2037-10-03', currency: 'EUR' });
  input.first = setForecastSettings(blank, { bufferMinor: 1299 });
  input.first.revision = 1;
  input.list = emptyScenarios(blank.tripId);
  const { page, errors } = await openFixture(t, input);
  for (const language of ['en', 'es']) {
    const label = key => language === 'es' ? planner[key] : key;
    await page.locator('#language').selectOption(language);
    await page.getByRole('button', { name: label('Compare trips'), exact: true }).click();
    const dialog = page.getByRole('dialog', { name: label('Compare trips') });
    const cell = key => dialog.getByRole('rowheader', { name: label(key), exact: true })
      .locator('..').getByRole('cell').first().textContent();
    const amount = new Intl.NumberFormat(language === 'es' ? 'es-ES' : 'en-US',
      { style: 'currency', currency: 'EUR', currencyDisplay: 'code' }).format(12.99);
    const subtotal = label('{0} known · {1} missing').replace('{0}', amount).replace('{1}', '1');
    assert.equal(await cell('Total with buffer'), subtotal + ' · ' + label('Itinerary'));
    assert.equal(await cell('Price breakdown'), label('Buffer · ') + amount);
    assert.equal(await cell('Cost per person'), label('Unknown'));
    await dialog.getByRole('button', { name: label('Cancel'), exact: true }).click();
  }
  assert.deepEqual(errors, []);
});

for (const language of ['en', 'es']) {
  const label = key => language === 'es' ? planner[key] : key;
  test('keyboard focus follows the last available plan or the fourth column · ' + language, async t => {
    const input = alternativesFixture();
    const limit = language === 'es';
    if (limit) {
      for (const name of ['First stop', 'Second stop', 'Spare']) {
        input.list = upsertScenario(input.list, { ...estimate, name });
      }
    }
    const { page, errors } = await openFixture(t, input);
    await page.locator('#language').selectOption(language);
    await page.getByRole('button', { name: label('Compare trips'), exact: true }).click();
    const dialog = page.getByRole('dialog');
    const add = dialog.getByRole('button', { name: label('Add plan'), exact: true });
    const option = dialog.getByRole('combobox', { name: label('Add a saved plan'), exact: true });
    await option.selectOption({ label: label('Scenario · ') + estimate.name });
    await add.focus();
    if (limit) {
      for (let i = 0; i < 2; i++) {
        await page.keyboard.press('Enter');
        assert.ok(await add.evaluate(node => node === document.activeElement));
      }
    }
    await page.keyboard.press('Enter');
    assert.ok(await add.isDisabled());
    assert.equal(await dialog.getByRole('columnheader').count(), limit ? 5 : 3);
    if (limit) assert.ok((await option.textContent()).includes('Spare'));
    const region = dialog.getByRole('region', { name: label('Plan details') });
    assert.ok(await region.evaluate(node => node === document.activeElement));
    await page.keyboard.press('Tab');
    assert.ok(await dialog.getByRole('button', { name: label('Start from {0}').replace('{0}', input.first.title) })
      .evaluate(node => node === document.activeElement));
    assert.deepEqual(errors, []);
  });

  test('a whitespace-only copy title asks for a name and retains the correct privacy warning · ' + language, async t => {
    const input = alternativesFixture();
    const { page, query, original, errors } = await openFixture(t, input);
    const click = name => page.getByRole('button', { name, exact: true }).click();
    await page.locator('#language').selectOption(language);
    await click(label('Compare trips'));
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel(label('Add a saved plan')).selectOption({ label: label('Scenario · ') + estimate.name });
    await click(label('Add plan'));
    await click(label('Start from {0}').replace('{0}', input.first.title));
    const name = dialog.getByLabel(label('New trip name'));
    for (const [title, warning] of [
      ['  \u00a0 ', 'Please complete this field.'],
      ['https://example.invalid/', 'Remove contact or booking details from the copy name.'],
    ]) {
      await name.fill(title);
      await click(label('Create private trip'));
      assert.equal(await dialog.getByRole('alert').textContent(), label(warning));
      assert.ok(await name.evaluate(node => node === document.activeElement));
      assert.deepEqual(await query('read'), original);
    }
    await click(label('Back to comparison'));
    assert.equal(await dialog.getByRole('alert').textContent(), '');
    await click(label('Start from {0}').replace('{0}', input.first.title));
    await name.fill('  Fresh start  ');
    await click(label('Create private trip'));
    await dialog.waitFor({ state: 'detached' });
    assert.equal((await query('read')).filter(row => row.title === 'Fresh start').length, 1);
    assert.deepEqual(errors, []);
  });
}
