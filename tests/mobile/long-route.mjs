import assert from 'node:assert/strict';
import test from 'node:test';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, webkit } from 'playwright-core';
import { buildClient } from '../../scripts/build.mjs';
import { pilotCases } from '../../scripts/pilot-fixtures.mjs';
import { toBackup } from '../../src/domain/trips.mjs';
import { workspace } from '../client-fixture.mjs';

for (const engine of [chromium, webkit]) {
  test(engine.name() + ' keeps every leg identifiable after restoring and reopening the phone route', async t => {
    const trip = pilotCases()['long-route'];
    assert.equal(trip?.days[0].visits.length, 16);
    const ids = trip.days[0].visits.map(v => v.visitId);
    const { root, dist } = workspace(t);
    await buildClient(root);
    const browser = await engine.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 360, height: 780 }, hasTouch: true, isMobile: true });
    page.setDefaultTimeout(5500);
    const errors = [];
    page.on('pageerror', err => errors.push(err.name));
    await page.route('**/*', route => {
      if (route.request().url().startsWith('file:')) return route.continue();
      errors.push('Unexpected network request');
      return route.abort();
    });
    await page.goto(pathToFileURL(join(dist, 'index.html')).href);
    await page.locator('#restore-file').setInputFiles({
      name: 'long-route.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(toBackup(trip))),
    });

    for (const reopen of [false, true]) {
      if (reopen) {
        await page.reload();
        await page.getByRole('button', { name: trip.title, exact: true }).tap();
      }
      const jump = page.getByRole('button', { name: 'Map', exact: true });
      await jump.waitFor();
      await jump.tap();
      const map = page.getByRole('img', { name: 'Schematic route in visit order' });
      assert.equal(await jump.getAttribute('aria-controls'), await map.getAttribute('id'));
      assert.ok(await map.evaluate(node => {
        const box = node.getBoundingClientRect();
        const bar = document.querySelector('.sections').getBoundingClientRect();
        return document.activeElement === node && box.top >= bar.bottom && box.bottom <= innerHeight;
      }));
      const pins = page.locator('.agenda svg [data-visit-id]');
      await pins.first().waitFor();
      const list = page.locator('.agenda li[data-visit-id]');
      const order = nodes => nodes.map(n => n.dataset.visitId);
      assert.deepEqual(await pins.evaluateAll(order), ids);
      assert.deepEqual(await list.evaluateAll(order), ids);
      const legs = page.locator('.agenda a[data-leg-id]');
      assert.equal(await legs.count(), 15);
      for (let i = 1; i < 16; i++) {
        const link = legs.nth(i - 1);
        const suffix = 'from Pier ' + i + ' to Pier ' + (i + 1);
        const label = 'Pier ' + i + ' → Pier ' + (i + 1);
        assert.ok(await list.nth(i).getByText(label, { exact: true }).isVisible());
        assert.ok((await link.getAttribute('aria-label'))?.endsWith(suffix), suffix);
        assert.equal(await page.getByRole('link', { name: 'Walking directions ' + suffix, exact: true }).count(), 1);
        const target = new URL(await link.getAttribute('href'));
        assert.equal(target.searchParams.get('origin'), 'Pier ' + i);
        assert.equal(target.searchParams.get('destination'), 'Pier ' + (i + 1));
        assert.equal(target.searchParams.get('travelmode'), 'walking');
        assert.equal(await list.nth(i).locator('a[data-leg-id]').getAttribute('href'), target.href);
      }
      await legs.last().scrollIntoViewIfNeeded();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      assert.deepEqual(errors, []);
    }
  });
}
