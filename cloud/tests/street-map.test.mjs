import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium, webkit } from 'playwright-core';
import { fitView, mapPins, visibleTiles } from '../../src/domain/geography.mjs';
import { oceanRoute } from '../../tests/map-fixture.mjs';
import { setup } from './helpers/owner-page.mjs';

async function streetMap(t, { engine = chromium, delay = 0, stalled = false, width: viewportWidth = 360 } = {}) {
  const { page, db, url, trip, button, errors } = await setup(t, { engine });
  const route = await db.saveTrip(oceanRoute());
  await page.setViewportSize({ width: viewportWidth, height: 940 });
  // The owner fixture intercepts every request. Replace the tile transport
  // and decoder as well so neither DNS nor network timing affects the test.
  await page.addInitScript(({ delay, stalled }) => {
    const original = window.fetch;
    const probe = window.tiles = { paths: [], active: 0, peak: 0, closed: 0, aborted: 0 };
    window.fetch = (url, options) => {
      if (!String(url).startsWith('https://tile.openstreetmap.org/')) return original(url, options);
      probe.paths.push(new URL(url).pathname);
      probe.peak = Math.max(probe.peak, ++probe.active);
      return new Promise((resolve, reject) => {
        let timer;
        const abort = () => {
          clearTimeout(timer);
          probe.active--;
          probe.aborted++;
          reject(options.signal.reason);
        };
        options.signal.addEventListener('abort', abort, { once: true });
        if (stalled && probe.paths.length === 1) return;
        timer = setTimeout(() => {
          options.signal.removeEventListener('abort', abort);
          probe.active--;
          resolve({ ok: true, headers: new Headers({ 'Content-Type': 'image/png' }), blob: async () => new Blob() });
        }, delay);
      });
    };
    window.createImageBitmap = async () => {
      const image = document.createElement('canvas');
      image.width = image.height = 256;
      const ctx = image.getContext('2d');
      ctx.fillStyle = '#ed00e1';
      ctx.fillRect(0, 0, 256, 256);
      image.close = () => probe.closed++;
      return image;
    };
  }, { delay, stalled });
  await page.goto(url.replace(trip.tripId, route.tripId));
  await button('Geographic map').press('Enter');
  await page.getByLabel('Map day').selectOption(route.days[1].dayId);
  const canvas = page.locator('.map-frame canvas');
  const { width, height } = await canvas.evaluate(node => ({ width: node.clientWidth, height: node.clientHeight }));
  const view = fitView(mapPins(route, route.days[1].dayId), width, height);
  const paths = visibleTiles(view).map(({ zoom, column, row }) => '/' + [zoom, column, row].join('/') + '.png').sort();
  assert.ok(paths.length > 4);
  const consent = page.getByRole('checkbox', { name: 'Allow street tiles for this map' });
  const permission = await consent.elementHandle();
  const probe = () => page.evaluate(() => window.tiles);
  const status = () => page.locator('.street-option [role=status]').textContent();
  await page.clock.install({ time: new Date('2030-01-01T00:00:00Z') });
  await page.clock.pauseAt(new Date('2030-01-01T00:00:02Z'));
  await consent.press('Space');
  assert.deepEqual((await probe()).paths, []);
  await button('Load street map').press('Enter');
  const advance = ms => page.clock.runFor(ms);
  const pixels = () => canvas.evaluate(node => {
    const data = node.getContext('2d').getImageData(0, 0, node.width, node.height).data;
    let street = 0, locator;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] === 237 && data[i + 1] === 0 && data[i + 2] === 225) street++;
      if (data[i] === 163 && data[i + 1] === 67 && data[i + 2] === 20) {
        locator = { x: (i / 4 % node.width) / devicePixelRatio, y: Math.floor(i / 4 / node.width) / devicePixelRatio };
      }
    }
    return { street, locator };
  });
  t.after(() => assert.deepEqual(errors, []));
  return { page, canvas, consent: permission, probe, status, paths, advance, pixels };
}

for (const width of [360, 1200]) test('slow street tiles stay active without duplicate requests at width ' + width, async t => {
  const { advance, probe, status, consent, paths } = await streetMap(t, { delay: 3000, width });
  if (width === 1200) assert.equal(paths.length, 15);
  await advance(8500);
  assert.equal(await status(), 'Loading street detail…');
  assert.ok(await consent.isChecked());
  await advance(20000);
  assert.equal(await status(), 'Street map active.');
  const complete = await probe();
  assert.deepEqual(complete.paths.sort(), paths);
  assert.equal(complete.peak, 2);
  assert.equal(complete.aborted, 0);
  assert.equal(complete.closed, 0);
});

