import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { chromium, webkit } from 'playwright-core';
import { buildClient } from '../../scripts/build.mjs';
import { planner } from '../../src/i18n/planner.mjs';
import { toBackup } from '../../src/domain/trips.mjs';
import { workspace } from '../client-fixture.mjs';
import { oceanRoute } from '../map-fixture.mjs';

async function mapSession(t, engine, mobile = true) {
  const { root, dist } = workspace(t);
  await buildClient(root);
  assert.doesNotMatch(readFileSync(join(dist, 'app.js'), 'utf8'), /tile[.]openstreetmap[.]org/);
  const browser = await engine.launch(mobile ? {} : { ignoreDefaultArgs: ['--hide-scrollbars'] });
  t.after(() => browser.close());
  const page = await browser.newPage({ isMobile: mobile, hasTouch: mobile,
    viewport: mobile ? { width: 320, height: 730 } : { width: 1200, height: 1060 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.name));
  await page.route('**/*', route => {
    if (route.request().url().startsWith('file:')) return route.continue();
    errors.push('Unexpected external request');
    return route.abort();
  });
  t.after(() => assert.deepEqual(errors, []));
  await page.goto(pathToFileURL(join(dist, 'index.html')).href);
  const trip = oceanRoute();
  await page.locator('#restore-file').setInputFiles({ name: 'route.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(toBackup(trip))) });
  const control = name => page.getByRole('button', { name, exact: true });
  const press = name => mobile ? control(name).tap() : control(name).click();
  await press('Geographic map');
  const dialog = page.getByRole('dialog', { name: 'Route map' });
  const canvas = dialog.locator('canvas');
  const state = () => dialog.evaluate(root => ({
    center: root.querySelector('.map-center').textContent,
    status: root.querySelector('.map-status').textContent,
    picked: Array.from(root.querySelectorAll('.map-picked button'), button => button.getAttribute('aria-label')),
    pressed: Array.from(root.querySelectorAll('.map-marker[aria-pressed=true]'), button => button.getAttribute('aria-label')),
    focus: document.activeElement.getAttribute('aria-label'),
  }));
  const resize = async change => {
    const width = await canvas.evaluate(node => node.width);
    await change();
    await page.waitForFunction(previous => {
      const node = document.querySelector('.map-frame canvas');
      return node.width !== previous && node.width === Math.round(node.clientWidth * Math.min(2, devicePixelRatio));
    }, width);
  };
  return { page, trip, control, press, dialog, canvas, state, resize };
}

for (const engine of [chromium, webkit]) {
  test(engine.name() + ' uses the local geographic map, picks clustered stops and returns to the right itinerary offline', async t => {
    const { page, trip, press: tap, dialog, canvas } = await mapSession(t, engine);
    await dialog.getByText(/Natural Earth/).waitFor();
    assert.equal(await dialog.getByText(/OpenStreetMap/).count(), 0);
    const filter = dialog.getByLabel('Map day', { exact: true });
    assert.equal(await filter.inputValue(), trip.days[0].dayId);
    assert.equal(await dialog.locator('.map-marker').count(), 2);
    await tap('Stop 1 · Pier');
    await dialog.getByRole('button', { name: 'Show in itinerary · 1. Pier · Day 1' }).waitFor();
    const origin = await canvas.evaluate(node => node.toDataURL());
    await tap('Zoom in');
    assert.notEqual(await canvas.evaluate(node => node.toDataURL()), origin);
    await tap('Fit route');
    await canvas.focus();
    await page.keyboard.press('ArrowRight');
    assert.notEqual(await canvas.evaluate(node => node.toDataURL()), origin);
    await tap('Fit route');
    const box = await canvas.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2 + 30);
    await page.mouse.up();
    assert.notEqual(await canvas.evaluate(node => node.toDataURL()), origin);
    await filter.selectOption({ label: 'All days' });
    await tap('2 stops near marker 4');
    await page.context().setOffline(true);
    await tap('Show in itinerary · 5. Market · Day 2');
    const active = () => page.evaluate(() => document.activeElement.id);
    assert.equal(await active(), 'activity-' + trip.days[1].visits[1].visitId);
    assert.equal(await page.locator('select[name=day]').inputValue(), '1');
    await tap('Geographic map');
    await filter.selectOption(trip.days[2].dayId);
    assert.equal(await dialog.locator('.map-marker').count(), 0);
    await dialog.getByText(/No saved locations can be mapped/).waitFor();
    await tap('Show in itinerary · 1. North site · Day 3');
    assert.equal(await active(), 'activity-' + trip.days[2].visits[0].visitId);
    await page.locator('#language').selectOption('es');
    await tap(planner['Geographic map']);
    const es = page.getByRole('dialog', { name: planner['Route map'] });
    await es.getByLabel(planner['Map day']).selectOption(trip.days[0].dayId);
    await tap(planner['Stop {0} · {1}'].replace('{0}', '1').replace('{1}', 'Pier'));
    assert.ok(await es.evaluate(node => node.scrollWidth <= node.clientWidth && document.documentElement.scrollWidth <= innerWidth));
    await tap(planner['Schematic map']);
    assert.equal(await active(), 'day-map');
    assert.equal(await page.locator('select[name=day]').inputValue(), '0');
    assert.equal(await page.locator('#day-map [data-visit-id]').count(), 3);
  });
}

test('a failed mapping surface keeps the itinerary links and original schematic available', async t => {
  const { root, dist } = workspace(t);
  await buildClient(root);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 720 } });
  const failures = [];
  page.on('pageerror', error => failures.push(error.name));
  await page.addInitScript(() => { window.Path2D = undefined; });
  await page.route('**/*', route => route.request().url().startsWith('file:') ? route.continue() : route.abort());
  await page.goto(pathToFileURL(join(dist, 'index.html')).href);
  await page.locator('#restore-file').setInputFiles({ name: 'map.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(toBackup(oceanRoute()))) });
  await page.getByRole('button', { name: 'Geographic map' }).click();
  const dialog = page.getByRole('dialog');
  assert.match(await dialog.innerText(), /Map drawing unavailable/);
  assert.ok(await dialog.getByRole('button', { name: 'Show in itinerary · 3. No pin · Day 1' }).isVisible());
  await dialog.getByRole('button', { name: 'Schematic map' }).click();
  assert.equal(await page.locator('#day-map [data-visit-id]').count(), 3);
  assert.deepEqual(failures, []);
});

for (const engine of [chromium, webkit]) {
  test(engine.name() + ' rotation preserves the chosen cluster, focused visit and panned map', async t => {
    const { page, trip, press, dialog, canvas, state, resize } = await mapSession(t, engine);
    await dialog.getByLabel('Map day').selectOption(trip.days[1].dayId);
    await press('Zoom out');
    await canvas.press('ArrowRight');
    await press('2 stops near marker 1');
    const second = dialog.locator('.map-picked button').nth(1);
    await second.focus();
    const chosen = await state();
    assert.equal(chosen.focus, 'Show in itinerary · 2. Market · Day 2');
    assert.deepEqual(chosen.pressed, ['2 stops near marker 1']);
    for (const viewport of [{ width: 730, height: 320 }, { width: 320, height: 730 }]) {
      await resize(() => page.setViewportSize(viewport));
      assert.deepEqual(await state(), chosen);
    }
    await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'activity-' + trip.days[1].visits[1].visitId);
  });
}

