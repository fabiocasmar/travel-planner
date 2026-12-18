import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { buildClient } from '../../scripts/build.mjs';
import { createTrip, addVisit } from '../../src/domain/trips.mjs';
import { workspace } from '../client-fixture.mjs';

test('a long print preview produces a paginated, selected PDF with no planner address or private data', async t => {
  const { root, dist } = workspace(t);
  await buildClient(root);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ offline: true, viewport: { width: 360, height: 800 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.name));
  page.on('request', request => { if (!request.url().startsWith('file:')) errors.push('External request'); });
  const file = pathToFileURL(join(dist, 'index.html')).href;
  await page.goto(file);
  let trip = createTrip({ title: 'Private title ' + 'M'.repeat(170) + ' Ending', participants: ['Secret traveler'],
    startDate: '2034-06-05', endDate: '2034-06-07', currency: 'EUR' });
  for (let i = 1; i <= 36; i++) {
    trip = addVisit(trip, trip.days[0].dayId, {
      name: 'Visit ' + String(i).padStart(2, '0') + (i === 7 ? ' ' + 'W'.repeat(165) + ' Endmarker' : ''),
      time: '10:' + String(i).padStart(2, '0'), durationMinutes: 10, location: 'Secret address', note: 'Secret note',
    });
  }
  trip = addVisit(trip, trip.days[2].dayId, { name: 'Hidden stop' });
  await page.evaluate(trip => new Promise((resolve, reject) => {
    const open = indexedDB.open('travel-planner:trips:' + location.pathname, 1);
    open.onsuccess = () => {
      const tx = open.result.transaction('trips', 'readwrite');
      tx.objectStore('trips').put(trip);
      tx.oncomplete = () => { open.result.close(); resolve(); };
      tx.onabort = reject;
    };
  }), trip);
  await page.reload();
  await page.locator('#open-trip-0').click();
  const open = page.getByRole('button', { name: 'Print itinerary', exact: true });
  await open.click();
  const dialog = page.getByRole('dialog', { name: 'Print preview' });
  const paper = dialog.locator('.itinerary-paper');
  const submit = dialog.getByRole('button', { name: 'Print or save PDF' });
  assert.doesNotMatch(await paper.innerText(), /Private|Secret|Hidden/);
  await dialog.getByRole('button', { name: 'Clear selection' }).click();
  assert.ok(await submit.isDisabled());
  assert.equal(await paper.innerText(), '');
  await dialog.getByLabel(/^Day 1 /).check();
  await dialog.getByLabel(/^Day 2 /).check();
  await dialog.getByLabel('Trip title').check();
  assert.match(await paper.innerText(), /Ending/);
  assert.equal(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth), true);
  // A browser can restore a checkbox without running the change listener.
  // Never print newly selected details before displaying them for review.
  const address = dialog.getByLabel('Addresses and time zones');
  await address.evaluate(node => { node.checked = true; });
  await page.evaluate(() => {
    const original = window.open;
    window.openAttempts = 0;
    window.open = () => { window.openAttempts++; return null; };
    window.restoreOpen = () => { window.open = original; };
  });
  await submit.click();
  assert.equal(await page.evaluate(() => window.openAttempts), 0);
  assert.match(await paper.innerText(), /Secret address/);
  assert.ok(await dialog.getByRole('alert').evaluate(node => node.getBoundingClientRect().bottom <= innerHeight));
  await address.uncheck();
  await submit.click();
  assert.equal(await page.evaluate(() => window.openAttempts), 1);
  assert.ok(await dialog.getByRole('alert').evaluate(node => node.getBoundingClientRect().bottom <= innerHeight));
  await page.evaluate(() => {
    window.restoreOpen();
    const original = window.open;
    window.open = (...args) => {
      const child = original(...args);
      child.print = () => { window.printRequested = true; };
      return child;
    };
  });
  const [output] = await Promise.all([page.waitForEvent('popup'), submit.click()]);
  assert.ok(await page.evaluate(() => window.printRequested));
  assert.equal(output.url(), 'about:blank');
  assert.equal(await output.title(), 'Itinerary');
  assert.equal(await output.evaluate(() => window.opener === null), true);
  assert.doesNotMatch(await output.content(), /Hidden stop|Secret|travel-planner:|file:\/\/|#trip=/);
  // Chromium raises afterprint before CDP has finished reading the PDF.
  // Observe the close request and release the window after the last byte.
  await output.evaluate(() => { window.close = () => { window.closeRequested = true; }; });
  const bytes = await output.pdf({ format: 'A4', displayHeaderFooter: true });
  assert.equal(bytes.subarray(0, 4).toString(), '%PDF');
  const extracted = spawnSync('pdftotext', ['-layout', '-', '-'], { input: bytes, encoding: 'utf8' });
  if (extracted.error?.code === 'ENOENT') t.diagnostic('Install Poppler to inspect PDF text locally.');
  else {
    assert.equal(extracted.status, 0);
    const direct = await page.pdf({ format: 'A4', displayHeaderFooter: true });
    const guard = spawnSync('pdftotext', ['-', '-'], { input: direct, encoding: 'utf8' });
    assert.equal(guard.status, 0);
    assert.match(guard.stdout, /Use Print itinerary/);
    assert.doesNotMatch(guard.stdout, /Private|Visit|Secret|Hidden stop|file:|#trip=/);
    const pages = extracted.stdout.split('\f').filter(page => page.trim());
    assert.ok(pages.length >= 3);
    assert.match(pages[0], /Ending/);
    assert.match(pages.at(-1), /No planned activities/);
    assert.doesNotMatch(extracted.stdout, /Secret|Hidden stop|file:\/\/|#trip=/);
    assert.match(extracted.stdout, /Endmarker/);
    for (let i = 1; i <= 36; i++) assert.equal(extracted.stdout.split('Visit ' + String(i).padStart(2, '0')).length, 2);
  }
  assert.ok(await output.evaluate(() => window.closeRequested));
  await output.close();
  await submit.waitFor();
  assert.ok(await dialog.isVisible());
  await dialog.getByRole('button', { name: 'Close preview' }).click();
  await dialog.waitFor({ state: 'detached' });
  assert.ok(await open.evaluate(node => document.activeElement === node));
  assert.deepEqual(errors, []);
});

test('direct owner printing stays private and current before opening a trip and after navigation', async t => {
  const { planner } = await import('../../src/i18n/planner.mjs');
  const { root, dist } = workspace(t);
  await buildClient(root);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ offline: true });
  page.setDefaultTimeout(4000);
  const fallback = 'Open a trip with at least one day to print an itinerary.';
  const available = 'Use Print itinerary to choose what to include.';
  const noDays = 'Printing requires at least one trip day.';
  const click = name => page.getByRole('button', { name, exact: true }).click();
  const check = async hint => {
    const bytes = await page.pdf({ format: 'A4', displayHeaderFooter: true });
    assert.equal(await page.locator('body').getAttribute('data-print-hint'), hint);
    const text = spawnSync('pdftotext', ['-', '-'], { input: bytes, encoding: 'utf8' });
    if (text.error?.code !== 'ENOENT') {
      assert.equal(text.status, 0);
      assert.equal(text.stdout.replace(/\s+/g, ' ').trim(), hint);
    }
  };
  await page.goto(pathToFileURL(join(dist, 'index.html')).href);
  await check(fallback);
  await click('Save an idea');
  await page.getByLabel('Trip name').fill('Private idea');
  await click('Save idea');
  await page.locator('#print-itinerary').waitFor();
  assert.ok(await page.locator('#print-itinerary').isDisabled());
  await check(noDays);
  await click('My trips');
  await click('Create my trip');
  await page.getByLabel('Trip name').fill('Private trip');
  await page.getByLabel('Start date').fill('2034-08-01');
  await page.getByLabel('End date').fill('2034-08-03');
  await click('Create trip');
  await page.locator('#print-itinerary').waitFor();
  await check(available);
  await page.locator('main').evaluate(node => node.classList.add('access-restricted'));
  await check(fallback);
  await page.locator('main').evaluate(node => node.classList.remove('access-restricted'));
  await check(available);
  await click('My trips');
  await page.locator('#library').waitFor();
  await check(fallback);
  await page.locator('#language').selectOption('es');
  await check(planner[fallback]);
  await page.getByRole('button', { name: 'Private idea', exact: true }).click();
  await page.locator('#print-itinerary').waitFor();
  await check(planner[noDays]);
});

