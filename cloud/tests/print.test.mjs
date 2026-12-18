import assert from 'node:assert/strict';
import test from 'node:test';
import { webkit } from 'playwright-core';
import { planner } from '../../src/i18n/planner.mjs';
import { addVisit } from '../../src/domain/trips.mjs';
import { setup } from './helpers/owner-page.mjs';

for (const engine of [undefined, webkit]) {
  test('hosted print stays local and recovers from blocked windows on ' + (engine?.name() ?? 'chromium'), async t => {
    const { page, trip, db, url, writes, errors } = await setup(t, { engine, hasTouch: true });
    await db.saveTrip(addVisit(trip, trip.days[0].dayId, {
      name: 'Café', time: '07:05', location: 'Personal address', note: 'Private diary',
    }), trip.revision);
    await page.setViewportSize({ width: 320, height: 680 });
    await page.goto(url);
    await page.getByRole('button', { name: 'Edit trip' }).waitFor();
    await page.locator('#language').selectOption('es');
    const calls = [];
    page.on('request', request => calls.push(request.method()));
    const open = page.getByRole('button', { name: planner['Print itinerary'] });
    await open.tap();
    const dialog = page.getByRole('dialog', { name: planner['Print preview'] });
    const paper = dialog.locator('.itinerary-paper');
    assert.match(await paper.innerText(), /Café/);
    assert.doesNotMatch(await paper.innerText(), /Harbor|Personal|Private/);
    await dialog.getByLabel(planner['Addresses and time zones']).check();
    assert.match(await paper.innerText(), /Personal address/);
    assert.equal(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth), true);
    await page.evaluate(() => { window.open = () => null; });
    await dialog.getByRole('button', { name: planner['Print or save PDF'] }).tap();
    assert.ok(await dialog.getByRole('alert').isVisible());
    assert.ok(await dialog.getByLabel(planner['Addresses and time zones']).isChecked());
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    await open.tap();
    assert.doesNotMatch(await paper.innerText(), /Personal|Private/);
    assert.deepEqual(calls, []);
    assert.equal(writes().length, 0);
    assert.deepEqual(errors, []);
  });
}
