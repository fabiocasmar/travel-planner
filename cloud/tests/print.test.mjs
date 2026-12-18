import assert from 'node:assert/strict';
import test from 'node:test';
import { webkit } from 'playwright-core';
import { owner } from '../../src/i18n/owner.mjs';
import { shared } from '../../src/i18n/shared.mjs';
import { planner } from '../../src/i18n/planner.mjs';
import { addVisit } from '../../src/domain/trips.mjs';
import { origin, setup } from './helpers/owner-page.mjs';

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

test('owner print refuses a submission in the same turn as an access restriction', async t => {
  const { page, url, click, button, errors } = await setup(t);
  await page.goto(url);
  await click('Print itinerary');
  await page.getByLabel('Trip title').check();
  const attempts = await button('Print or save PDF').evaluate(submit => {
    let calls = 0;
    window.open = () => { calls++; return null; };
    document.querySelector('main').classList.add('access-restricted');
    submit.click();
    window.dispatchEvent(new Event('beforeprint'));
    return calls;
  });
  assert.equal(attempts, 0);
  assert.equal(await page.locator('dialog.itinerary-preview').count(), 0);
  assert.equal(await page.locator('body').getAttribute('data-print-hint'),
    'Open a trip with at least one day to print an itinerary.');
  assert.deepEqual(errors, []);
});

for (const status of [401, 403]) {
  test('owner print closes both windows on a foreground ' + status + ' and preserves recovery', async t => {
    const { page, url, click, button, errors, writes, trip, db } = await setup(t);
    await db.saveTrip(addVisit(trip, trip.days[0].dayId, {
      name: 'Owner activity', location: 'Personal address',
    }), trip.revision);
    await page.goto(url);
    await button('Print itinerary').waitFor();
    if (status === 401) await page.locator('#language').selectOption('es');
    const label = name => status === 401 ? planner[name] : name;
    await click(label('Print itinerary'));
    await page.getByLabel(label('Addresses and time zones')).check();
    await page.evaluate(() => {
      const create = window.open;
      window.open = (...args) => {
        const child = create(...args);
        child.print = () => {};
        return child;
      };
    });
    const [output] = await Promise.all([page.waitForEvent('popup'), click(label('Print or save PDF'))]);
    assert.match(await output.content(), /Personal address/);
    await page.route('**/planner/api', route => route.request().postDataJSON().action === 'load'
      ? route.fulfill({ status }) : route.fallback());
    await page.bringToFront();
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.locator('main.access-restricted').waitFor();
    await page.locator('dialog.itinerary-preview').waitFor({ state: 'detached' });
    if (!output.isClosed()) await output.waitForEvent('close');
    assert.doesNotMatch(await page.locator('body').innerText(), /Personal address|Owner activity|Harbor/);
    if (status === 401) {
      await page.getByText(shared['Your session expired. Sign in again.']).waitFor();
      await click(owner['Sign in again']);
      await page.waitForURL(origin + '/#trip=' + trip.tripId);
    } else {
      await page.unroute('**/planner/api');
      await click('Check again');
      await click('Print itinerary');
      assert.equal(await page.getByLabel('Addresses and time zones').isChecked(), false);
      assert.doesNotMatch(await page.locator('.itinerary-paper').innerText(), /Personal address/);
    }
    assert.equal(writes().length, 0);
    assert.deepEqual(errors, []);
  });
}