test('a suspended shared print preview restores only the final confirmed render in one turn', async t => {
  const { build } = await import('esbuild');
  const bundled = await build({ entryPoints: ['src/ui/print.mjs'], bundle: true, write: false,
    format: 'iife', globalName: 'printer' });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ offline: true });
  page.setDefaultTimeout(3500);
  await page.setContent('<main></main>');
  await page.addScriptTag({ content: bundled.outputFiles[0].text });
  await page.evaluate(() => {
    const render = printer.createSharedPrinter();
    const region = document.querySelector('main');
    const open = window.open;
    window.open = (...args) => {
      const child = open(...args);
      child.print = () => {};
      return child;
    };
    window.update = (revision, name, phase = 'confirmed') => {
      const trip = { tripId: 'trial', revision, days: [
        { dayId: 'first', offset: 0, date: '2037-06-02', visits: [{ visitId: 'stop', name, location: 'Selected address' }] },
        { dayId: 'other', offset: 1, date: '2037-06-03', visits: [{ name: 'Omitted stop' }] },
      ] };
      const button = render({ phase, trip, scope: 'same', role: 'viewer' });
      if (button && region.firstElementChild !== button) region.replaceChildren(button);
    };
    update(1, 'Earlier stop');
    region.firstElementChild.focus();
    update(1, 'Earlier stop');
  });
  assert.ok(await page.locator('#print-itinerary').evaluate(button => document.activeElement === button));
  await page.getByRole('button', { name: 'Print itinerary' }).click();
  const dialog = page.getByRole('dialog', { name: 'Print preview' });
  await dialog.getByLabel('Addresses and time zones').check();
  const submit = dialog.getByRole('button', { name: 'Print or save PDF' });
  const [before] = await Promise.all([page.waitForEvent('popup'), submit.click()]);
  await page.evaluate(() => {
    update(1, 'Earlier stop', 'loading');
    update(1, 'Earlier stop');
    update(2, 'Latest stop');
  });
  assert.match(await dialog.locator('.itinerary-paper').innerText(), /Latest stop/);
  assert.match(await dialog.getByRole('alert').innerText(), /selected itinerary changed/);
  assert.ok(await dialog.getByLabel('Addresses and time zones').isChecked());
  assert.equal(await dialog.count(), 1);
  if (!before.isClosed()) await before.waitForEvent('close');
  const [after] = await Promise.all([page.waitForEvent('popup'), submit.click()]);
  assert.match(await after.locator('body').innerText(), /Latest stop/);
  assert.doesNotMatch(await after.locator('body').innerText(), /Earlier stop|Omitted stop/);
  await page.evaluate(() => {
    update(2, 'Latest stop', 'loading');
    update(3, 'Pending stop');
    // The hosting page can defer replacing the controls during this check.
    update(3, 'Pending stop', 'loading');
  });
  assert.equal(await dialog.count(), 0);
  assert.equal(await page.locator('#print-itinerary').isDisabled(), true);
  await page.evaluate(() => update(3, 'Pending stop'));
  assert.equal(await page.locator('#print-itinerary').isEnabled(), true);
  assert.match(await dialog.locator('.itinerary-paper').innerText(), /Pending stop/);
});

