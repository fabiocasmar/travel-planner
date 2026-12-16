import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test, { after } from 'node:test';
import { chromium } from 'playwright-core';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { createEmulatorAccess } from '../access.mjs';
import { createCloudTrips, baseOf } from '../plans.mjs';
import { createPrivateFileHandler } from '../files.mjs';
import { createSyncHandler } from '../sync-handler.mjs';
import { addVisit, createTrip } from '../../src/domain/trips.mjs';
import { makeProposal } from '../../src/domain/proposals.mjs';

const projectId = process.env.GCLOUD_PROJECT;
assert.equal(projectId, 'demo-planner-test');
assert.match(process.env.FIRESTORE_EMULATOR_HOST, /^127\.0\.0\.1:\d+$/);
const app = initializeApp({ projectId }, 'device-sync');
const db = getFirestore(app);
after(() => deleteApp(app));
const access = createEmulatorAccess({ app, verifyIdToken: async uid =>
  ({ uid, email_verified: true, firebase: { sign_in_provider: 'password' } }) });
const plans = createCloudTrips(access);

async function fixture(t, { files = false } = {}) {
  let local = createTrip({ title: 'Museum weekend', startDate: '2038-04-01', endDate: '2038-04-02',
    currency: 'EUR', participants: ['Private traveler'] });
  local.selectedScenario = { scenarioId: 'relaxed', revisionId: 'autumn' };
  local = addVisit(local, local.days[0].dayId, { name: 'Lookout', note: 'Private diary', estimateMinor: 200 });
  local = addVisit(local, local.days[0].dayId, { name: 'Gallery', estimateMinor: 0 });
  const { trip } = await plans.migrate('host', local);
  const { tripId } = trip;
  const sessions = new Map();
  for (const uid of ['host', 'partner', 'reader']) {
    sessions.set(uid, { token: uid, tripId });
    if (uid !== 'host') {
      const role = uid === 'reader' ? 'viewer' : 'editor';
      const grant = await access.issueInvitation('host', tripId, { recipientUid: uid, role });
      await access.redeemInvitation(uid, tripId, grant.code);
    }
  }
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const who = request => request.headers.cookie?.slice('session='.length);
  const handler = createSyncHandler({
    access, origin, session: request => sessions.get(who(request)),
    signOut: request => sessions.delete(who(request)),
    extensions: { privateFiles: createPrivateFileHandler({ enabled: files, access }), active: ({ tripId }) => ({ tripId }) },
  });
  server.on('request', handler);
  let browser;
  t.after(async () => {
    await browser?.close();
    server.closeAllConnections();
    server.close();
  });
  const post = (uid, body, source = origin) => fetch(origin + '/shared/api', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: source, Cookie: 'session=' + uid },
    body: JSON.stringify(body),
  });
  const phone = async uid => {
    browser ??= await chromium.launch();
    const context = await browser.newContext({ viewport: { width: 360, height: 800 }, hasTouch: true });
    await context.addCookies([{ name: 'session', value: uid, httpOnly: true, sameSite: 'Strict', url: origin }]);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.name));
    page.on('request', request => { if (new URL(request.url()).origin !== origin) errors.push('External request'); });
    t.after(() => assert.deepEqual(errors, []));
    page.setDefaultTimeout(7500);
    await page.goto(origin + '/shared/', { waitUntil: 'domcontentloaded' });
    await page.getByRole('heading', { name: trip.title }).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const tap = name => page.getByRole('button', { name, exact: true }).tap();
    const text = name => page.getByText(name, { exact: true }).first().waitFor();
    const fill = (name, value) => page.getByLabel(name, { exact: true }).fill(value);
    const proposal = makeProposal(trip, [{
      type: 'moveVisit', visitId: trip.days[0].visits[0].visitId, dayId: trip.days[1].dayId,
    }], 'move-lookout');
    const review = async (stale = false) => {
      await page.getByLabel('Review proposal file').setInputFiles({
        name: 'proposal.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(proposal)),
      });
      await page.getByRole('button', { name: stale ? 'Recompute proposal' : 'Approve move' }).waitFor();
    };
    return { context, page, tap, fill, text, review };
  };
  return { origin, trip, post, phone, sessions };
}