test('a progressive street redraw paints the first pair while the other tiles load', async t => {
  const { advance, probe, pixels, status } = await streetMap(t, { delay: 3000 });
  await advance(3500);
  assert.equal((await probe()).paths.length, 4);
  assert.ok((await pixels()).street > 0);
  assert.equal(await status(), 'Loading street detail…');
});

test('a stalled tile times out while the other worker progresses and no request is retried', async t => {
  const { advance, probe, pixels, status, consent } = await streetMap(t, { delay: 2000, stalled: true });
  await advance(7900);
  assert.equal(await status(), 'Loading street detail…');
  await advance(500);
  assert.match(await status(), /Street map unavailable/);
  assert.ok(!await consent.isChecked());
  const stopped = await probe();
  assert.equal(stopped.active, 0);
  assert.equal(stopped.closed + stopped.aborted, stopped.paths.length);
  assert.equal((await pixels()).street, 0);
  await advance(18000);
  assert.deepEqual(await probe(), stopped);
});

for (const engine of [chromium, webkit]) test(engine.name() + ' keeps the locator above tiles and clear of a panned marker', async t => {
  const { page, canvas, pixels, advance, status } = await streetMap(t, { engine });
  await advance(500);
  assert.equal(await status(), 'Street map active.');
  const first = await pixels();
  assert.ok(first.street > 0);
  assert.ok(first.locator, 'the regional locator must remain visible over the street layer');
  await canvas.press('ArrowLeft');
  await canvas.press('ArrowDown');
  await canvas.press('ArrowDown');
  await advance(600);
  const marker = page.getByRole('button', { name: '2 stops near marker 1' });
  const { x, y } = await marker.evaluate(node => ({ x: parseFloat(node.style.left), y: parseFloat(node.style.top) }));
  assert.ok(Math.abs(first.locator.x - x) < 22 && Math.abs(first.locator.y - y) < 22);
  const moved = await pixels();
  assert.ok(moved.locator);
  assert.ok(Math.abs(moved.locator.x - x) > 86 || Math.abs(moved.locator.y - y) > 66);
  assert.ok(await marker.evaluate(node => {
    const box = node.getBoundingClientRect();
    return document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2) === node;
  }));
  await marker.press('Enter');
  assert.equal(await marker.getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('.map-picked button:focus').count(), 1);
});

test('revoking street detail mid-load clears the first pair and does not expire a fresh opt-in', async t => {
  const { page, advance, pixels, probe, consent, paths, status } = await streetMap(t, { delay: 3000 });
  await advance(3500);
  await page.getByRole('button', { name: 'Turn off street map' }).press('Enter');
  const cancelled = await probe();
  assert.equal(cancelled.closed, 2);
  assert.equal(cancelled.aborted, 2);
  assert.equal(cancelled.active, 0);
  assert.equal((await pixels()).street, 0);
  assert.equal(await consent.isChecked(), false);
  await advance(500);
  assert.deepEqual(await probe(), cancelled);
  await page.getByRole('checkbox', { name: 'Allow street tiles for this map' }).press('Space');
  await page.getByRole('button', { name: 'Load street map' }).press('Enter');
  await advance(20000);
  assert.equal(await status(), 'Street map active.');
  const fresh = await probe();
  assert.deepEqual(fresh.paths.slice(cancelled.paths.length).sort(), paths);
  assert.equal(fresh.aborted, cancelled.aborted);
  assert.equal(fresh.peak, 2);
});

test('a tile redraw during a stationary pointer hold does not restart the batch', async t => {
  const { page, canvas, advance, probe, paths, status } = await streetMap(t, { delay: 3000 });
  await advance(1000);
  const box = await canvas.boundingBox();
  await page.mouse.move(box.x + 50, box.y + 120);
  await page.mouse.down();
  await advance(2700);
  await page.mouse.up();
  await advance(20000);
  const complete = await probe();
  assert.equal(complete.aborted, 0);
  assert.deepEqual(complete.paths.sort(), paths);
  assert.equal(await status(), 'Street map active.');
});