test('shared print tracks changed days and optional sections without stealing focus on late cancellation', async t => {
  const { build } = await import('esbuild');
  const bundled = await build({ entryPoints: ['src/ui/print.mjs'], bundle: true, write: false,
    format: 'iife', globalName: 'printer' });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ offline: true });
  page.setDefaultTimeout(3500);
  await page.setContent('<main></main>');
  await page.addScriptTag({ content: bundled.outputFiles[0].text });
  await page.evaluate(() => {
    const render = printer.createSharedPrinter();
    const region = document.querySelector('main');
    const open = window.open;
    window.open = (...args) => {
      const child = open(...args);
      child.print = () => {};
      return child;
    };
    window.show = (revision, ids, paid = false, scope = 'same') => {
      const days = ids.map((dayId, offset) => ({
        dayId, offset, date: '2037-06-0' + (offset + 1), visits: [{ visitId: dayId, name: 'Visit ' + dayId }],
      }));
      const trip = { tripId: 'trial', title: 'Chosen title', revision, days, currency: 'EUR', reservations: [],
        expenses: paid ? [{ dayId: 'B', amountMinor: 1550 }] : [] };
      const button = render({ phase: 'confirmed', trip, scope, role: 'viewer' });
      region.replaceChildren(button);
    };
    show(1, ['A', 'B', 'C']);
  });
  await page.locator('#print-itinerary').click();
  const dialog = page.getByRole('dialog');
  const submit = dialog.getByRole('button', { name: 'Print or save PDF' });
  const days = dialog.locator('.print-days input');
  await days.nth(1).check();
  await days.nth(1).focus();
  await page.evaluate(() => show(2, ['B', 'C', 'D'], true));
  assert.deepEqual(await days.evaluateAll(inputs => inputs.map(node => node.checked)), [true, false, false]);
  assert.ok(await days.first().evaluate(node => node === document.activeElement));
  assert.match(await dialog.getByRole('alert').innerText(), /selected itinerary changed/);
  const payments = dialog.getByLabel('Payments in trip currency');
  await payments.check();
  assert.match(await dialog.locator('.itinerary-paper').innerText(), /15\.50/);
  const [child] = await Promise.all([page.waitForEvent('popup'), submit.click()]);
  await payments.focus();
  await page.evaluate(() => show(3, ['B', 'C', 'D', 'E'], true));
  assert.ok(!child.isClosed());
  const closed = child.waitForEvent('close');
  await child.evaluate(() => { setTimeout(() => dispatchEvent(new Event('afterprint'))); });
  await closed;
  assert.ok(await payments.evaluate(node => node === document.activeElement));
  await page.evaluate(() => show(4, ['B', 'C', 'D', 'E']));
  assert.equal(await payments.count(), 0);
  assert.doesNotMatch(await dialog.locator('.itinerary-paper').innerText(), /15\.50/);
  assert.match(await dialog.getByRole('alert').innerText(), /selected itinerary changed/);
  assert.ok(await dialog.evaluate(node => node.contains(document.activeElement)));
  // A watch event cannot silently accept a checkbox restored by the browser.
  await dialog.getByLabel('Trip title').evaluate(node => { node.checked = true; });
  await page.evaluate(() => show(5, ['B', 'C', 'D', 'E']));
  assert.equal(await dialog.locator('.paper-title').count(), 0);
  await submit.click();
  assert.equal(await dialog.locator('.paper-title').innerText(), 'Chosen title');
  assert.match(await dialog.getByRole('alert').innerText(), /Selections changed/);
  await page.evaluate(() => show(6, ['B', 'C', 'D', 'E']));
  assert.match(await dialog.getByRole('alert').innerText(), /Selections changed/);
  await page.evaluate(() => show(7, ['B', 'C', 'D', 'E'], true, 'another'));
  assert.equal(await dialog.count(), 0);
  await page.locator('#print-itinerary').click();
  assert.ok(!(await payments.isChecked()));
  assert.ok(!(await dialog.getByLabel('Trip title').isChecked()));
});