test('the shared handler binds a verified session to one trip and rejects cross-origin and viewer writes', async t => {
  const { origin, trip, post } = await fixture(t);
  const load = { action: 'load' };
  assert.equal((await post('host', load, 'https://other.invalid')).status, 403);
  assert.equal((await post('unknown', load)).status, 401);
  assert.equal((await post('unknown', { action: 'signOut' })).status, 401);
  const response = await post('reader', load);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('cache-control'), /no-store/);
  assert.equal(response.headers.has('access-control-allow-origin'), false);
  const snapshot = await response.json();
  const { scope } = snapshot;
  assert.equal(snapshot.role, 'viewer');
  assert.deepEqual(snapshot.trip.selectedScenario, trip.selectedScenario);
  assert.doesNotMatch(JSON.stringify(snapshot), /Private traveler|Private diary|providerReference|proposalUndo|token/);
  const proposal = makeProposal(trip, [{
    type: 'moveVisit', visitId: trip.days[0].visits[0].visitId, dayId: trip.days[1].dayId,
  }], 'viewer-test');
  const preview = await plans.preview('host', trip.tripId, proposal);
  const approve = { key: 'viewer', base: baseOf(trip), operation: { type: 'approve', preview } };
  assert.equal((await post('reader', { scope, action: 'preview', input: proposal })).status, 403);
  assert.equal((await post('reader', { scope, action: 'apply', input: approve })).status, 403);
  assert.equal((await post('host', { scope, action: 'apply', input: approve })).status, 403);
  assert.equal((await post('host', { scope, action: 'signOut' })).status, 403);
  assert.equal((await post('host', load)).status, 200);
  assert.equal((await post('reader', { scope, action: 'extension', input: { name: 'active', input: {} } })).status, 200);
  await access.revoke('host', trip.tripId, 'reader');
  assert.equal((await post('reader', { scope, action: 'extension', input: { name: 'active', input: {} } })).status, 403);
  assert.deepEqual((await plans.load('host', trip.tripId)).trip, trip);
  assert.equal((await fetch(origin + '/shared/access.mjs')).status, 404);
});

test('two phones update live, keep a conflicting draft, signal stale facts and commit just one reviewed move', async t => {
  const { trip, phone } = await fixture(t);
  const a = await phone('host'), b = await phone('partner');
  const versionCount = async () => (await db.collection('trips').doc(trip.tripId).collection('versions').get()).size;
  for (const device of [a, b]) {
    await device.text('Scenario relaxed · autumn');
    await device.text('Revision 1');
    await device.tap('Rename Lookout');
  }
  await b.fill('Activity name', 'My draft');
  await a.fill('Activity name', 'East lookout');
  await a.tap('Save activity');
  await b.text('East lookout');
  await b.text('Route changed');
  assert.equal(await b.page.getByLabel('Activity name').inputValue(), 'My draft');
  assert.ok(await b.page.getByRole('button', { name: 'Save activity' }).isDisabled());
  await b.tap('Compare with latest');
  await b.tap('Save activity');
  await a.text('My draft');
  await a.tap('Move My draft');
  await b.tap('Move My draft');
  await a.tap('Review move');
  await b.tap('Review move');
  await b.page.getByRole('button', { name: 'Approve move' }).waitFor();
  await a.tap('Cancel draft');
  await a.tap('Complete Gallery');
  await a.tap('Confirm visit');
  await b.text('Visit record changed');
  assert.ok(await b.page.getByRole('button', { name: 'Approve move' }).isDisabled());
  await b.tap('Recompute proposal');
  await a.tap('Move My draft');
  await a.tap('Review move');
  const devices = [a, b];
  const prior = await versionCount();
  // A faster tap can commit and disable the other button before its request
  // starts. Hold only approvals until both real clients submit the same base.
  const ready = Promise.withResolvers();
  const bases = [];
  function approval(request) {
    if (!request.url().endsWith('/shared/api') || request.method() !== 'POST') return false;
    const { action, input } = request.postDataJSON();
    return action === 'apply' && input.operation.type === 'approve';
  }
  for (const { page } of devices) {
    await page.getByRole('button', { name: 'Approve move', disabled: false }).waitFor();
    await page.route('**/shared/api', async route => {
      if (approval(route.request())) {
        bases.push(route.request().postDataJSON().input.base);
        if (bases.length === 2) ready.resolve();
        await ready.promise;
      }
      await route.continue();
    });
  }
  const [responses] = await Promise.all([
    Promise.all(devices.map(({ page }) => page.waitForResponse(res => approval(res.request())))),
    Promise.all([a.tap('Approve move'), b.tap('Approve move')]),
  ]);
  assert.deepEqual(bases.map(base => base.revision), [4, 4]);
  assert.deepEqual(bases[0], bases[1]);
  assert.deepEqual(responses.map(res => res.status()).sort(), [200, 409]);
  for (const device of [a, b]) await device.text('Revision 5');
  assert.equal(await versionCount(), prior + 1);
  const { trip: saved } = await plans.load('host', trip.tripId);
  assert.deepEqual(saved.days[1].visits.map(v => v.name), ['My draft']);
  assert.equal(saved.visitFacts.length, 1);
});

