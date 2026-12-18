import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { buildClient } from '../../../scripts/build.mjs';
import { createTrip } from '../../../src/domain/trips.mjs';
import { createMemoryTripStorage } from '../../../src/storage/trips.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
export const origin = 'https://planner.example.test';
export const home = origin + '/planner/';
const assets = await buildClient(root, { hosted: true });

export async function setup(t, { engine = chromium, hasTouch = false } = {}) {
  const browser = await engine.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ hasTouch, viewport: { width: 360, height: 780 } });
  const page = await context.newPage();
  page.setDefaultTimeout(4000);
  const errors = [], requests = [], messages = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => messages.push(message.text()));
  const db = createMemoryTripStorage();
  const trip = await db.saveTrip(createTrip({ title: 'Harbor', currency: 'EUR', participants: ['One', 'Two'],
    startDate: '2030-09-09', endDate: '2030-09-10' }));
  const control = { draftKey: randomBytes(32).toString('base64'), draftScope: randomBytes(32).toString('base64') };
  const url = home + '#trip=' + trip.tripId;
  await page.context().route('**/*', async route => {
    const req = route.request(), target = new URL(req.url());
    assert.equal(target.origin, origin);
    if (target.pathname === '/') return route.fulfill({ body: 'Sign in' });
    if (target.pathname === '/logout') return control.logoutFailed ? route.abort() : route.fulfill({ status: 204 });
    if (req.method() === 'GET') {
      const name = target.pathname.slice('/planner/'.length) || 'index.html';
      const types = { js: 'text/javascript', html: 'text/html', css: 'text/css', svg: 'image/svg+xml' };
      return route.fulfill({ contentType: types[name.split('.').at(-1)], body: assets.get(name) });
    }
    assert.equal(target.pathname, '/planner/api');
    const body = req.postDataJSON();
    requests.push(body);
    switch (body.action) {
      case 'private': return route.fulfill({ json: { entries: control.entries ?? [], draftKey: control.draftKey,
        draftScope: control.draftScope } });
      case 'putPrivate':
        await control.holdPreferences;
        return route.fulfill({ json: { key: body.key, value: body.value, revision: 'saved' } });
      case 'list': return route.fulfill({ json: { trips: await db.listTrips(), pilotTripId: trip.tripId } });
      case 'load':
        if (control.denied) return route.fulfill({ status: 403 });
        if (control.interrupt) return route.abort();
        return route.fulfill({ json: { trip: control.other ?? await db.loadTrip(body.tripId) } });
      case 'save': {
        if (control.expired) return route.fulfill({ status: 401 });
        if (control.offline) return route.abort();
        let saved;
        try { saved = await db.saveTrip(body.trip, body.expectedRevision); }
        catch { return route.fulfill({ status: 409 }); }
        if (control.lostAck) return route.abort();
        return route.fulfill({ json: { trip: saved } });
      }
      default: throw new Error('Unexpected planner action');
    }
  });
  const button = name => page.getByRole('button', { name, exact: true });
  const click = name => button(name).click();
  const field = name => ['Trip day', 'Split', 'Paid by'].includes(name)
    ? page.getByRole('combobox', { name, exact: true }) : page.getByLabel(name, { exact: true });
  const saved = () => page.getByText(/Draft saved in this tab/).waitFor();
  const storage = () => page.evaluate(() => JSON.stringify([localStorage, sessionStorage]));
  const clear = async () => assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0);
  const writes = () => requests.filter(body => body.action === 'save');
  return { page, db, trip, url, control, button, click, field, saved, storage, clear, requests, writes, messages, errors };
}