test('owner print retires the preview and output when access changes without navigation', async t => {
  const { root, dist } = workspace(t);
  await buildClient(root);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ offline: true });
  page.setDefaultTimeout(3500);
  await page.goto(pathToFileURL(join(dist, 'index.html')).href);
  const click = name => page.getByRole('button', { name, exact: true }).click();
  await click('Create my trip');
  await page.getByLabel('Trip name').fill('Private print title');
  await page.getByLabel('Start date').fill('2034-08-01');
  await page.getByLabel('End date').fill('2034-08-03');
  await click('Create trip');
  const open = page.locator('#print-itinerary');
  await open.waitFor();
  const preview = page.locator('dialog.itinerary-preview');
  await page.evaluate(() => {
    const create = window.open;
    window.attempts = 0;
    window.open = (...args) => {
      window.attempts++;
      const child = create(...args);
      child.print = () => {};
      return child;
    };
  });
  for (const [selector, property] of [['main', 'access-restricted'], ['#workspace', 'inert'],
    ['#workspace', 'hidden'], ['#print-itinerary', 'disabled']]) {
    await open.click();
    const title = preview.getByLabel('Trip title');
    assert.equal(await title.isChecked(), false);
    await title.check();
    // Native modal blocking and unrelated DOM changes must allow printing.
    await page.locator('main').evaluate(main => main.classList.toggle('unrelated'));
    const [output] = await Promise.all([page.waitForEvent('popup'), click('Print or save PDF')]);
    assert.match(await output.content(), /Private print title/);
    const target = page.locator(selector);
    await target.evaluate((node, key) => {
      if (key === 'access-restricted') node.classList.add(key);
      else node[key] = true;
    }, property);
    assert.equal(await preview.count(), 0, property);
    if (!output.isClosed()) await output.waitForEvent('close');
    await open.evaluate(button => button.click());
    assert.equal(await preview.count(), 0, property);
    await target.evaluate((node, key) => {
      if (key === 'access-restricted') node.classList.remove(key);
      else node[key] = false;
    }, property);
  }
  assert.equal(await page.evaluate(() => window.attempts), 4);
  await open.click();
  assert.equal(await preview.getByLabel('Trip title').isChecked(), false);
  await page.keyboard.press('Escape');
  await preview.waitFor({ state: 'detached' });
  assert.ok(await open.evaluate(node => node === document.activeElement));
});