test('the same proposal goes stale on both devices and undo keeps newer facts until a later edit', async t => {
  const { trip, phone } = await fixture(t);
  const a = await phone('host'), b = await phone('partner');
  await a.review();
  await b.review();
  await a.tap('Approve move');
  await b.text('Revision 2');
  assert.ok(await b.page.getByRole('button', { name: 'Approve move' }).isDisabled());
  await b.tap('Cancel draft');
  await b.tap('Complete Gallery');
  await b.tap('Confirm visit');
  await a.text('Visit record changed');
  await a.tap('Undo approved change');
  await a.tap('Confirm undo');
  for (const device of [a, b]) {
    await device.text('Revision 4');
    await device.text('Gallery · visited 2038-04-01');
  }
  const { trip: restored } = await plans.load('host', trip.tripId);
  assert.deepEqual(restored.days, trip.days);
  assert.equal(restored.visitFacts.length, 1);
  await a.tap('Move Lookout');
  await a.tap('Review move');
  await a.tap('Approve move');
  await b.text('Revision 5');
  await a.tap('Undo approved change');
  await b.tap('Rename Lookout');
  await b.fill('Activity name', 'Skyline');
  await b.tap('Save activity');
  await a.text('Revision 6');
  assert.ok(await a.page.getByRole('button', { name: 'Confirm undo' }).isDisabled());
  assert.equal(await a.page.getByRole('button', { name: 'Undo approved change' }).count(), 0);
  await a.tap('Cancel draft');
  await a.tap('Sign out');
  await a.text('Signed out');
  assert.doesNotMatch(await a.page.locator('body').innerText(), /Skyline|Museum weekend/);
});

test('a lost response stays pending and reconnect reuses the original expense request exactly once', async t => {
  const { phone, trip } = await fixture(t);
  const editor = await phone('host'), reader = await phone('reader');
  assert.equal(await reader.page.getByRole('button', { name: /Rename|Move|Approve/ }).count(), 0);
  const attempts = [];
  await editor.page.route('**/shared/api', async route => {
    const data = route.request().postDataJSON();
    if (data.action === 'apply') {
      attempts.push(data.input);
      if (attempts.length === 1) {
        await route.fetch();
        await editor.context.setOffline(true);
        await route.abort();
        return;
      }
    }
    await route.continue();
  });
  await editor.tap('Add expense for day 1');
  await editor.fill('Description', 'Tickets');
  await editor.fill('Amount', '4.25');
  await editor.tap('Save expense');
  await editor.text('Pending · waiting for confirmation');
  await reader.text('Tickets');
  await editor.context.setOffline(false);
  await editor.text('Revision 2');
  await editor.text('Confirmed');
  assert.deepEqual(attempts, [attempts[0], attempts[0]]);
  const { trip: saved } = await plans.load('host', trip.tripId);
  assert.deepEqual(saved.expenses.map(e => e.amountMinor), [425]);
  await access.revoke('host', trip.tripId, 'reader');
  await reader.text('Access ended');
  assert.doesNotMatch(await reader.page.locator('body').innerText(), /Tickets|Museum weekend/);
});