test('desktop scrollbar and window width changes keep the route and keyboard focus', async t => {
  const { page, press, dialog, canvas, state, resize, control } = await mapSession(t, chromium, false);
  await press('Zoom out');
  await canvas.press('ArrowRight');
  await press('Stop 1 · Pier');
  const selected = await state();
  assert.equal(selected.focus, 'Show in itinerary · 1. Pier · Day 1');
  await resize(() => dialog.evaluate(node => {
    const width = node.querySelector('.map-frame').clientWidth;
    node.querySelector('.map-directory').open = true;
    node.style.overflowY = 'scroll';
    // Overlay-scrollbar platforms do not reserve space. Model the same
    // gutter change there while keeping the viewport and zoom unchanged.
    if (node.querySelector('.map-frame').clientWidth === width) {
      node.style.paddingInlineEnd = parseFloat(getComputedStyle(node).paddingInlineEnd) + 16 + 'px';
    }
  }));
  assert.deepEqual(await state(), selected);
  await control('Stop 1 · Pier').focus();
  await resize(() => page.setViewportSize({ width: 940, height: 800 }));
  assert.deepEqual(await state(), { ...selected, focus: 'Stop 1 · Pier' });
  const focus = await canvas.getAttribute('aria-label');
  await resize(() => page.setViewportSize({ width: 430, height: 800 }));
  assert.deepEqual(await state(), { ...selected, pressed: [], focus });
  await resize(() => page.setViewportSize({ width: 1190, height: 780 }));
  assert.deepEqual(await state(), { ...selected, focus });
});