test('shared print abandons output and private choices outside a short access check', async t => {
  const { build } = await import('esbuild');
  const bundled = await build({ entryPoints: ['src/ui/print.mjs'], bundle: true, write: false,
    format: 'iife', globalName: 'printer' });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ offline: true });
  page.setDefaultTimeout(3500);
  await page.setContent('<main></main><input aria-label="Draft">');
  await page.addScriptTag({ content: bundled.outputFiles[0].text });
  await page.evaluate(() => {
    const render = printer.createSharedPrinter();
    const main = document.querySelector('main');
    const open = window.open;
    window.open = (...args) => {
      const child = open(...args);
      child.print = () => {};
      return child;
    };
    const trip = { tripId: 'trip', revision: 1, title: 'Selected title', days: [
      { dayId: 'first', offset: 0, date: '2037-06-02', visits: [{ name: 'Stop' }] },
    ] };
    window.show = phase => {
      const button = render({ phase, trip, role: 'editor', scope: 'same', refreshing: phase === 'loading' });
      main.replaceChildren(...(button ? [button] : []));
    };
    show('confirmed');
  });
  const dialog = page.getByRole('dialog');
  const title = dialog.getByLabel('Trip title');
  for (const phase of ['hidden while open', 'pending', 'offline', 'conflict', 'rejected', 'refreshFailed',
    'hidden on return', 'moved focus']) {
    await page.locator('#print-itinerary').click();
    assert.equal(await title.isChecked(), false, phase);
    await title.check();
    const [output] = await Promise.all([page.waitForEvent('popup'), dialog.getByRole('button', { name: 'Print or save PDF' }).click()]);
    assert.match(await output.locator('body').innerText(), /Selected title/);
    await page.evaluate(phase => {
      if (phase === 'hidden while open') {
        document.querySelector('main').hidden = true;
        return;
      }
      show('loading');
      if (phase === 'hidden on return') document.querySelector('main').hidden = true;
      else if (phase === 'moved focus') document.querySelector('input').focus();
      else show(phase);
      show('confirmed');
    }, phase);
    assert.equal(await dialog.count(), 0, phase);
    if (!output.isClosed()) await output.waitForEvent('close');
    await page.evaluate(() => {
      document.querySelector('main').hidden = false;
      show('confirmed');
    });
    assert.equal(await dialog.count(), 0, phase);
  }
  await page.locator('#print-itinerary').click();
  assert.ok(!await title.isChecked());
});