test('reopening an outdated proposal requires a fresh review, and a lost offline edit is never reported saved', async t => {
  const { trip, phone } = await fixture(t);
  const a = await phone('host'), b = await phone('partner');
  await a.tap('Rename Lookout');
  await a.fill('Activity name', 'Observatory');
  await a.tap('Save activity');
  await b.text('Observatory');
  await b.page.reload({ waitUntil: 'domcontentloaded' });
  await b.text('Observatory');
  await b.review(true);
  await b.tap('Recompute proposal');
  await b.page.getByRole('button', { name: 'Approve move', disabled: false }).waitFor();
  assert.match(await b.page.locator('#draft').innerText(), /Observatory/);
  await b.tap('Cancel draft');
  await b.tap('Rename Observatory');
  await b.fill('Activity name', 'Phone draft');
  await b.context.setOffline(true);
  await b.tap('Save activity');
  await b.text('Pending · waiting for confirmation');
  await a.tap('Rename Observatory');
  await a.fill('Activity name', 'New plan');
  await a.tap('Save activity');
  await a.text('New plan');
  await b.context.setOffline(false);
  await b.text('New plan');
  await b.text('Conflict · draft not saved');
  assert.equal(await b.page.getByLabel('Activity name').inputValue(), 'Phone draft');
  assert.ok(await b.page.getByRole('button', { name: 'Save activity' }).isDisabled());
  assert.equal((await plans.load('partner', trip.tripId)).trip.days[0].visits[0].name, 'New plan');
  await b.tap('Cancel draft');
  await b.text('Confirmed');
  assert.deepEqual(await b.page.evaluate(async () => [
    localStorage.length, sessionStorage.length, (await indexedDB.databases()).length,
  ]), [0, 0, 0]);
});

test('a host enables a private panel without putting its contents on a second device', async t => {
  const baseline = await fixture(t);
  const plain = await baseline.phone('host');
  assert.equal(await plain.page.getByRole('button', { name: 'My private files' }).count(), 0);
  const { phone } = await fixture(t, { files: true });
  const a = await phone('host');
  await a.tap('My private files');
  await a.page.getByLabel('Private attachment').setInputFiles({
    name: 'sample.txt', mimeType: 'text/plain', buffer: Buffer.from('Fictional ticket'),
  });
  await a.tap('Save private file');
  await a.page.getByRole('button', { name: 'Download file' }).waitFor();
  const b = await phone('partner');
  await b.tap('My private files');
  await b.tap('List my files');
  await b.text('No active files.');
  await a.tap('Sign out');
  await a.text('Signed out');
  assert.equal(await a.page.getByRole('button', { name: 'Download file' }).count(), 0);
});

test('opt in to one day, restart without a network, replay one completion and clear on sign out', async t => {
  const { phone, origin, trip } = await fixture(t, { files: true });
  const a = await phone('host');
  await a.page.getByText('Offline access', { exact: true }).click();
  await a.tap('Save day offline');
  await a.page.getByText(/Saved day · Revision 1.*min ago/).waitFor();
  await a.page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  const shell = await a.page.evaluate(async () => {
    const cache = await caches.open('travel-planner-shared-shell-v1');
    return (await cache.keys()).map(r => new URL(r.url).pathname);
  });
  assert.equal(shell.length, 7);
  assert.ok(!shell.some(file => /api|private|files/.test(file)));
  await a.context.setOffline(true);
  await a.page.close();
  const reopen = async () => {
    const page = await a.context.newPage();
    page.setDefaultTimeout(6500);
    await page.goto(origin + '/shared/');
    await page.getByText(/Saved day · Revision 1.*min ago/).waitFor();
    return page;
  };
  let page = await reopen();
  assert.equal(await page.getByRole('heading', { name: /Day 2/ }).count(), 0);
  assert.equal(await page.getByRole('button', { name: 'My private files' }).count(), 0);
  assert.equal(await page.getByRole('button', { name: 'Add expense for day 1' }).count(), 0);
  const click = name => page.getByRole('button', { name, exact: true }).click();
  await click('Complete Lookout');
  await click('Confirm visit');
  await page.getByText('Pending · waiting for confirmation', { exact: true }).waitFor();
  await page.close();
  page = await reopen();
  await a.context.setOffline(false);
  await page.getByText(/Lookout · visited/).waitFor();
  await page.getByText(/Saved day · Revision 2/).waitFor();
  assert.equal((await plans.load('host', trip.tripId)).trip.visitFacts.length, 1);
  await click('Sign out');
  await page.getByText('Signed out', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => localStorage.length), 0);
  assert.doesNotMatch(await page.locator('body').innerText(), /Museum weekend|Lookout/);
});