test('zoom, drag and keyboard panning keep the selected visit IDs across cluster splits and merges', async t => {
  const { page, trip, press, dialog, canvas, state } = await mapSession(t, chromium);
  const pier = 'Stop 1 · Pier', hill = 'Stop 2 · Hill', cluster = '2 stops near marker 1';
  await press(hill);
  const single = (await state()).picked;
  await press('Zoom out');
  await press('Zoom out');
  assert.deepEqual((await state()).pressed, [cluster]);
  assert.deepEqual((await state()).picked, single);
  await press('Zoom in');
  assert.deepEqual((await state()).pressed, [hill]);
  await press('Zoom out');
  await press(cluster);
  const both = (await state()).picked;
  assert.equal(both.length, 2);
  await press('Zoom in');
  assert.deepEqual((await state()).pressed, [pier, hill]);
  await canvas.press('ArrowRight');
  assert.deepEqual((await state()).pressed, [pier, hill]);
  await canvas.press('ArrowRight');
  assert.deepEqual((await state()).pressed, [hill]);
  await canvas.press('ArrowLeft');
  const box = await canvas.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + 30);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 48, box.y + 30);
  await page.mouse.up();
  assert.deepEqual((await state()).pressed, [pier, hill]);
  await press('Fit route');
  assert.deepEqual((await state()).picked, both);
  assert.deepEqual((await state()).pressed, [pier, hill]);
  await dialog.getByLabel('Map day').selectOption(trip.days[1].dayId);
  assert.deepEqual((await state()).pressed, []);
  assert.deepEqual((await state()).picked, []);
});

for (const engine of [chromium, webkit]) {
  test(engine.name() + ' keyboard zoom limits keep focus on the map and an unmappable day returns it to the picker', async t => {
    const { page, trip, control, dialog, canvas } = await mapSession(t, engine);
    const focused = locator => locator.evaluate(node => document.activeElement === node);
    const status = dialog.locator('.map-status');
    for (const [label, end] of [['Zoom in', 18], ['Zoom out', 0]]) {
      const zoom = control(label);
      await zoom.focus();
      for (let step = 0; step < 18 && await zoom.isEnabled(); step++) {
        assert.ok(await focused(zoom), label);
        await page.keyboard.press('Enter');
      }
      assert.ok(await zoom.isDisabled(), label);
      assert.ok((await status.innerText()).startsWith('Zoom ' + end + ' ·'));
      assert.ok(await focused(canvas), 'Keep keyboard navigation at zoom ' + end);
      const center = await dialog.locator('.map-center').textContent();
      await page.keyboard.press('ArrowRight');
      assert.notEqual(await dialog.locator('.map-center').textContent(), center);
      assert.ok(await focused(canvas));
    }
    const picker = dialog.getByLabel('Map day', { exact: true });
    const fit = control('Fit route');
    await fit.focus();
    // A day change can be dispatched without first moving focus to the picker.
    await picker.evaluate((node, id) => {
      node.value = id;
      node.dispatchEvent(new Event('change', { bubbles: true }));
    }, trip.days[2].dayId);
    assert.ok(await fit.isDisabled());
    assert.ok(await focused(picker), 'The map is unavailable on this day');
    await picker.selectOption(trip.days[0].dayId);
    assert.ok(await fit.isEnabled());
    await page.keyboard.press('Escape');
    assert.ok(await focused(control('Geographic map')));
  });
}

for (const engine of [chromium, webkit]) {
  test(engine.name() + ' preserves zoom and keyboard movement during a pointer drag', async t => {
    const { page, canvas, state } = await mapSession(t, engine);
    const frame = await canvas.boundingBox();
    const x = Math.floor(frame.x + frame.width / 2);
    const y = Math.floor(frame.y + 30);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 20, y);
    await canvas.focus();
    const before = await state();
    await page.keyboard.press('=');
    await page.keyboard.press('ArrowRight');
    const moved = await state();
    assert.notEqual(moved.status, before.status);
    assert.notEqual(moved.center, before.center);
    // Move away and back to the point at which the keyboard was used.
    await page.mouse.move(x + 30, y);
    assert.notEqual((await state()).center, moved.center);
    await page.mouse.move(x + 20, y);
    await page.mouse.up();
    const released = await state();
    assert.equal(released.status, moved.status);
    assert.equal(released.center, moved.center);
  });
}