test('an online denial clears a previously selected day instead of opening stale personal data', async t => {
  const { phone, trip } = await fixture(t);
  const a = await phone('partner');
  assert.equal(await a.page.evaluate(() => localStorage.length), 0);
  await a.page.getByText('Offline access', { exact: true }).click();
  await a.tap('Save day offline');
  await a.page.getByText(/Saved day · Revision 1/).waitFor();
  await a.page.close();
  await access.revoke('host', trip.tripId, 'partner');
  const page = await a.context.newPage();
  page.setDefaultTimeout(6000);
  await page.goto((new URL('/shared/', a.page.url())).href);
  await page.getByText('Access ended', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => localStorage.length), 0);
  assert.doesNotMatch(await page.locator('body').innerText(), /Museum weekend|Lookout/);
});

test('a rejected completion after an offline restart remains a draft for review', async t => {
  const { phone, origin, trip } = await fixture(t);
  const a = await phone('partner');
  await a.page.getByText('Offline access', { exact: true }).click();
  await a.tap('Save day offline');
  await a.page.getByText(/Saved day · Revision 1/).waitFor();
  await a.context.setOffline(true);
  await a.tap('Complete Lookout');
  await a.tap('Confirm visit');
  await a.text('Pending · waiting for confirmation');
  await a.page.close();
  await plans.apply('host', trip.tripId, { key: 'basis', base: baseOf(trip),
    operation: { type: 'add', dayId: trip.days[0].dayId, visit: { name: 'Extra stop' } } });
  await a.context.setOffline(false);
  const page = await a.context.newPage();
  page.setDefaultTimeout(6000);
  await page.goto(origin + '/shared/');
  await page.getByText('Conflict · draft not saved', { exact: true }).waitFor();
  assert.equal(await page.getByLabel('Actual date').inputValue(), trip.days[0].date);
  assert.equal(await page.getByRole('button', { name: 'Confirm visit' }).isDisabled(), true);
  assert.equal((await plans.load('host', trip.tripId)).trip.visitFacts?.length ?? 0, 0);
});

test('a new invitation cannot revive an old client scope even for the same role', async t => {
  const { post, trip } = await fixture(t);
  const original = await (await post('partner', { action: 'load' })).json();
  await access.revoke('host', trip.tripId, 'partner');
  const grant = await access.issueInvitation('host', trip.tripId, { recipientUid: 'partner', role: 'editor' });
  await access.redeemInvitation('partner', trip.tripId, grant.code);
  const renewed = await (await post('partner', { action: 'load' })).json();
  assert.notEqual(renewed.scope, original.scope);
  const input = { key: 'prior', base: baseOf(trip), operation: { type: 'complete',
    visitId: trip.days[0].visits[0].visitId, actualDate: trip.startDate } };
  assert.equal((await post('partner', { action: 'apply', scope: original.scope, input })).status, 403);
  await assert.rejects(plans.apply('partner', trip.tripId, input, original.scope), /access denied/i);
});

test('a browser storage failure never interrupts the server write', async t => {
  const { phone } = await fixture(t);
  const a = await phone('host');
  await a.page.getByText('Offline access', { exact: true }).click();
  await a.tap('Save day offline');
  await a.page.getByText(/Saved day · Revision 1/).waitFor();
  await a.page.evaluate(() => {
    Storage.prototype.setItem = () => { throw new DOMException('Full', 'QuotaExceededError'); };
  });
  await a.tap('Complete Lookout');
  await a.tap('Confirm visit');
  await a.page.getByText(/Lookout · visited/).waitFor();
  await a.page.getByText(/Offline storage unavailable/).waitFor();
});
