import assert from 'node:assert/strict';
import { threePayments } from '../../tests/settlement-fixture.mjs';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test, { after } from 'node:test';
import { chromium, webkit } from 'playwright-core';
import { shared } from '../../src/i18n/shared.mjs';
import { fits, focused, keyboardTarget, scale, treeNode, visibleFocus } from '../../tests/accessibility.mjs';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { createEmulatorAccess } from '../access.mjs';
import { createCloudTrips, baseOf, previewGuest } from '../plans.mjs';
import { createLibrary } from '../library.mjs';
import { createPrivateFileHandler } from '../files.mjs';
import { createSyncHandler } from '../sync-handler.mjs';
import { addExpense, addVisit, createTrip, endDateFor, updateTrip } from '../../src/domain/trips.mjs';
import { configureRoute } from '../../src/domain/routes.mjs';
import { saveReservation } from '../../src/domain/reservations.mjs';
import { moveVisit } from '../../src/domain/visits.mjs';
import { makeProposal } from '../../src/domain/proposals.mjs';
import { pilotCases } from '../../scripts/pilot-fixtures.mjs';

const projectId = process.env.GCLOUD_PROJECT;
assert.equal(projectId, 'demo-planner-test');
assert.match(process.env.FIRESTORE_EMULATOR_HOST, /^127\.0\.0\.1:\d+$/);
const app = initializeApp({ projectId }, 'device-sync');
const db = getFirestore(app);
after(() => deleteApp(app));
const verifyIdToken = async uid => ({ uid, email_verified: true, firebase: { sign_in_provider: 'password' } });
const access = createEmulatorAccess({ app, verifyIdToken });
const plans = createCloudTrips(access);

function museumWeekend() {
  let local = createTrip({ title: 'Museum weekend', startDate: '2038-04-01', endDate: '2038-04-02',
    currency: 'EUR', participants: [['Private traveler', 'example.invalid'].join('@')] });
  local.selectedScenario = { scenarioId: 'relaxed', revisionId: 'autumn' };
  local = addVisit(local, local.days[0].dayId, { name: 'Lookout', note: 'Private diary', estimateMinor: 200 });
  return addVisit(local, local.days[0].dayId, { name: 'Gallery', estimateMinor: 0 });
}

function dinnerTrip() {
  const { dinner } = pilotCases();
  dinner.participants[0].name = ['Private traveler', 'example.invalid'].join('@');
  dinner.reservations[0].providerReference = 'Not a shared reference';
  dinner.days[0].visits[1].note = 'Private diary';
  return dinner;
}

async function fixture(t, { files = false, invitations, remoteMcp, local = museumWeekend(), apiReachable } = {}) {
  const { trip } = await plans.migrate('host', local);
  const { tripId } = trip;
  const sessions = new Map();
  for (const uid of ['host', 'partner', 'reader']) {
    sessions.set(uid, { token: uid, tripId });
    if (uid !== 'host') {
      const role = uid === 'reader' ? 'viewer' : 'editor';
      const grant = await access.issueInvitation('host', tripId, { recipientUid: uid, role,
        permissions: { spending: true, reservations: true, spendingVersion: 2 } });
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
    extensions: { invitations, remoteMcp, privateFiles: createPrivateFileHandler({ enabled: files, access }),
      active: ({ tripId }) => ({ tripId }) },
  });
  server.on('request', (request, response) => {
    if (request.url === '/shared/api' && apiReachable?.() === false) return request.socket.destroy();
    return handler(request, response);
  });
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
  const phone = async (uid, isolatedBrowser, width = 360) => {
    const engine = isolatedBrowser ?? (browser ??= await chromium.launch());
    const context = await engine.newContext({ viewport: { width, height: 800 }, hasTouch: true });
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
    // A lost notification is recovered by the 15-second authorization
    // heartbeat. Only cross-session revision waits need a full heartbeat.
    const text = name => page.getByText(name, { exact: true }).first().waitFor(
      /^Revision \d+$/.test(name) ? { timeout: 20000 } : {},
    );
    const fill = (name, value) => page.getByLabel(name, { exact: true }).fill(value);
    const proposal = makeProposal(trip, [{
      type: 'moveVisit', visitId: trip.days[0].visits[0].visitId, dayId: (trip.days[1] ?? trip.days[0]).dayId,
    }], 'move-lookout');
    const review = async (stale = false, source = proposal) => {
      await page.getByLabel('Review proposal file').setInputFiles({
        name: 'proposal.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(source)),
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

async function savePayment({ page, tap }) {
  await page.getByRole('combobox', { name: 'Paid by' }).selectOption({ index: 1 });
  await tap('Review expense');
  await tap('Save expense');
}

async function approveTogether(a, b, label, type) {
  const devices = [a, b];
  // A faster tap can commit and disable the other button before its request
  // starts. Hold only approvals until both real clients submit the same base.
  const ready = Promise.withResolvers();
  const bases = [];
  function approval(request) {
    if (!request.url().endsWith('/shared/api') || request.method() !== 'POST') return false;
    const { action, input } = request.postDataJSON();
    return action === 'apply' && input.operation.type === type;
  }
  for (const { page } of devices) {
    await page.getByRole('button', { name: label, disabled: false }).waitFor();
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
    Promise.all([a.tap(label), b.tap(label)]),
  ]);
  return { bases, responses };
}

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
  await b.text('Revision 2');
  await b.text('East lookout');
  await b.text('Route changed');
  assert.equal(await b.page.getByLabel('Activity name').inputValue(), 'My draft');
  assert.ok(await b.page.getByRole('button', { name: 'Save activity' }).isDisabled());
  await b.tap('Compare with latest');
  await b.tap('Save activity');
  await a.text('Revision 3');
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
  const prior = await versionCount();
  const { bases, responses } = await approveTogether(a, b, 'Approve move', 'approve');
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
  const { trip, phone, post } = await fixture(t);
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
  const original = await (await post('host', { action: 'load' })).json();
  await b.tap('Rename Lookout');
  await b.fill('Activity name', 'Skyline');
  await b.tap('Save activity');
  await a.text('Revision 6');
  assert.ok(await a.page.getByRole('button', { name: 'Confirm undo' }).isDisabled());
  assert.equal(await a.page.getByRole('button', { name: 'Review latest records' }).count(), 0);
  const stale = await post('host', { action: 'apply', scope: original.scope,
    input: { key: 'stale-undo', base: baseOf(original.trip), operation: { type: 'undo' } } });
  assert.equal(stale.status, 409);
  const latest = (await plans.load('host', trip.tripId)).trip;
  assert.equal(latest.revision, 6);
  assert.equal(latest.days[1].visits[0].name, 'Skyline');
  await a.tap('Cancel draft');
  await a.page.getByRole('button', { name: 'Undo last edit' }).waitFor();
  assert.equal(await a.page.getByRole('button', { name: 'Undo approved change' }).count(), 0);
  await a.tap('Sign out');
  await a.text('Signed out');
  assert.doesNotMatch(await a.page.locator('body').innerText(), /Skyline|Museum weekend/);
});

test('an open undo can be reviewed after a companion completes the moved stop and pays', async t => {
  const { trip, phone } = await fixture(t);
  const a = await phone('host'), b = await phone('partner');
  await a.review();
  await a.tap('Approve move');
  await b.text('Revision 2');
  await a.tap('Undo approved change');
  const confirm = a.page.getByRole('button', { name: 'Confirm undo' });
  const review = a.page.getByRole('button', { name: 'Review latest records' });
  await b.tap('Complete Lookout');
  await b.tap('Confirm visit');
  await a.text('Revision 3');
  assert.ok(await confirm.isDisabled());
  assert.equal(await review.count(), 1);
  assert.match(await a.page.locator('#draft').innerText(), /Visits to keep · 1 · Payments to keep · 0/);
  await review.tap();
  assert.ok(await confirm.isEnabled());
  assert.equal((await plans.load('host', trip.tripId)).trip.revision, 3);

  await b.tap('Add expense for day 2');
  await b.fill('Description', 'Ferry');
  await b.fill('Amount', '12');
  await savePayment(b);
  await a.text('Revision 4');
  assert.ok(await confirm.isDisabled());
  assert.match(await a.page.locator('#draft').innerText(), /Visits to keep · 1 · Payments to keep · 1/);
  await review.tap();
  await confirm.tap();
  for (const device of [a, b]) {
    await device.text('Revision 5');
    await device.page.reload({ waitUntil: 'domcontentloaded' });
    await device.text('Revision 5');
    const days = device.page.locator('#plan section');
    await days.first().getByText('Lookout · visited 2038-04-02', { exact: true }).waitFor();
    await days.nth(1).getByText('Ferry', { exact: true }).waitFor();
    assert.equal(await days.nth(1).locator('article').count(), 0);
  }
  const saved = (await plans.load('host', trip.tripId)).trip;
  assert.deepEqual(saved.days, trip.days);
  assert.deepEqual(saved.visitFacts.map(f => [f.visitId, f.actualDate]), [[trip.days[0].visits[0].visitId, trip.days[1].date]]);
  assert.deepEqual(saved.expenses.map(e => [e.dayId, e.amountMinor]), [[trip.days[1].dayId, 1200]]);
});

test('a second approved move cannot replace the target of an open undo', async t => {
  const { phone } = await fixture(t);
  const a = await phone('host'), b = await phone('partner');
  await a.review();
  await a.tap('Approve move');
  await b.text('Revision 2');
  await a.tap('Undo approved change');
  await b.tap('Move Gallery');
  await b.tap('Review move');
  await b.tap('Approve move');
  await a.text('Revision 3');
  assert.ok(await a.page.getByRole('button', { name: 'Confirm undo' }).isDisabled());
  assert.equal(await a.page.getByRole('button', { name: 'Review latest records' }).count(), 0);
  await a.tap('Cancel draft');
  await a.tap('Undo approved change');
  await a.tap('Confirm undo');
  await b.text('Revision 4');
  const days = b.page.locator('#plan section');
  assert.deepEqual(await days.first().locator('article strong').allTextContents(), ['Gallery']);
  assert.deepEqual(await days.nth(1).locator('article strong').allTextContents(), ['Lookout']);
});

async function indexedMove(t, offset, index) {
  const local = museumWeekend();
  const { trip, phone } = await fixture(t, { local: addVisit(local, local.days[1].dayId, { name: 'Pier' }) });
  const a = await phone('host'), b = await phone('partner');
  const proposal = makeProposal(trip, [{
    type: 'moveVisit', visitId: trip.days[0].visits[0].visitId, dayId: trip.days[offset].dayId, index,
  }], 'positioned-lookout');
  await a.review(false, proposal);
  return { a, b, trip, proposal };
}

test('after another visit is confirmed a cross-day proposal keeps its first position', async t => {
  const { a, b, trip } = await indexedMove(t, 1, 0);
  await b.tap('Complete Gallery');
  await b.tap('Confirm visit');
  await a.text('Visit record changed');
  await a.tap('Recompute proposal');
  await a.page.getByRole('button', { name: 'Approve move', disabled: false }).waitFor();
  assert.match(await a.page.locator('#draft').innerText(), /Pier → Lookout → Pier/);
  await a.tap('Approve move');
  for (const device of [a, b]) {
    await device.text('Revision 3');
    const second = device.page.locator('#plan section').nth(1);
    assert.deepEqual(await second.locator('article strong').allTextContents(), ['Lookout', 'Pier']);
  }
  const saved = await plans.load('host', trip.tripId);
  assert.equal(saved.trip.visitFacts[0].visitId, trip.days[0].visits[1].visitId);
});

test('reopening a same-day reorder compares the actual position, even after a rename', async t => {
  const { a, b, proposal } = await indexedMove(t, 0, 1);
  await b.tap('Rename Gallery');
  await b.fill('Activity name', 'Atrium');
  await b.tap('Save activity');
  await a.text('Route changed');
  assert.equal(await a.page.getByRole('button', { name: 'Recompute proposal' }).count(), 1);
  await a.tap('Cancel draft');
  await a.review(true, proposal);
  await b.review(true, proposal);
  await a.tap('Recompute proposal');
  await a.page.getByRole('button', { name: 'Approve move', disabled: false }).waitFor();
  assert.match(await a.page.locator('#draft').innerText(), /Lookout → Atrium → Atrium → Lookout/);
  await a.tap('Approve move');
  await b.text('Revision 3');
  assert.deepEqual(await b.page.locator('#plan section').first().locator('article strong').allTextContents(),
    ['Atrium', 'Lookout']);
  assert.equal(await b.page.getByRole('button', { name: 'Recompute proposal' }).count(), 0);
  const notice = await b.page.locator('#draft').innerText();
  assert.match(notice, /already.*position/i);
  assert.doesNotMatch(notice, /recompute/i);
});

test('a shorter destination blocks an out-of-range position without falling back to the end', async t => {
  const { a, b, trip } = await indexedMove(t, 1, 1);
  await b.tap('Move Pier');
  await b.tap('Review move');
  await b.tap('Approve move');
  await a.text('Revision 2');
  assert.match(await a.page.locator('#draft').innerText(), /position 2 is no longer available/i);
  assert.equal(await a.page.getByRole('button', { name: 'Recompute proposal' }).count(), 0);
  assert.ok(await a.page.getByRole('button', { name: 'Approve move' }).isDisabled());
  await a.tap('Cancel draft');
  const saved = await plans.load('host', trip.tripId);
  assert.equal(saved.trip.revision, 2);
  assert.deepEqual(saved.trip.days.map(day => day.visits.map(visit => visit.name)),
    [['Lookout', 'Gallery', 'Pier'], []]);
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
  await savePayment(editor);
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

test('a timed-out commit followed by throttling reuses a single expense receipt', async t => {
  const { phone, trip } = await fixture(t);
  const editor = await phone('host'), other = await phone('partner');
  const attempts = [];
  await editor.page.route('**/shared/api', async route => {
    const data = route.request().postDataJSON();
    if (data.action === 'apply') {
      attempts.push(data.input);
      if (attempts.length === 1) {
        await route.fetch();
        return route.fulfill({ status: 408 });
      }
      if (attempts.length === 2) return route.fulfill({ status: 429 });
    }
    return route.continue();
  });
  await editor.tap('Add expense for day 1');
  await editor.fill('Description', 'Ferry');
  await editor.fill('Amount', '4.25');
  await savePayment(editor);
  await editor.text('Pending · waiting for confirmation');
  await other.text('Ferry');
  await editor.text('Confirmed');
  assert.deepEqual(attempts, [attempts[0], attempts[0], attempts[0]]);
  const saved = await plans.load('host', trip.tripId);
  assert.equal(saved.trip.revision, trip.revision + 1);
  assert.deepEqual(saved.trip.expenses.map(e => e.amountMinor), [425]);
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
    const keys = (await caches.keys()).filter(name => /^travel-planner-shared-shell-[a-f0-9]{64}$/.test(name));
    if (keys.length !== 1) throw new Error('Expected one active shared shell');
    const cache = await caches.open(keys[0]);
    return (await cache.keys()).map(r => new URL(r.url).pathname);
  });
  assert.deepEqual(shell.sort(), [
    '/shared/', '/shared/app.mjs', '/shared/client.mjs', '/shared/device-days.mjs', '/shared/domain/today.mjs', '/shared/i18n/domain.mjs', '/shared/i18n/language.mjs',
    '/shared/i18n/shared.mjs', '/shared/itinerary.mjs', '/shared/money.mjs', '/shared/offline-ui.mjs', '/shared/offline.mjs', '/shared/payments.mjs', '/shared/start.mjs', '/shared/style.css', '/shared/transport.mjs', '/shared/ui/print.mjs', '/shared/ui/today.mjs',
  ]);
  assert.ok(!shell.some(file => /api|private|files|activity[.]mjs|polls[.]mjs/.test(file)));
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
  assert.equal(await page.locator('body').getAttribute('data-print-hint'),
    'Printing is unavailable until trip access is confirmed.');
  await visibility(page, true);
  await visibility(page, false);
  await page.getByText(/Saved day · Revision 1.*min ago/).waitFor();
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

test('delay comparison is read-only, filtered and bound to a member, trip revision and exact timing', async t => {
  const { post, trip, phone } = await fixture(t, { local: dinnerTrip() });
  const [day] = trip.days;
  const load = async uid => (await post(uid, { action: 'load' })).json();
  const { scope } = await load('host');
  const partner = await load('partner');
  const viewer = await load('reader');
  const base = baseOf(trip);
  const query = { dayId: day.dayId, baseTime: '17:20', delayMinutes: 50 };
  const compare = (uid, scope, q = query) => post(uid, { action: 'delay', scope, input: { base, query: q } });
  assert.equal((await compare('reader', viewer.scope)).status, 403);
  assert.equal((await compare('host', scope, { ...query, keepId: null })).status, 422);
  assert.equal((await compare('host', scope, { ...query, delayMinutes: -1 })).status, 422);
  const response = await compare('host', scope);
  assert.equal(response.status, 200);
  const report = await response.json();
  assert.doesNotMatch(JSON.stringify(report),
    /Private|traveler|Not a shared|Reference|attendee|tripId|reservationId|visitId|routeData|expense|operation|notes/i);
  assert.equal(report.startTime, '18:10');
  assert.equal(report.availableMinutes, 70);
  assert.equal(report.original.durationMinutes, 85);
  assert.deepEqual(report.options.map(o => [o.kind, o.walkingMinutes, o.slackMinutes, o.pending]), [
    ['walk', 10, 60, ['Lookout', 'Bookshop']], ['keep', 35, 10, ['Bookshop']],
  ]);
  const { candidateId } = report.options[1];
  assert.match(candidateId, /^[a-f0-9]{64}$/);
  assert.notEqual(candidateId, report.options[0].candidateId);
  const blocked = await (await compare('host', scope, { ...query, delayMinutes: 115 })).json();
  assert.ok(blocked.options.every(option => option.candidateId === null));
  const choice = { type: 'approveDelay', candidateId, query };
  const send = (uid, scope, operation = choice, expected = base) =>
    post(uid, { action: 'apply', scope, input: { key: 'day-choice', base: expected, operation } });
  assert.equal((await send('reader', viewer.scope)).status, 403);
  assert.equal((await send('partner', partner.scope)).status, 409);
  assert.equal((await send('host', scope, { ...choice, candidateId: 'a'.repeat(64) })).status, 409);
  assert.equal((await send('host', scope, { ...choice, query: { ...query, delayMinutes: 51 } })).status, 409);
  assert.equal((await send('host', scope, { ...choice, move: null })).status, 422);
  const direct = makeProposal(trip, [{
    type: 'delayChoice', dayId: day.dayId, startTime: '18:10', keepId: null, move: null,
  }], 'raw-choice');
  assert.equal((await post('host', { action: 'preview', scope, input: direct })).status, 400);
  const ref = db.collection('trips').doc(trip.tripId);
  assert.equal((await ref.collection('requests').get()).size, 0);
  assert.equal((await ref.collection('versions').get()).size, 1);
  assert.deepEqual((await plans.load('host', trip.tripId)).trip, trip);
  const reader = await phone('reader');
  assert.equal(await reader.page.getByRole('button', { name: /delay/i }).count(), 0);

  const saved = await (await send('host', scope)).json();
  assert.equal(saved.trip.revision, base.revision + 1);
  assert.deepEqual(saved.trip.pendingVisits, ['Bookshop']);
  assert.doesNotMatch(JSON.stringify(saved), /Private|Not a shared|providerReference|candidateId|reservationId|routeData/);
  assert.equal((await (await send('host', scope)).json()).replayed, true);
  assert.equal((await ref.collection('requests').get()).size, 1);
  assert.equal((await ref.collection('versions').get()).size, 2);
  assert.equal((await compare('host', scope)).status, 409);
  const changedBase = baseOf(saved.trip);
  assert.equal((await post('host', { action: 'apply', scope,
    input: { key: 'different-key', base: changedBase, operation: choice } })).status, 409);
  const latest = (await plans.load('host', trip.tripId)).trip;
  assert.deepEqual(latest.reservations, trip.reservations);
  assert.deepEqual(latest.expenses, trip.expenses);
  assert.deepEqual(latest.visitFacts, trip.visitFacts);
});

test('a passed departure or replacement membership invalidates a shared delay candidate', async t => {
  const { post, trip } = await fixture(t, { local: dinnerTrip() });
  const { tripId } = trip;
  const base = baseOf(trip);
  const query = { dayId: trip.days[0].dayId, baseTime: '17:20', delayMinutes: 50 };
  const load = async () => (await post('partner', { action: 'load' })).json();
  const { scope } = await load();
  const result = await post('partner', { action: 'delay', scope, input: { base, query } });
  const { candidateId } = (await result.json()).options[1];
  const input = { base, key: 'shared-choice', operation: { type: 'approveDelay', candidateId, query } };
  const late = createCloudTrips(createEmulatorAccess({
    app, verifyIdToken, now: () => Date.parse(trip.startDate + 'T18:11:00Z'),
  }));
  await assert.rejects(late.apply('partner', tripId, input, scope), /departure time has passed/i);
  await access.revoke('host', tripId, 'partner');
  assert.equal((await post('partner', { action: 'apply', scope, input })).status, 403);
  const invite = await access.issueInvitation('host', tripId, { recipientUid: 'partner', role: 'editor',
    permissions: { spending: true, reservations: true, spendingVersion: 2 } });
  await access.redeemInvitation('partner', tripId, invite.code);
  const renewed = await load();
  assert.equal((await post('partner', { action: 'apply', scope: renewed.scope, input })).status, 409);
  assert.deepEqual((await plans.load('host', tripId)).trip, trip);
});

test('two shared delay reviews reject stale choices, commit once, reload and undo without losing a payment', async t => {
  const { phone, trip } = await fixture(t, { local: dinnerTrip() });
  const secondBrowser = await chromium.launch();
  t.after(() => secondBrowser.close());
  const a = await phone('host'), b = await phone('partner', secondBrowser);
  const compare = async device => {
    await device.tap('Compare after a delay on day 1');
    await device.fill('Delay (min)', '50');
    await device.tap('Compare options');
    await device.page.getByRole('button', { name: 'Review Keep one more stop' }).waitFor();
    const summary = await device.page.locator('#draft').innerText();
    assert.match(summary, /18:10.*70 min available/);
    assert.match(summary, /Dinner.*19:30.*19:20/);
    assert.match(summary, /85 min.*15 min late/);
    assert.match(summary, /60 min left/);
    assert.match(summary, /10 min left/);
    assert.match(summary, /Forecast change/);
    assert.doesNotMatch(summary, /Private|Not a shared/);
    assert.ok(await device.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  };
  await compare(a);
  await a.tap('Review Walk less');
  await a.tap('Decline');
  assert.deepEqual((await plans.load('host', trip.tripId)).trip, trip);
  await compare(a);
  await a.tap('Review Keep one more stop');
  await b.tap('Add expense for day 1');
  await b.fill('Description', 'Lunch');
  await b.fill('Amount', '12');
  await savePayment(b);
  await a.text('Revision 2');
  assert.ok(await a.page.getByRole('button', { name: 'Approve changes' }).isDisabled());
  await a.tap('Recompute options');
  await a.tap('Review Keep one more stop');
  await compare(b);
  await b.tap('Review Keep one more stop');
  assert.match(await b.page.locator('#draft').innerText(), /Pending.*Bookshop/);
  const { responses, bases } = await approveTogether(a, b, 'Approve changes', 'approveDelay');
  assert.deepEqual(bases.map(base => base.revision), [2, 2]);
  assert.deepEqual(responses.map(res => res.status()).sort(), [200, 409]);
  for (const device of [a, b]) {
    await device.text('Revision 3');
    await device.page.reload({ waitUntil: 'domcontentloaded' });
    await device.text('Revision 3');
    await device.text('Pending visits');
    await device.text('Bookshop');
    await device.text('Lookout');
    await device.text('Dinner');
    await device.text('19:30 · Fixed');
  }
  const after = (await plans.load('host', trip.tripId)).trip;
  assert.equal(after.routeRevision, trip.routeRevision + 1);
  assert.equal(after.proposalReceipts.length, 1);
  assert.deepEqual(after.pendingVisits.map(v => v.name), ['Bookshop']);
  assert.equal(after.routeData.days[0].startTime, '18:10');
  assert.deepEqual(after.reservations, trip.reservations);
  await a.tap('Undo approved change');
  await a.tap('Confirm undo');
  for (const device of [a, b]) {
    await device.text('Revision 4');
    await device.text('Lunch');
    assert.equal(await device.page.getByText('Pending visits', { exact: true }).count(), 0);
  }
  const restored = (await plans.load('host', trip.tripId)).trip;
  assert.deepEqual(restored.days, trip.days);
  assert.deepEqual(restored.routeData, trip.routeData);
  assert.deepEqual(restored.visitFacts, trip.visitFacts);
  assert.deepEqual(restored.expenses.map(e => e.amountMinor), [1200]);
});

test('shared drafts normalize surrounding whitespace without accepting ambiguous separators', async t => {
  const local = museumWeekend();
  local.currency = 'KWD';
  const { phone, trip } = await fixture(t, { local });
  const { page, tap } = await phone('partner');
  const menu = page.locator('#language');
  const amount = page.locator('#draft [name=amount]');
  const description = page.locator('#draft [name=description]');
  const share = page.locator('#draft [name^="exact-"]').first();
  const writes = [];
  page.on('request', request => {
    if (request.method() === 'POST' && request.postDataJSON().action === 'apply') writes.push(request.postDataJSON());
  });
  await tap('Add expense for day 1');
  await description.fill('Café');
  await page.getByRole('combobox', { name: 'Paid by' }).selectOption({ index: 1 });
  await page.getByRole('combobox', { name: 'Split' }).selectOption('exact');
  await amount.fill(' 1,234 ');
  await menu.selectOption('es');
  assert.equal(await amount.inputValue(), ' 1,234 ');
  await page.locator('#draft button.primary').click();
  assert.equal(writes.length, 0);
  assert.ok(await page.locator('#draft .notice').isVisible());
  await amount.fill(' 12,500 ');
  await share.fill(' 12,500 ');
  await menu.selectOption('en');
  assert.equal(await amount.inputValue(), '12.500');
  assert.equal(await share.inputValue(), '12.500');
  await amount.fill(' 12.50 ');
  await share.fill(' 12.50 ');
  await menu.selectOption('es');
  assert.equal(await amount.inputValue(), '12,50');
  assert.equal(await description.inputValue(), 'Café');
  assert.equal(await share.inputValue(), '12,50');
  await page.locator('#draft button.primary').click();
  await page.getByRole('button', { name: shared['Save expense'], exact: true }).waitFor();
  assert.equal(writes.length, 0);
  await tap(shared['Save expense']);
  await page.locator('#plan').getByText('Café', { exact: true }).waitFor();
  assert.equal(writes.length, 1);
  const stored = (await plans.load('partner', trip.tripId)).trip;
  assert.deepEqual(stored.expenses.map(row => row.amountMinor), [12500]);
  assert.deepEqual(stored.expenses[0].allocations.map(row => row.amountMinor), [12500]);
});

test('Spanish shared amounts reject ambiguous KWD and mixed separators without sending a payment', async t => {
  const source = museumWeekend();
  source.currency = 'KWD';
  const { phone, trip } = await fixture(t, { local: source });
  const { page, tap } = await phone('partner');
  const writes = [];
  page.on('request', request => {
    if (request.method() === 'POST' && request.postDataJSON().action === 'apply') writes.push(request.postDataJSON());
  });
  await tap('Add expense for day 1');
  await page.getByLabel('Description').fill('Keep this text');
  await page.getByRole('combobox', { name: 'Paid by' }).selectOption({ index: 1 });
  const menu = page.locator('#language');
  await menu.selectOption('es');
  const input = page.locator('#draft [name=amount]');
  for (const value of ['1.234,5', '1.234,500', '1,234,500', '1.234.500', '1.234']) {
    await input.fill(value);
    await page.locator('#draft button.primary').click();
    assert.equal(writes.length, 0);
    assert.ok(await page.locator('#draft .notice').isVisible());
    assert.equal(await input.inputValue(), value);
  }
  await menu.selectOption('en');
  assert.equal(await input.inputValue(), '1.234');
  await page.locator('#draft button.primary').click();
  assert.ok(await page.locator('#draft .notice').isVisible());
  assert.equal(writes.length, 0);
  await menu.selectOption('es');
  assert.equal(await input.inputValue(), '1.234');
  await input.fill('1234,500');
  await page.locator('#draft button.primary').click();
  await page.locator('#draft h3').waitFor();
  assert.equal(writes.length, 0);
  await page.locator('#draft button.primary').click();
  await page.locator('#plan').getByText('Keep this text', { exact: true }).waitFor();
  assert.equal(writes.length, 1);
  const stored = (await plans.load('partner', trip.tripId)).trip;
  assert.deepEqual(stored.expenses.map(row => row.amountMinor), [1234500]);
});

test('language changes preserve private file selection, retention and a pending upload', { timeout: 20000 }, async t => {
  const { shared } = await import('../../src/i18n/shared.mjs');
  const { phone } = await fixture(t, { files: true });
  const { page, tap } = await phone('host');
  const menu = page.locator('#language');
  const held = Promise.withResolvers(), waiting = Promise.withResolvers();
  await page.route('**/shared/api', async route => {
    if (route.request().postDataJSON().input?.input?.op === 'upload') {
      waiting.resolve();
      await held.promise;
    }
    return route.continue();
  });
  await tap('My private files');
  await page.getByLabel('Private attachment').setInputFiles({
    name: 'sample.txt', mimeType: 'text/plain', buffer: Buffer.from('Demo ticket'),
  });
  await page.getByLabel('Keep for days').fill('12');
  await menu.selectOption('es');
  assert.equal(await page.getByLabel(shared['Keep for days']).inputValue(), '12');
  assert.equal(await page.getByLabel(shared['Private attachment']).evaluate(node => node.files[0].name), 'sample.txt');
  try {
    await tap(shared['Save private file']);
    await waiting.promise;
    await menu.selectOption('en');
  } finally { held.resolve(); }
  await page.getByRole('button', { name: 'Download file' }).waitFor();
  await page.getByText('Private file saved.').waitFor();
  await menu.selectOption('es');
  await page.getByText(shared['Private file saved.']).waitFor();
  await page.getByRole('button', { name: shared['Download file'] }).waitFor();
});

test('an incomplete shared sign-out stays visible in both languages after a failed request', async t => {
  const { shared } = await import('../../src/i18n/shared.mjs');
  const { phone, trip } = await fixture(t);
  const { page } = await phone('partner');
  let exits = 0;
  await page.route('**/shared/api', route => {
    if (route.request().postDataJSON().action !== 'signOut') return route.continue();
    exits++;
    return route.fulfill({ status: 503 });
  });
  await page.getByRole('button', { name: 'Sign out', exact: true }).press('Enter');
  const warning = 'Sign-out incomplete. Sign out of the host and clear site data on this device.';
  await page.getByText(warning, { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.id), 'status');
  for (const language of ['es', 'en', 'es']) {
    await page.locator('#language').selectOption(language);
    assert.equal(await page.locator('#status').innerText(), language === 'es' ? shared[warning] : warning);
    assert.equal(await page.getByText(trip.title, { exact: true }).count(), 0);
    assert.ok(await page.locator('#sign-out').isHidden());
    assert.equal(exits, 1);
  }
});

// Playwright emulates a focused tab even when a second page is brought to
// the front. Drive only the visibility event. Fetch, storage, the shared
// handler, membership checks and Firestore transactions are real.
const visibility = (page, hidden) => page.evaluate(value => {
  Object.defineProperty(document, 'hidden', { configurable: true, value });
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: value ? 'hidden' : 'visible' });
  document.dispatchEvent(new Event('visibilitychange'));
}, hidden);

const sharedAction = request => request.url().endsWith('/shared/api') && request.postDataJSON().action;

test('hidden tabs cancel live waits and restore a conflicting draft only after one fresh load', async t => {
  const { trip, phone } = await fixture(t);
  const { page, tap, fill, text } = await phone('partner');
  await tap('Rename Lookout');
  await fill('Activity name', 'My draft');
  const calls = [];
  page.on('request', request => calls.push(sharedAction(request)));
  const cancelled = page.waitForEvent('requestfailed', request => sharedAction(request) === 'watch');
  await visibility(page, true);
  await cancelled;
  await plans.apply('host', trip.tripId, {
    key: 'rename', base: baseOf(trip),
    operation: { type: 'edit', visitId: trip.days[0].visits[0].visitId, changes: { name: 'South lookout' } },
  });
  assert.deepEqual(calls, []);

  const release = Promise.withResolvers();
  await page.route('**/shared/api', async route => {
    if (sharedAction(route.request()) === 'load') await release.promise;
    await route.continue();
  });
  const reading = page.waitForRequest(request => sharedAction(request) === 'load');
  await visibility(page, false);
  await visibility(page, false);
  await reading;
  assert.equal(await page.locator('#plan, #summary, #draft').getByRole('button').count(), 0);
  assert.doesNotMatch(await page.locator('body').innerText(), /Museum weekend|Lookout|Confirmed/);
  assert.deepEqual(calls, ['load']);
  const listening = page.waitForRequest(request => sharedAction(request) === 'watch');
  release.resolve();
  const watch = await listening;
  assert.deepEqual(watch.postDataJSON().input, { revision: 2, role: 'editor' });
  await text('South lookout');
  await text('Conflict · draft not saved');
  assert.equal(await page.getByLabel('Activity name').inputValue(), 'My draft');
  assert.ok(await page.getByRole('button', { name: 'Save activity' }).isDisabled());
  assert.deepEqual(calls, ['load', 'watch']);
  await tap('Compare with latest');
  await tap('Save activity');
  await text('Revision 3');
  assert.equal((await plans.load('host', trip.tripId)).trip.days[0].visits[0].name, 'My draft');
});

for (const reason of ['expired session', 'revoked membership', 'changed membership']) {
  test(reason + ' while hidden clears an offline completion before any replay', async t => {
    const { phone, sessions, trip } = await fixture(t);
    const { page, tap, text, context } = await phone('partner');
    await page.getByText('Offline access', { exact: true }).click();
    await tap('Save day offline');
    await page.getByText(/Saved day · Revision 1/).waitFor();
    await context.setOffline(true);
    await text('Offline · last confirmed plan');
    await tap('Complete Lookout');
    await tap('Confirm visit');
    await text('Pending · waiting for confirmation');
    const calls = [];
    page.on('request', request => calls.push(sharedAction(request)));
    await visibility(page, true);
    if (reason === 'expired session') sessions.delete('partner');
    else if (reason === 'changed membership') {
      const next = await access.issueInvitation('host', trip.tripId, { recipientUid: 'partner', role: 'viewer' });
      const role = await access.redeemInvitation('partner', trip.tripId, next.code);
      assert.equal(role, 'viewer');
    } else await access.revoke('host', trip.tripId, 'partner');
    await context.setOffline(false);
    await page.waitForFunction(() => navigator.onLine);
    assert.deepEqual(calls, []);
    await visibility(page, false);
    await text('Access ended');
    await visibility(page, true);
    await visibility(page, false);
    assert.deepEqual(calls, ['load']);
    assert.equal(await page.evaluate(() => localStorage.length), 0);
    assert.doesNotMatch(await page.locator('body').innerText(), /Museum weekend|Lookout/);
    assert.equal((await plans.load('host', trip.tripId)).trip.visitFacts?.length ?? 0, 0);
  });
}

test('a read-only resume rejects the queued visit visibly and updates the saved day', async t => {
  const { phone, trip } = await fixture(t, { files: true });
  const { page, tap, text, context } = await phone('partner');
  await page.getByText('Offline access', { exact: true }).click();
  await tap('Save day offline');
  await page.getByText(/Saved day · Revision 1/).waitFor();
  await context.setOffline(true);
  await text('Offline · last confirmed plan');
  await tap('Complete Lookout');
  await tap('Confirm visit');
  await text('Pending · waiting for confirmation');
  await visibility(page, true);

  // A membership write normally changes the scope. Inject the narrower
  // same-scope viewer response and hold its watch until page teardown.
  const calls = [];
  await page.route('**/shared/api', async route => {
    const action = sharedAction(route.request());
    calls.push(action);
    if (action === 'watch') return;
    if (action !== 'load') return route.continue();
    const response = await route.fetch();
    return route.fulfill({ response, json: { ...await response.json(), role: 'viewer' } });
  });
  await context.setOffline(false);
  await page.waitForFunction(() => navigator.onLine);
  await visibility(page, false);
  await text('viewer');
  const status = await page.locator('#status').innerText();
  assert.match(status, /change rejected/i);
  assert.match(status, /not retried/i);
  assert.doesNotMatch(status, /confirmed/i);
  const { shared } = await import('../../src/i18n/shared.mjs');
  await page.locator('#language').selectOption('es');
  const warning = await page.locator('#status').innerText();
  assert.ok(warning.includes(shared['Change rejected']));
  assert.ok(warning.includes(shared['You now have view-only access. Your queued change was not retried. Check the latest plan.']));
  await page.locator('#language').selectOption('en');
  assert.equal(await page.locator('#status').innerText(), status);
  assert.equal(await page.getByRole('button', { name: 'My private files' }).count(), 1);
  await page.getByText('Offline access', { exact: true }).click();
  assert.equal(await page.getByRole('button', { name: 'Save day offline' }).count(), 1);
  assert.deepEqual(calls, ['load', 'watch']);
  assert.equal(await page.getByRole('button', { name: 'Complete Lookout' }).count(), 0);
  const saved = await page.evaluate(async () => {
    const { offlineStore } = await import('./offline.mjs');
    const day = offlineStore(localStorage).read();
    return [day.snapshot.role, day.pending === null];
  });
  assert.deepEqual(saved, ['viewer', true]);
  assert.equal((await plans.load('host', trip.tripId)).trip.visitFacts?.length ?? 0, 0);
});

test('Retry can replace a stalled resume and a lost payment reply while online events do neither', async t => {
  const { phone, trip } = await fixture(t);
  const { page, tap, text, fill } = await phone('host');
  await visibility(page, true);
  let reads = 0;
  const payments = [], committed = Promise.withResolvers();
  await page.route('**/shared/api', async route => {
    const action = sharedAction(route.request());
    // Hold the first read, then the first committed payment response.
    if (action === 'load' && ++reads === 1) return;
    if (action === 'apply') {
      payments.push(route.request().postDataJSON().input);
      if (payments.length === 1) {
        committed.resolve((await route.fetch()).status());
        return;
      }
    }
    await route.continue();
  });
  const online = () => page.evaluate(() => window.dispatchEvent(new Event('online')));
  const reading = page.waitForRequest(request => sharedAction(request) === 'load');
  await visibility(page, false);
  await reading;
  await online();
  assert.equal(await page.getByRole('button', { name: 'Retry' }).count(), 1);
  await tap('Retry');
  await text('Confirmed');
  assert.equal(reads, 2);
  await tap('Add expense for day 1');
  await fill('Description', 'Tickets');
  await fill('Amount', '4.25');
  await savePayment({ page, tap });
  assert.equal(await committed.promise, 200);
  await online();
  await text('Pending · waiting for confirmation');
  await tap('Retry');
  await text('Confirmed');
  await text('Revision 2');
  assert.deepEqual(payments, [payments[0], payments[0]]);
  const { trip: saved } = await plans.load('host', trip.tripId);
  assert.deepEqual(saved.expenses.map(item => item.amountMinor), [425]);
});

test('a rejected resume check offers manual recovery without claiming connectivity loss', async t => {
  const { phone } = await fixture(t);
  const { page, tap, text } = await phone('host');
  await visibility(page, true);
  let checks = 0;
  await page.route('**/shared/api', async route => {
    if (sharedAction(route.request()) === 'load' && ++checks === 1) {
      return route.fulfill({ status: 422, json: {} });
    }
    return route.continue();
  });
  await visibility(page, false);
  await text('Access check failed · select Retry');
  const { shared } = await import('../../src/i18n/shared.mjs');
  await page.locator('#language').selectOption('es');
  assert.equal(await page.locator('#status strong').innerText(), shared['Access check failed · select Retry']);
  assert.equal(checks, 1);
  await page.locator('#language').selectOption('en');
  assert.equal(await page.getByText('Lookout', { exact: true }).count(), 0);
  await tap('Retry');
  await text('Confirmed');
  await text('Lookout');
  assert.equal(checks, 2);
});

for (const full of [false, true]) test('an offline return queues one completion behind a scoped load with '
  + (full ? 'full storage' : 'available storage'), async t => {
  const { phone, trip } = await fixture(t, { files: true });
  const { page, context, tap, text } = await phone('partner');
  await page.getByText('Offline access', { exact: true }).click();
  await tap('Save day offline');
  await page.getByText(/Saved day · Revision 1/).waitFor();
  await context.setOffline(true);
  await text('Offline · last confirmed plan');
  const calls = [];
  page.on('request', request => { if (sharedAction(request)) calls.push(sharedAction(request)); });
  await visibility(page, true);
  await visibility(page, false);
  await text('Offline · waiting to check access');
  assert.ok(await page.getByText('Lookout', { exact: true }).isVisible());
  assert.ok(await page.getByText(/Saved day · Revision 1/).isVisible());
  assert.equal(await page.getByRole('heading', { name: /Day 2/ }).count(), 0);
  assert.equal(await page.getByRole('button', { name: /Rename|expense|private files/i }).count(), 0);
  if (full) await page.clock.install();
  if (full) await page.evaluate(() => {
    Storage.prototype.setItem = () => { throw new DOMException('Full', 'QuotaExceededError'); };
  });
  await tap('Complete Lookout');
  await tap('Confirm visit');
  await text('Pending · waiting for confirmation');
  assert.equal(await page.getByRole('button', { name: 'Complete Gallery' }).count(), 0);
  if (full) await page.getByText(/Offline storage unavailable/).waitFor();
  await visibility(page, true);
  await visibility(page, false);
  if (full) await page.clock.fastForward(16000);
  assert.ok(await page.getByText('Gallery', { exact: true }).isVisible());
  assert.deepEqual(calls, []);
  const watch = page.waitForRequest(request => sharedAction(request) === 'watch');
  await context.setOffline(false);
  await watch;
  await text('Confirmed');
  await text('Revision 2');
  assert.deepEqual(calls, ['load', 'apply', 'watch']);
  assert.equal((await plans.load('host', trip.tripId)).trip.visitFacts.length, 1);
});

test('an offline return never exposes an unsaved trip or its open draft', async t => {
  const { phone } = await fixture(t);
  const { page, context, tap, text, fill } = await phone('partner');
  await tap('Rename Lookout');
  await fill('Activity name', 'Local draft');
  await visibility(page, true);
  await context.setOffline(true);
  await visibility(page, false);
  await text('Offline · waiting to check access');
  assert.doesNotMatch(await page.locator('body').innerText(), /Lookout|Museum weekend|Gallery/);
  assert.equal(await page.getByLabel('Activity name').count(), 0);
  await context.setOffline(false);
  await text('Confirmed');
  assert.equal(await page.getByLabel('Activity name').inputValue(), 'Local draft');
});

test('an unreachable resume uses a valid saved day and masks unrelated draft data until reconnection', async t => {
  // The offline worker may claim the page during this test. Drop requests
  // at the server so a change of controller cannot bypass the outage.
  let reachable = true;
  let dropped = 0;
  const { phone } = await fixture(t, { apiReachable() {
    if (!reachable) dropped++;
    return reachable;
  } });
  const { page, tap, text, fill } = await phone('partner');
  await page.getByText('Offline access', { exact: true }).click();
  await tap('Save day offline');
  await page.getByText(/Saved day · Revision 1/).waitFor();
  await tap('Add activity for day 2');
  await fill('Activity name', 'Other day draft');
  await visibility(page, true);
  reachable = false;
  await visibility(page, false);
  await text('Offline · waiting to check access');
  assert.ok(dropped > 0, 'The server must have dropped the access check');
  assert.ok(await page.getByText('Gallery', { exact: true }).isVisible());
  assert.equal(await page.getByLabel('Activity name').count(), 0);
  assert.doesNotMatch(await page.locator('body').innerText(), /Day 2/);
  assert.ok(await page.getByText(/unsaved draft is waiting for reconnection/).isVisible());
  assert.ok(await page.getByRole('button', { name: 'Discard hidden draft' }).isVisible());
  const { shared } = await import('../../src/i18n/shared.mjs');
  await page.locator('#language').selectOption('es');
  assert.equal(await page.locator('#status strong').innerText(), shared['Offline · waiting to check access']);
  assert.equal(await page.locator('#draft button').innerText(), shared['Discard hidden draft']);
  assert.ok(await page.getByRole('button', { name: shared['Remove offline copy'] }).isVisible());
  assert.doesNotMatch(await page.locator('body').innerText(), /Other day draft/);
  await page.locator('#language').selectOption('en');
  assert.equal(await page.getByRole('button', { name: 'Complete Gallery' }).count(), 0);
  reachable = true;
  await text('Confirmed');
  assert.equal(await page.getByLabel('Activity name').inputValue(), 'Other day draft');
  await visibility(page, true);
  const before = dropped;
  reachable = false;
  await visibility(page, false);
  await text('Offline · waiting to check access');
  assert.ok(dropped > before, 'The second access check must fail independently');
  await tap('Discard hidden draft');
  await tap('Complete Gallery');
  assert.ok(await page.getByRole('button', { name: 'Confirm visit' }).isVisible());
  assert.doesNotMatch(await page.locator('body').innerText(), /Other day draft|Day 2/);
});

test('owner invitation, file and chat inputs survive reauthorization and disappear after session denial', async t => {
  const { phone, sessions } = await fixture(t, {
    files: true, invitations: () => ({ members: [] }),
    remoteMcp: ({ input }) => input.action === 'clients' ? { clients: ['test'] } : { enabled: false },
  });
  const { page, tap, text, fill } = await phone('host');
  const address = ['traveler', 'example.invalid'].join('@');
  await tap('Manage access');
  await fill('Google account email', address);
  await page.getByLabel('Permission').selectOption('editor');
  await tap('My private files');
  await page.getByLabel('Private attachment').setInputFiles({
    name: 'test.txt', mimeType: 'text/plain', buffer: Buffer.from('Synthetic'),
  });
  await tap('Remote chat');
  await page.getByLabel('Calendar dates').check();
  await visibility(page, true);
  assert.ok(await page.getByLabel('Google account email').isHidden());
  assert.ok(await page.getByLabel('Private attachment').isHidden());
  await visibility(page, false);
  await text('Confirmed');
  assert.ok(await page.getByLabel('Google account email').isVisible());
  assert.equal(await page.getByLabel('Google account email').inputValue(), address);
  assert.equal(await page.getByLabel('Permission').inputValue(), 'editor');
  assert.equal(await page.getByLabel('Private attachment').evaluate(input => input.files[0].name), 'test.txt');
  assert.ok(await page.getByLabel('Calendar dates').isChecked());
  await visibility(page, true);
  sessions.delete('host');
  await visibility(page, false);
  await text('Access ended');
  assert.equal(await page.locator('#extensions input').count(), 0);
});

test('a changed role and missing features remove suspended owner panels', async t => {
  const { phone } = await fixture(t, { files: true, invitations: () => ({ members: [] }) });
  const { page, tap, text, fill } = await phone('host');
  await tap('Manage access');
  await fill('Google account email', ['traveler', 'example.invalid'].join('@'));
  await tap('My private files');
  await page.getByLabel('Private attachment').waitFor();
  await tap('Group poll');
  await tap('New poll');
  await fill('Option 1', 'Owner draft');
  const draft = await page.locator('#group-poll').elementHandle();
  await visibility(page, true);
  // Model the alternate role reply without rotating the fixture scope.
  await page.route('**/shared/api', async route => {
    if (sharedAction(route.request()) === 'poll') return route.fallback();
    if (sharedAction(route.request()) !== 'load') return;
    const response = await route.fetch();
    return route.fulfill({ response, json: { ...await response.json(), role: 'editor', features: [] } });
  });
  await visibility(page, false);
  await text('editor');
  await page.getByRole('button', { name: 'Change history' }).waitFor();
  // The fresh editor can still read a poll. No owner controls, fields or
  // previous draft may survive in the shared extension area.
  await page.getByRole('button', { name: 'Group poll', exact: true }).waitFor();
  assert.equal(await draft.evaluate(node => node.isConnected), false);
  assert.deepEqual(await page.locator('#extensions input, #extensions button').allTextContents(), ['Group poll', 'Refresh poll']);
  await tap('Group poll');
  await text('No group poll yet.');
  assert.equal(await page.locator('#extensions input').count(), 0);
  assert.equal(await page.getByRole('button', { name: 'New poll' }).count(), 0);
});

test('a saved-day draft never crosses into a different saved day after a tab switch', async t => {
  const { phone } = await fixture(t);
  const { page, context, tap, text } = await phone('partner');
  await page.getByText('Offline access', { exact: true }).click();
  await tap('Save day offline');
  await page.getByText(/Saved day · Revision 1/).waitFor();
  await context.setOffline(true);
  await text('Offline · last confirmed plan');
  await visibility(page, true);
  await visibility(page, false);
  await tap('Complete Lookout');
  await visibility(page, true);
  await page.evaluate(async () => {
    const { offlineStore } = await import('./offline.mjs');
    const store = offlineStore(localStorage);
    const { snapshot } = store.read();
    const next = { dayId: 'other', offset: 1, date: '2038-04-02', visits: [] };
    snapshot.trip.days = [next];
    store.save(snapshot, next.dayId);
  });
  await visibility(page, false);
  assert.doesNotMatch(await page.locator('body').innerText(), /Lookout/);
  assert.equal(await page.getByRole('button', { name: 'Confirm visit' }).count(), 0);
});

test('restricted delay reports require reservation visibility and redact cost differences independently', async t => {
  const { post, trip } = await fixture(t, { local: dinnerTrip() });
  const { tripId } = trip;
  const base = baseOf(trip);
  const query = { dayId: trip.days[0].dayId, baseTime: '17:20', delayMinutes: 50 };
  const restrict = async reservations => {
    const grant = await access.issueInvitation('host', tripId, { recipientUid: 'partner', role: 'editor',
      permissions: { spending: false, reservations } });
    await access.redeemInvitation('partner', tripId, grant.code);
    return (await post('partner', { action: 'load' })).json();
  };
  const yes = await restrict(true);
  const report = await (await post('partner', { action: 'delay', scope: yes.scope, input: { base, query } })).json();
  assert.ok(report.options.length > 0);
  assert.doesNotMatch(JSON.stringify(report), /forecast|incomplete|deltaMinor|Not a shared reference|providerReference/i);
  const no = await restrict(false);
  assert.equal(no.trip.days[0].delay, null);
  const denied = await post('partner', { action: 'delay', scope: no.scope, input: { base, query } });
  assert.equal(denied.status, 422);
  assert.deepEqual(await denied.json(), { reason: 'protected' });
  const operation = { type: 'approveDelay', candidateId: report.options[0].candidateId, query };
  assert.equal((await post('partner', { action: 'apply', scope: no.scope, input: { base, operation, key: 'delay' } })).status, 422);
  const add = { type: 'add', dayId: trip.days[0].dayId, visit: { name: 'Overlook' } };
  assert.equal(no.trip.days[0].scheduleEditable, false);
  const blocked = await post('partner', { action: 'apply', scope: no.scope,
    input: { base, operation: add, key: 'restricted-add' } });
  assert.equal(blocked.status, 422);
  assert.deepEqual(await blocked.json(), { reason: 'protected' });
  const saved = await post('partner', { action: 'apply', scope: no.scope,
    input: { base, operation: { ...add, dayId: trip.days[1].dayId }, key: 'continue-planning' } });
  assert.equal(saved.status, 200);
  const { trip: updated } = await saved.json();
  assert.deepEqual(updated.days[0].visits, no.trip.days[0].visits);
  assert.equal(updated.days[1].visits.at(-1).name, 'Overlook');
});

test('an itinerary-only editor can review a delay around an ordinary fixed stop without cost access', async t => {
  const local = dinnerTrip();
  const [reservation] = local.reservations;
  const stop = local.days[0].visits.find(v => v.visitId === reservation.visitId);
  Object.assign(stop, { time: reservation.time, fixed: true });
  delete local.reservations;
  const { post, trip } = await fixture(t, { local });
  const grant = await access.issueInvitation('host', trip.tripId, { recipientUid: 'partner', role: 'editor' });
  await access.redeemInvitation('partner', trip.tripId, grant.code);
  const { scope, trip: view } = await (await post('partner', { action: 'load' })).json();
  assert.ok(view.days[0].delay);
  const base = baseOf(trip);
  const query = { dayId: trip.days[0].dayId, baseTime: '17:20', delayMinutes: 50 };
  const response = await post('partner', { action: 'delay', scope, input: { base, query } });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.doesNotMatch(JSON.stringify(result), /incomplete|currency|minor|payment/i);
  const operation = { type: 'approveDelay', candidateId: result.options[0].candidateId, query };
  const approved = await post('partner', { action: 'apply', scope, input: { key: 'ordinary', operation, base } });
  assert.equal(approved.status, 200);
  assert.doesNotMatch(await approved.text(), /expenses|currency|amountMinor/);
});

test('a malformed stored grant ends an open guest session and blocks stale writes', async t => {
  const { trip, post, phone } = await fixture(t);
  const { page, tap, text, fill } = await phone('partner');
  const { scope } = await (await post('partner', { action: 'load' })).json();
  await tap('Add expense for day 1');
  await fill('Description', 'Unsent purchase');
  await db.doc('tripAccess/' + trip.tripId + '/members/partner').update({ permissions: null });
  assert.equal((await post('partner', { action: 'load' })).status, 403);
  assert.equal((await post('partner', { action: 'apply', scope, input: {} })).status, 403);
  await text('Access ended');
  assert.equal(await page.getByLabel('Description').count(), 0);
  assert.doesNotMatch(await page.locator('body').innerText(), /Museum weekend|Unsent purchase|Lookout/);
  assert.deepEqual((await plans.load('host', trip.tripId)).trip, trip);
});

test('spending grants require a reviewed payer, reject mismatches and replay the same reviewed expense exactly once', async t => {
  const local = createTrip({ title: 'Harbor', currency: 'EUR', startDate: '2035-03-01', endDate: '2035-03-02',
    participants: ['First', 'Second', ['person', 'example.invalid'].join('@')] });
  local.participants[0].budgetMinor = 9101;
  const { trip, post } = await fixture(t, { local });
  const load = async uid => (await post(uid, { action: 'load' })).json();
  const initial = await load('partner');
  const { scope } = initial;
  const [a, b, c] = trip.participants.map(p => p.id);
  const dayId = trip.days[0].dayId;
  const expense = { expenseId: 'fare', description: 'Boat', payerId: b, amount: '10.01', split: 'equal',
    shares: [a, b, c].map(id => ({ id })), beneficiaryIds: [b, c], reimburse: true };
  const input = { base: baseOf(initial.trip), dayId, travelerVersion: null, expense };
  const review = changes => post('partner', { action: 'reviewExpense', scope, input: { ...input, ...changes } });
  const apply = (operation, key = 'retry', base = input.base) =>
    post('partner', { action: 'apply', scope, input: { key, base, operation } });
  const old = { type: 'expense', dayId, expense: { expenseId: 'legacy', description: 'Taxi', amountMinor: 350 } };
  assert.equal((await apply(old)).status, 422);
  assert.deepEqual(initial.trip.travelers.map(p => p.name), ['First', 'Second', '']);
  assert.doesNotMatch(JSON.stringify(initial), /:9101\b|budgetMinor|example\.invalid/);
  for (const patch of [{ payerId: '' }, { payerId: 'foreign' }, { allocated: true }, { shares: [] }]) {
    assert.equal((await review({ expense: { ...expense, ...patch } })).status, 422);
  }
  const viewer = await load('reader');
  assert.equal((await post('reader', { action: 'reviewExpense', scope: viewer.scope, input })).status, 403);
  const response = await review({});
  assert.equal(response.status, 200);
  const { operation } = await response.json();
  assert.equal((await load('partner')).trip.expenses.length, 0);
  assert.equal((await apply({ ...operation, assignment: { ...operation.assignment, payerId: c } })).status, 409);
  assert.equal((await apply({ ...operation, dayId: trip.days[1].dayId })).status, 409);
  const owner = await load('host');
  assert.equal((await post('host', { action: 'apply', scope: owner.scope,
    input: { key: 'stolen', operation, base: input.base } })).status, 409);
  const [first, replay] = await Promise.all([apply(operation), apply(operation)]);
  assert.equal(first.status, 200);
  assert.equal(replay.status, 200);
  const outcomes = await Promise.all([first.json(), replay.json()]);
  assert.equal(outcomes.filter(row => row.replayed).length, 1);
  const saved = (await load('reader')).trip;
  assert.deepEqual(saved, (await load('host')).trip);
  assert.deepEqual(saved, outcomes[0].trip);
  assert.equal(saved.expenses.length, 1);
  assert.equal(saved.expenses[0].payerId, b);
  assert.deepEqual(saved.expenses[0].beneficiaryIds, [b, c]);
  assert.equal(saved.spending.knownMinor, 1001);
  assert.deepEqual(saved.spending.accounts.map(row => [row.paidMinor, row.spentMinor]), [[0, 334], [1001, 334], [0, 333]]);
  assert.doesNotMatch(JSON.stringify(saved), /budgetMinor|example\.invalid|:9101\b|providerReference/);
  assert.equal((await review({})).status, 409);
  assert.equal((await apply(operation, 'new-key')).status, 409);
  assert.equal((await apply({ ...operation, assignment: { ...operation.assignment, payerId: a } })).status, 409);
  assert.equal((await load('host')).trip.expenses.length, 1);
});

test('an unlinked editor reviews exact shares, changes a mistake and chooses an explicit payer', async t => {
  const local = createTrip({ title: 'Bay', currency: 'KWD', participants: ['One', 'Two', 'Three'],
    startDate: '2035-04-01', endDate: '2035-04-02' });
  const { trip, phone } = await fixture(t, { local: addVisit(local, local.days[0].dayId, { name: 'Pier' }) });
  const { page, tap, fill, text } = await phone('partner');
  const payer = page.getByRole('combobox', { name: 'Paid by' });
  await tap('Add expense for day 1');
  assert.equal(await payer.count(), 1);
  assert.equal(await payer.inputValue(), '');
  await fill('Description', 'Ferry');
  await fill('Amount', '1.023');
  await tap('Review expense');
  await text('Choose who paid.');
  await focused(payer);
  assert.equal(await payer.getAttribute('aria-invalid'), 'true');
  const border = () => payer.evaluate(element => getComputedStyle(element).borderTopColor);
  assert.equal(await border(), 'rgb(135, 47, 33)');
  await payer.selectOption({ label: 'Traveler 2 · Two' });
  assert.notEqual(await border(), 'rgb(135, 47, 33)');
  assert.equal(await payer.getAttribute('aria-invalid'), null);
  const split = page.getByRole('combobox', { name: 'Split' });
  await split.selectOption('equal');
  await tap('Review expense');
  const first = page.getByLabel('Share with Traveler 1 · One');
  const error = page.locator('#draft-error');
  await error.waitFor();
  assert.equal(await error.innerText(), 'Choose at least one traveler to share the cost.');
  await focused(first);
  assert.equal(await first.getAttribute('aria-invalid'), 'true');
  assert.equal(await first.getAttribute('aria-describedby'), 'draft-error');
  await page.getByLabel('Share with Traveler 2 · Two').check();
  assert.equal(await error.count(), 0);
  assert.equal(await first.getAttribute('aria-invalid'), null);
  await split.selectOption('exact');
  await fill('Share for Traveler 1 · One', '0.022');
  await fill('Share for Traveler 3 · Three', '1');
  await tap('Review expense');
  await error.waitFor();
  assert.equal(await error.innerText(), 'The shares must add up to the total paid.');
  const firstAmount = page.getByLabel('Share for Traveler 1 · One');
  await focused(firstAmount);
  assert.equal(await firstAmount.getAttribute('aria-describedby'), 'draft-error');
  await fill('Share for Traveler 3 · Three', '1.001');
  assert.equal(await error.count(), 0);
  assert.equal(await firstAmount.getAttribute('aria-invalid'), null);
  await fill('Share for Traveler 3 · Three', '1');
  await tap('Review expense');
  await error.waitFor();
  const language = page.locator('#language');
  await language.selectOption('es');
  const shares = page.locator('#draft [inputmode=decimal]');
  assert.deepEqual(await shares.evaluateAll(nodes => nodes.map(node => node.value)), ['1,023', '0,022', '', '1']);
  await shares.nth(1).fill('0.023');
  await language.selectOption('en');
  await tap('Review expense');
  await page.locator('#draft [role=alert]').waitFor();
  assert.equal(await page.getByRole('button', { name: 'Save expense' }).count(), 0);
  const badShare = page.getByLabel('Share for Traveler 1 · One');
  await focused(badShare);
  assert.equal(await badShare.getAttribute('aria-invalid'), 'true');
  for (const invalid of ['abc', '0.0225']) {
    await badShare.fill(invalid);
    await tap('Review expense');
    await focused(badShare);
    assert.equal(await badShare.getAttribute('aria-invalid'), 'true');
    assert.equal(await badShare.getAttribute('aria-describedby'), 'draft-error');
    assert.equal(await page.getByRole('button', { name: 'Save expense' }).count(), 0);
  }
  await fill('Share for Traveler 1 · One', '0.024');
  assert.equal(await badShare.getAttribute('aria-invalid'), null);
  assert.equal(await page.locator('#draft-error').count(), 0);
  await fill('Share for Traveler 1 · One', '0.023');
  await page.getByLabel('Benefits Traveler 2 · Two').check();
  await tap('Review expense');
  const draft = page.locator('#draft');
  await draft.getByText(/Paid by · Traveler 2/).waitFor();
  assert.match(await draft.innerText(), /1\.023/);
  assert.match(await draft.innerText(), /Benefits · Traveler 2 · Two/);
  assert.equal((await plans.load('host', trip.tripId)).trip.expenses.length, 0);
  await tap('Edit expense');
  assert.equal(await payer.inputValue(), trip.participants[1].id);
  await fill('Description', 'Ferry fare');
  await tap('Review expense');
  await tap('Save expense');
  await text('Revision 2');
  await text('Ferry fare');
  const { expenses } = (await plans.load('host', trip.tripId)).trip;
  assert.equal(expenses.length, 1);
  assert.equal(expenses[0].payerId, trip.participants[1].id);
  assert.deepEqual(expenses[0].allocations.map(a => a.amountMinor), [23, 1000]);
  assert.deepEqual(expenses[0].beneficiaryIds, [trip.participants[1].id]);
  assert.equal(expenses[0].reimburse, false);
});

test('route-only editors can watch scenario revisions but cannot see or submit an undo of spending', async t => {
  const { trip, post, sessions } = await fixture(t);
  const { tripId } = trip;
  const permissions = { spending: false, reservations: true };
  const invitation = await access.issueInvitation('host', tripId, { recipientUid: 'route', role: 'editor', permissions });
  await access.redeemInvitation('route', tripId, invitation.code);
  sessions.set('route', { token: 'route', tripId });
  const load = async () => {
    const response = await post('route', { action: 'load' });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.doesNotMatch(JSON.stringify(result), /selectedScenario|relaxed|autumn|estimateMinor|amountMinor/);
    return result;
  };
  const before = await load();
  const { scope } = before;
  const waiting = post('route', { action: 'watch', scope, input: { role: 'editor', revision: trip.revision } });
  const visitId = trip.days[0].visits[0].visitId;
  const price = { key: 'price', base: baseOf(trip),
    operation: { type: 'edit', visitId, changes: { estimateMinor: 5000 } } };
  await assert.rejects(plans.apply('partner', tripId, price), /Unexpected record fields/);
  await plans.apply('host', tripId, price);
  assert.equal((await plans.load('partner', tripId)).trip.undo, 'edit');
  const wake = await waiting;
  assert.equal(wake.status, 200);
  assert.deepEqual(await wake.json(), { changed: true });
  const updated = await load();
  assert.equal(updated.trip.revision, trip.revision + 1);
  assert.equal(updated.trip.undo, null);
  const preview = rights => access.withTrip('host', tripId, 'owner',
    context => previewGuest(context, 'editor', rights));
  assert.deepEqual((await preview(permissions)).trip, updated.trip);
  assert.equal((await preview({ ...permissions, spending: true })).trip.undo, 'edit');
  const apply = input => post('route', { action: 'apply', scope, input });
  const forged = { key: 'undo-cost', base: baseOf(updated.trip), operation: { type: 'undo' } };
  assert.ok([403, 409].includes((await apply(forged)).status));
  const owner = async () => (await plans.load('host', tripId)).trip;
  assert.equal((await owner()).days[0].visits[0].estimateMinor, 5000);
  assert.equal((await owner()).revision, updated.trip.revision);
  const complete = { key: 'completed', base: baseOf(updated.trip), operation: {
    type: 'complete', visitId: trip.days[0].visits[1].visitId, actualDate: trip.days[0].date,
  } };
  for (const key of ['completed', 'completed', 'same-fact']) {
    const response = await apply({ ...complete, key, base: key === 'same-fact' ? baseOf(await owner()) : complete.base });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).trip.undo, null);
  }
  const current = await owner();
  assert.equal(current.routeUndo.previous.estimateMinor, 200);
  await plans.apply('partner', tripId, { ...forged, base: baseOf(current) });
  assert.equal((await owner()).days[0].visits[0].estimateMinor, 200);
  assert.deepEqual((await owner()).visitFacts, current.visitFacts);
});

test('another day’s booking permits a scoped delay preview and approval without exposing the booking', async t => {
  const dinner = dinnerTrip();
  dinner.days[0].visits.at(-1).fixed = true;
  let local = updateTrip(dinner, { endDate: endDateFor(dinner.startDate, 3) });
  const [, second, last] = local.days;
  local = addVisit(local, second.dayId, { name: 'Park', timeZone: 'UTC', durationMinutes: 10 });
  local.days[1].visits.reverse();
  local = addVisit(local, last.dayId, { name: 'Garden', timeZone: 'UTC', durationMinutes: 15 });
  local = addVisit(local, last.dayId, { name: 'Ferry', timeZone: 'UTC', durationMinutes: 30 });
  local = configureRoute(local, { days: [{ dayId: last.dayId, origin: 'Pier', startTime: '14:00', timeZone: 'UTC' }] });
  Object.assign(local.reservations[0], { dayId: last.dayId, date: last.date,
    visitId: local.days[2].visits.at(-1).visitId, time: '15:47', amountMinor: 98321 });
  const { trip, post, phone } = await fixture(t, { local });
  const grant = await access.issueInvitation('host', trip.tripId, { recipientUid: 'partner', role: 'editor' });
  await access.redeemInvitation('partner', trip.tripId, grant.code);
  const { scope, trip: view } = await (await post('partner', { action: 'load' })).json();
  const allowed = value => value.days.map(day => Boolean(day.delay));
  assert.deepEqual(allowed(view), [true, true, false]);
  assert.deepEqual(view.days.map(day => day.scheduleEditable !== false), [true, true, false]);
  const preview = await access.withTrip('host', trip.tripId, 'owner', ctx =>
    previewGuest(ctx, 'editor', { spending: false, reservations: false }));
  assert.deepEqual(preview.trip, view);
  const hidden = /Not a shared reference|15:47|98321|reservation|attendee|providerReference|incomplete|minor/i;
  assert.doesNotMatch(JSON.stringify(view), hidden);
  const { page } = await phone('partner');
  assert.deepEqual(await page.getByRole('button', { name: /Compare after a delay/ }).allTextContents(),
    ['Compare after a delay', 'Compare after a delay']);
  assert.equal(await page.getByRole('button', { name: 'Move Garden' }).count(), 0);
  await page.getByText('Schedule changes are unavailable on this day.', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Move Lookout' }).click();
  const targets = page.getByRole('combobox', { name: 'Move to day' });
  assert.deepEqual(await targets.locator('option').allTextContents(), ['Day 1', 'Day 2']);
  await page.getByRole('button', { name: 'Cancel draft', exact: true }).click();
  const base = baseOf(trip);
  const query = { dayId: trip.days[0].dayId, baseTime: '17:20', delayMinutes: 50 };
  const compare = query => post('partner', { action: 'delay', scope, input: { base, query } });
  const response = await compare(query);
  assert.equal(response.status, 200);
  const report = await response.json();
  assert.equal(report.target, 'Dinner');
  assert.doesNotMatch(JSON.stringify(report), /Ferry|Garden|Museum|Park/);
  assert.doesNotMatch(JSON.stringify(report), hidden);
  const candidateId = report.options[0].candidateId;
  const apply = query => post('partner', { action: 'apply', scope, input: { key: 'allowed-day',
    operation: { type: 'approveDelay', candidateId, query }, base } });
  const protectedDay = { ...query, dayId: last.dayId };
  assert.equal((await compare(protectedDay)).status, 422);
  assert.equal((await apply(protectedDay)).status, 422);
  for (const replayed of [false, true]) {
    const result = await apply(query);
    assert.equal(result.status, 200);
    const saved = await result.json();
    assert.equal(saved.replayed, replayed);
    assert.doesNotMatch(JSON.stringify(saved), hidden);
  }
  const owner = (await plans.load('host', trip.tripId)).trip;
  assert.deepEqual(owner.reservations, trip.reservations);
  assert.deepEqual(owner.days.slice(1), trip.days.slice(1));
});

function scheduleTrip() {
  let trip = museumWeekend();
  const [first, second] = trip.days;
  Object.assign(first.visits[0], { time: '09:00', timeZone: 'UTC', city: 'Harbor', location: 'Green pier',
    mode: 'walking', durationMinutes: 30 });
  return addVisit(trip, second.dayId, { name: 'Park', time: '11:00', timeZone: 'UTC', durationMinutes: 60 });
}

function scheduleInput(trip, patch = {}) {
  return {
    base: baseOf(trip), dayId: trip.days[1].dayId, visitId: trip.days[0].visits[0].visitId,
    changes: { time: '11:10', timeZone: 'Europe/London', durationMinutes: 30, location: 'South pier',
      city: 'Town', mode: 'bus' }, ...patch,
  };
}

test('shared schedule review binds the caller, membership, trip, exact patch, warnings and revision', async t => {
  const { trip, post, sessions } = await fixture(t, { local: scheduleTrip() });
  const { tripId } = trip;
  const input = scheduleInput(trip);
  const scopeFor = async uid => (await (await post(uid, { action: 'load' })).json()).scope;
  const scope = await scopeFor('partner');
  const review = (input, identity = 'partner', token = scope) =>
    post(identity, { action: 'reviewSchedule', scope: token, input });
  const response = await review(input);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.deepEqual(result.blockers, []);
  assert.ok(result.warnings.some(text => /time zone/.test(text)));
  assert.doesNotMatch(JSON.stringify(result), /note|participant|Private|budget|revision|estimateMinor|expenseId/i);
  const operation = { ...result.operation, confirmed: true };
  const apply = (op, uid = 'partner', token = scope, key = 'schedule') => post(uid, {
    action: 'apply', scope: token, input: { key, base: input.base, operation: op },
  });
  assert.equal((await review(input, 'reader', await scopeFor('reader'))).status, 403);
  assert.equal((await apply(operation, 'reader', await scopeFor('reader'))).status, 403);
  assert.equal((await apply(operation, 'host', await scopeFor('host'))).status, 409);
  for (const changes of [{ fixed: false }, { note: 'New note' }, { estimateMinor: 1 }, { trip }, { mode: 'space' }]) {
    assert.ok([400, 422].includes((await review({ ...input, changes })).status));
  }
  for (const altered of [
    { ...operation, dayId: trip.days[0].dayId },
    { ...operation, changes: { ...operation.changes, city: 'Village' } },
    { ...operation, confirmed: false }, { ...operation, review: '' }, { ...operation, trip },
    { type: 'edit', visitId: input.visitId, changes: { time: '22:00' }, confirmed: true },
  ]) assert.ok([400, 409, 422].includes((await apply(altered)).status));
  assert.deepEqual((await plans.load('host', tripId)).trip, trip);
  const saved = await (await apply(operation)).json();
  assert.equal(saved.trip.revision, trip.revision + 1);
  assert.equal(saved.trip.days[1].visits[1].visitId, input.visitId);
  assert.equal(saved.trip.days[1].visits[1].mode, 'bus');
  assert.equal(saved.trip.undo, 'edit');
  const again = await (await apply(operation)).json();
  assert.equal(again.replayed, true);
  assert.deepEqual(again.trip, saved.trip);
  assert.equal((await apply(operation, 'partner', scope, 'new-key')).status, 409);
  assert.equal((await review(input)).status, 409);
  assert.equal((await apply({ ...operation, dayId: trip.days[0].dayId })).status, 409);
  const original = await plans.load('host', tripId);
  assert.deepEqual(original.trip.days[1].visits[1], { ...trip.days[0].visits[0], ...input.changes });
  const undo = await post('partner', { action: 'apply', scope, input: {
    key: 'undo-schedule', base: baseOf(saved.trip), operation: { type: 'undo' },
  } });
  assert.equal(undo.status, 200);
  assert.deepEqual((await plans.load('host', tripId)).trip.days, trip.days);
  const nextTrip = (await plans.migrate('host', scheduleTrip())).trip;
  const grant = await access.issueInvitation('host', nextTrip.tripId, { recipientUid: 'partner', role: 'editor' });
  await access.redeemInvitation('partner', nextTrip.tripId, grant.code);
  sessions.get('partner').tripId = nextTrip.tripId;
  assert.equal((await apply(operation)).status, 403);
  assert.equal((await review(input, 'partner', await scopeFor('partner'))).status, 409);
  assert.deepEqual((await plans.load('host', nextTrip.tripId)).trip, nextTrip);
});

test('shared schedule previews, writes and replays fail after downgrade, replacement and revocation', async t => {
  const { trip, post } = await fixture(t, { local: scheduleTrip() });
  const { tripId } = trip;
  const input = scheduleInput(trip);
  const load = async () => (await (await post('partner', { action: 'load' })).json()).scope;
  const scope = await load();
  const review = current => post('partner', { action: 'reviewSchedule', scope: current, input });
  const operation = { ...(await (await review(scope)).json()).operation, confirmed: true };
  const apply = current => post('partner', {
    action: 'apply', scope: current, input: { key: 'update', base: input.base, operation },
  });
  for (const role of ['viewer', 'editor']) {
    const grant = await access.issueInvitation('host', tripId, { recipientUid: 'partner', role });
    await access.redeemInvitation('partner', tripId, grant.code);
    const current = await load();
    assert.notEqual(scope, current);
    assert.equal((await review(scope)).status, 403);
    assert.equal((await apply(scope)).status, 403);
    assert.equal((await apply(current)).status, role === 'viewer' ? 403 : 409);
  }
  const current = await load();
  const next = await (await review(current)).json();
  const save = () => post('partner', { action: 'apply', scope: current,
    input: { key: 'new', base: input.base, operation: { ...next.operation, confirmed: true } } });
  assert.equal((await save()).status, 200);
  await access.revoke('host', tripId, 'partner');
  assert.equal((await save()).status, 403);
  assert.equal((await review(current)).status, 403);
  assert.equal((await plans.load('host', tripId)).trip.revision, trip.revision + 1);
});

test('shared schedule protects locked and reserved visits and keeps private costs out of reviews', async t => {
  const local = dinnerTrip();
  const booked = local.reservations[0];
  const day = local.days.find(row => row.dayId === booked.dayId);
  const other = day.visits.find(item => item.visitId !== booked.visitId);
  Object.assign(other, { fixed: true, time: '08:00', durationMinutes: 15 });
  const { trip, post } = await fixture(t, { local });
  const grant = await access.issueInvitation('host', trip.tripId, { recipientUid: 'partner', role: 'editor',
    permissions: { spending: false, reservations: true } });
  await access.redeemInvitation('partner', trip.tripId, grant.code);
  const { scope } = await (await post('partner', { action: 'load' })).json();
  for (const visitId of [booked.visitId, other.visitId]) {
    const input = { base: baseOf(trip), dayId: day.dayId, visitId, changes: { time: '16:20' } };
    const reply = await post('partner', { action: 'reviewSchedule', scope, input });
    assert.equal(reply.status, 422);
    assert.deepEqual(await reply.json(), {});
    for (const operation of [
      { type: 'edit', visitId, changes: { name: 'Replacement' }, confirmed: true },
      { type: 'move', visitId, dayId: day.dayId, confirmed: true },
    ]) await assert.rejects(plans.apply('partner', trip.tripId, { key: crypto.randomUUID(), base: input.base, operation }));
  }
  assert.deepEqual((await plans.load('host', trip.tripId)).trip, trip);
});

test('shared schedule denies a restricted venue edit that would discard a protected zero fare', async t => {
  const local = scheduleTrip();
  const { dayId, visits: [visit] } = local.days[0];
  const { trip, post } = await fixture(t, { local: configureRoute(local, {
    days: [{ dayId, origin: 'Harbor' }],
    legs: [{ dayId, fromId: null, toId: visit.visitId, mode: 'walking', minutes: 10, estimateMinor: 0 }],
  }) });
  const grant = await access.issueInvitation('host', trip.tripId, { recipientUid: 'partner', role: 'editor' });
  await access.redeemInvitation('partner', trip.tripId, grant.code);
  const { scope } = await (await post('partner', { action: 'load' })).json();
  const reply = await post('partner', { action: 'reviewSchedule', scope,
    input: scheduleInput(trip, { dayId, changes: { location: 'South' } }) });
  assert.equal(reply.status, 422);
  assert.deepEqual(await reply.json(), {});
  assert.deepEqual((await plans.load('host', trip.tripId)).trip, trip);
});

async function confirmSchedule(device) {
  await device.tap('Review schedule');
  await device.page.getByLabel('I reviewed the scheduling warnings.').check();
  await device.tap('Save schedule');
}

test('shared schedule on a narrow WebKit phone reaches the owner and viewer once after a lost reply', async t => {
  const { trip, phone } = await fixture(t, { local: scheduleTrip() });
  const browser = await webkit.launch();
  t.after(() => browser.close());
  const editor = await phone('partner', browser, 320);
  const { page, tap, fill } = editor;
  const owner = await phone('host'), reader = await phone('reader');
  const writes = [];
  await page.route('**/shared/api', async route => {
    const body = route.request().postDataJSON();
    if (body.action !== 'apply') return route.continue();
    writes.push(body);
    const response = await route.fetch();
    if (writes.length === 1) return route.abort();
    return route.fulfill({ response });
  });
  await tap('Edit schedule Lookout');
  await page.getByLabel('Trip day').selectOption(trip.days[1].dayId);
  await fill('Local time', '12:10');
  await fill('Time zone', 'Europe/London');
  await fill('Duration in minutes', '25');
  await fill('Destination', 'South pier');
  await fill('City', 'Bay');
  await page.getByLabel('Transport').selectOption('bus');
  await tap('Review schedule');
  await editor.text('This activity overlaps another visit.');
  await editor.text('The time zone changed. Check the local time.');
  const draft = page.locator('#draft');
  assert.match(await draft.innerText(), /Green pier/);
  assert.match(await draft.innerText(), /South pier/);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const save = draft.getByRole('button', { name: 'Save schedule' });
  assert.ok(await save.isDisabled());
  assert.equal(writes.length, 0);
  await page.getByLabel('I reviewed the scheduling warnings.').check();
  await save.evaluate(element => { element.click(); element.click(); });
  await editor.text('Revision 2');
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[0], writes[1]);
  for (const device of [owner, editor, reader]) {
    await device.text('Revision 2');
    const section = device.page.locator('#plan section').filter({ hasText: 'Day 2' }).first();
    const details = await section.locator('article').filter({ hasText: 'Lookout' }).innerText();
    for (const part of ['12:10', '25 min', 'Europe/London', 'South pier', 'Bay', 'Bus']) assert.ok(details.includes(part), part);
    assert.ok(await device.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  assert.equal(await reader.page.getByRole('button', { name: /Edit schedule|Move |Rename / }).count(), 0);
  assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0);
  await owner.page.reload();
  await owner.text('Revision 2');
  const { trip: current } = await plans.load('host', trip.tripId);
  assert.equal(current.days[1].visits.at(-1).visitId, trip.days[0].visits[0].visitId);
  assert.equal(current.revision, 2);
});

test('shared schedule compares a stale preview with newer time zones and preserves untouched fields', async t => {
  const { trip, phone } = await fixture(t, { local: scheduleTrip() });
  const editor = await phone('partner'), owner = await phone('host');
  await editor.tap('Edit schedule Lookout');
  await editor.page.getByLabel('Transport').selectOption('cycling');
  await editor.tap('Review schedule');
  await editor.page.getByLabel('I reviewed the scheduling warnings.').check();
  await owner.tap('Edit schedule Lookout');
  await owner.fill('Time zone', 'Europe/Paris');
  await owner.fill('Destination', 'North pier');
  await confirmSchedule(owner);
  await editor.text('Revision 2');
  await editor.text('The saved schedule changed. Compare before reviewing again.');
  assert.equal(await editor.page.getByRole('button', { name: 'Save schedule' }).count(), 0);
  await editor.tap('Compare with latest');
  assert.equal(await editor.page.getByLabel('Time zone').inputValue(), 'Europe/Paris');
  assert.equal(await editor.page.getByLabel('Destination').inputValue(), 'North pier');
  assert.equal(await editor.page.getByLabel('Transport').inputValue(), 'cycling');
  await editor.tap('Review schedule');
  const consent = editor.page.getByLabel('I reviewed the scheduling warnings.');
  assert.ok(!await consent.isChecked());
  await consent.check();
  await editor.tap('Save schedule');
  await owner.text('Revision 3');
  const { trip: current } = await plans.load('host', trip.tripId);
  const visit = current.days[0].visits[0];
  assert.deepEqual([visit.location, visit.timeZone, visit.mode], ['North pier', 'Europe/Paris', 'cycling']);
});

test('shared schedule cannot recreate a removed stop, edit a fixed visit or submit after revocation', async t => {
  const local = scheduleTrip();
  Object.assign(local.days[0].visits[1], { fixed: true, time: '13:00', durationMinutes: 20 });
  const { phone, trip } = await fixture(t, { local });
  const editor = await phone('partner'), owner = await phone('host');
  assert.equal(await editor.page.getByRole('button', { name: /Edit schedule Gallery|Move Gallery|Rename Gallery/ }).count(), 0);
  await owner.tap('Add activity for day 2');
  await owner.fill('Activity name', 'Market');
  await owner.tap('Save activity');
  await editor.tap('Edit schedule Market');
  await editor.fill('City', 'East');
  await editor.tap('Review schedule');
  await editor.page.getByRole('button', { name: 'Save schedule' }).waitFor();
  await owner.tap('Undo last edit');
  await owner.tap('Confirm undo');
  await editor.text('This activity is no longer editable. Cancel and check the latest itinerary.');
  assert.equal(await editor.page.getByRole('button', { name: /Save schedule|Compare with latest/ }).count(), 0);
  await editor.tap('Cancel draft');
  await editor.tap('Edit schedule Lookout');
  await editor.fill('Destination', 'Another pier');
  await editor.tap('Review schedule');
  await editor.page.getByRole('button', { name: 'Save schedule' }).waitFor();
  await access.revoke('host', trip.tripId, 'partner');
  await editor.text('Access ended');
  assert.doesNotMatch(await editor.page.locator('body').innerText(), /Another pier|Lookout|Market|Save schedule/);
  assert.equal((await plans.load('host', trip.tripId)).trip.revision, trip.revision + 2);
});

test('shared schedule can repair an invalid draft after a connection failure and cannot override a locked stop', async t => {
  const local = scheduleTrip();
  local.days[1].visits[0].fixed = true;
  const { trip, phone } = await fixture(t, { local });
  const editor = await phone('partner');
  let fail = true;
  await editor.page.route('**/shared/api', route => {
    if (fail && route.request().postDataJSON().action === 'reviewSchedule') {
      fail = false;
      return route.fulfill({ status: 503, body: '{}' });
    }
    return route.continue();
  });
  await editor.tap('Edit schedule Lookout');
  await editor.fill('Time zone', 'Wrong/Zone');
  await editor.tap('Review schedule');
  await editor.text('Could not review the schedule. Reconnect and try again.');
  await editor.tap('Review schedule');
  await editor.text('Check your details or ask the owner about protected stops.');
  await editor.fill('Time zone', 'UTC');
  await editor.fill('Local time', '11:10');
  await editor.page.getByLabel('Trip day').selectOption(trip.days[1].dayId);
  await editor.tap('Review schedule');
  await editor.text('This schedule conflicts with a protected stop.');
  assert.equal(await editor.page.getByRole('button', { name: 'Save schedule' }).count(), 0);
  await editor.tap('Edit details');
  await editor.fill('Local time', '13:10');
  await confirmSchedule(editor);
  await editor.text('Revision 2');
  const current = (await plans.load('host', trip.tripId)).trip;
  assert.equal(current.days[1].visits[1].time, '13:10');
  assert.deepEqual(current.days[1].visits[0], trip.days[1].visits[0]);
});

test('shared schedule reconnect clears stale approval and a role downgrade clears the draft', async t => {
  const { phone, trip } = await fixture(t, { local: scheduleTrip() });
  const editor = await phone('partner'), owner = await phone('host');
  await editor.tap('Edit schedule Lookout');
  await editor.fill('Destination', 'Old jetty');
  await editor.tap('Review schedule');
  await editor.page.getByLabel('I reviewed the scheduling warnings.').check();
  await editor.context.setOffline(true);
  await editor.text('Reconnect to review or save this schedule.');
  assert.ok(await editor.page.getByRole('button', { name: 'Save schedule' }).isDisabled());
  await owner.tap('Rename Lookout');
  await owner.fill('Activity name', 'Upper deck');
  await owner.tap('Save activity');
  await owner.text('Revision 2');
  await editor.context.setOffline(false);
  await editor.text('The saved schedule changed. Compare before reviewing again.');
  await editor.tap('Compare with latest');
  assert.equal(await editor.page.getByLabel('Destination').inputValue(), 'Old jetty');
  await editor.tap('Review schedule');
  const consent = editor.page.getByLabel('I reviewed the scheduling warnings.');
  assert.ok(!await consent.isChecked());
  const grant = await access.issueInvitation('host', trip.tripId, { recipientUid: 'partner', role: 'viewer' });
  await access.redeemInvitation('partner', trip.tripId, grant.code);
  await editor.text('Access ended');
  assert.doesNotMatch(await editor.page.locator('body').innerText(), /Old jetty|Upper deck|Save schedule/);
  await editor.page.reload({ waitUntil: 'domcontentloaded' });
  await editor.text('viewer');
  assert.equal(await editor.page.getByRole('button', { name: /Edit schedule|Move |Rename / }).count(), 0);
  assert.equal((await plans.load('host', trip.tripId)).trip.revision, 2);
});

test('the owner can still rename a fixed stop without changing its schedule', async t => {
  const local = scheduleTrip();
  const stop = local.days[0].visits[1];
  Object.assign(stop, { fixed: true, time: '13:00', durationMinutes: 20 });
  const { phone, trip, post } = await fixture(t, { local });
  const grant = await access.issueInvitation('host', trip.tripId, { recipientUid: 'partner', role: 'editor' });
  await access.redeemInvitation('partner', trip.tripId, grant.code);
  const owner = await phone('host');
  const guest = await phone('partner');
  const blocked = { name: /Edit schedule Gallery|Move Gallery/ };
  assert.equal(await owner.page.getByRole('button', blocked).count(), 0);
  assert.equal(await guest.page.getByRole('button', { name: /Rename Gallery/ }).count(), 0);
  assert.equal(await owner.page.getByRole('button', { name: 'Rename Gallery' }).count(), 1);
  await owner.tap('Rename Gallery');
  await owner.fill('Activity name', 'Riverside gallery');
  await owner.tap('Save activity');
  await guest.text('Riverside gallery');
  assert.equal(await guest.page.getByRole('button', { name: /Rename Riverside gallery/ }).count(), 0);
  const { trip: updated } = await plans.load('host', trip.tripId);
  assert.deepEqual(updated.days[0].visits[1], { ...trip.days[0].visits[1], name: 'Riverside gallery' });
  assert.equal(updated.revision, trip.revision + 1);
  const button = { name: 'Undo last edit', exact: true };
  assert.equal(await owner.page.getByRole('button', button).count(), 1);
  assert.equal(await guest.page.getByRole('button', button).count(), 0);
  await guest.page.reload();
  await guest.text('Revision 2');
  assert.equal(await guest.page.getByRole('button', button).count(), 0);
  const latest = await (await post('partner', { action: 'load' })).json();
  assert.equal(latest.trip.undo, null);
  const denied = await post('partner', { action: 'apply', scope: latest.scope,
    input: { key: 'locked-name', base: baseOf(updated), operation: { type: 'undo' } } });
  assert.equal(denied.status, 409);
  assert.deepEqual(await denied.json(), {});
  assert.deepEqual((await plans.load('host', trip.tripId)).trip, updated);
  await owner.tap('Undo last edit');
  await owner.tap('Confirm undo');
  await guest.text('Revision 3');
  assert.deepEqual((await plans.load('host', trip.tripId)).trip.days, trip.days);
});

test('shared schedule keeps the actual booked slot protected after an owner moves the visit', async t => {
  const local = scheduleTrip();
  const [first, second] = local.days;
  const bookedId = second.visits[0].visitId;
  const booked = saveReservation(local, {
    visitId: bookedId, dayId: second.dayId, date: second.date, time: '11:00', timeZone: 'UTC',
    attendeeIds: [local.participants[0].id], status: 'confirmed', deadline: '',
    amountMinor: 0, depositMinor: 0, penaltyMinor: 0, feeMinor: 0, providerReference: 'Private code', paymentIds: [],
  });
  const { trip, phone } = await fixture(t, { local: moveVisit(booked, bookedId, first.dayId, { confirmed: true }) });
  const editor = await phone('partner');
  await editor.tap('Edit schedule Lookout');
  await editor.fill('Local time', '11:15');
  await editor.page.getByLabel('Trip day').selectOption(second.dayId);
  await editor.tap('Review schedule');
  await editor.text('This schedule conflicts with a protected stop.');
  assert.equal(await editor.page.getByRole('button', { name: 'Save schedule' }).count(), 0);
  await editor.tap('Edit details');
  await editor.page.getByLabel('Trip day').selectOption(first.dayId);
  await confirmSchedule(editor);
  await editor.text('Revision 2');
  const saved = (await plans.load('host', trip.tripId)).trip;
  assert.equal(saved.days[0].visits[0].time, '11:15');
  assert.deepEqual(saved.reservations, trip.reservations);
  assert.deepEqual(saved.days[0].visits.at(-1), trip.days[0].visits.at(-1));
});

for (const action of ['compare', 'approve', 'replay']) {
  test('a later protected booking preserves delay ' + action + ' semantics and current membership checks', async t => {
    const local = dinnerTrip();
    const [record] = local.reservations;
    local.days[0].visits.find(visit => visit.visitId === record.visitId).fixed = true;
    delete local.reservations;
    const { post, trip } = await fixture(t, { local });
    const { tripId } = trip;
    const grant = await access.issueInvitation('host', tripId, { recipientUid: 'partner', role: 'editor' });
    await access.redeemInvitation('partner', tripId, grant.code);
    const { scope } = await (await post('partner', { action: 'load' })).json();
    const base = baseOf(trip);
    const query = { dayId: record.dayId, baseTime: '17:20', delayMinutes: 50 };
    const compare = base => post('partner', { action: 'delay', scope, input: { base, query } });
    const report = await (await compare(base)).json();
    const operation = { type: 'approveDelay', candidateId: report.options[0].candidateId, query };
    const request = { base, operation, key: 'delay-choice' };
    const apply = input => post('partner', { action: 'apply', scope, input });
    if (action === 'replay') {
      const saved = await apply(request);
      assert.equal(saved.status, 200);
      await saved.body.cancel();
    }
    const library = createLibrary({ db, access, ownerUid: 'host', pilotTripId: tripId });
    const current = (await plans.load('host', tripId)).trip;
    const { trip: updated } = await library({ uid: 'host', token: 'host' }, {
      action: 'save', expectedRevision: current.revision, trip: { ...current, reservations: [record] },
    });
    if (action === 'replay') {
      const retry = await apply(request);
      assert.equal(retry.status, 200);
      const response = await retry.json();
      assert.equal(response.replayed, true);
      assert.equal(response.trip.revision, updated.revision);
      assert.equal(response.trip.days[0].delay, null);
      assert.doesNotMatch(JSON.stringify(response), /reservation|Not a shared reference|amountMinor/i);
      assert.equal((await apply({ ...request, base: baseOf(updated) })).status, 409);
    } else {
      const stale = action === 'compare' ? await compare(base) : await apply(request);
      assert.equal(stale.status, 409);
      assert.doesNotMatch(await stale.text(), /reservation|Not a shared reference/i);
    }
    assert.equal((await compare(baseOf(updated))).status, 422);
    assert.equal((await apply({ ...request, key: 'fresh', base: baseOf(updated) })).status, 422);
    assert.deepEqual((await plans.load('host', tripId)).trip, updated);
    const receipts = await db.collection('trips').doc(tripId).collection('requests').get();
    assert.equal(receipts.size, action === 'replay' ? 1 : 0);
    await access.revoke('host', tripId, 'partner');
    assert.equal((await compare(base)).status, 403);
    assert.equal((await apply(request)).status, 403);
    const replacement = await access.issueInvitation('host', tripId, { recipientUid: 'partner', role: 'editor' });
    await access.redeemInvitation('partner', tripId, replacement.code);
    assert.equal((await apply(request)).status, 403);
  });
}

test('only the owner can record and reverse a settlement, even on replay or after revocation', async t => {
  const { post, trip } = await fixture(t, { local: threePayments(true) });
  const load = async uid => (await post(uid, { action: 'load' })).json();
  const owner = await load('host'), guest = await load('partner'), viewer = await load('reader');
  const values = view => view.trip.balances.accounts.map(person => person.balanceMinor);
  assert.deepEqual(values(owner), [100, 100, -200]);
  assert.deepEqual(values(guest), [300, 0, -300]);
  const fromId = trip.participants[2].id, toId = trip.participants[0].id;
  const settlement = { fromId, toId, amountMinor: 100, currency: 'EUR', settlementId: 'first-transfer' };
  const operation = { type: 'settlement', settlement };
  const request = { key: 'record-one', base: baseOf(trip), operation };
  const apply = (uid, user, input) => post(uid, { action: 'apply', scope: user.scope, input });
  const send = input => apply('host', owner, input);
  for (const [uid, user] of [['partner', guest], ['reader', viewer]]) {
    assert.equal((await apply(uid, user, request)).status, 403);
  }
  for (const patch of [{ amountMinor: 101 }, { amountMinor: -1 }, { currency: 'JPY' }, { fromId: 'shared-fund' }]) {
    const invalid = { ...operation, settlement: { ...settlement, ...patch } };
    assert.equal((await send({ ...request, operation: invalid })).status, 422);
  }
  const original = (await plans.load('host', trip.tripId)).trip;
  const first = await send(request);
  assert.equal(first.status, 200);
  await first.body.cancel();
  const retry = await (await send(request)).json();
  assert.equal(retry.replayed, true);
  assert.equal(retry.trip.settlements.length, 1);
  assert.deepEqual(values(retry), [0, 100, -100]);
  const repeated = await send({ ...request, key: 'resubmitted', base: baseOf(retry.trip) });
  assert.equal(repeated.status, 200);
  assert.equal((await repeated.json()).trip.revision, retry.trip.revision);
  assert.equal((await send({ ...request, key: 'stale' })).status, 409);
  assert.equal((await send({ ...request, operation: { ...operation, settlement: { ...settlement, amountMinor: 1 } } })).status, 409);
  const newer = await load('partner');
  assert.deepEqual(newer.trip.balances, guest.trip.balances);
  assert.deepEqual(newer.trip.spending, guest.trip.spending);
  assert.doesNotMatch(JSON.stringify(newer), /first-transfer|settlements|Private entry|refund/i);
  const preview = await access.withTrip('host', trip.tripId, 'owner',
    scope => previewGuest(scope, 'editor', { spending: true, reservations: true, spendingVersion: 2 }));
  assert.deepEqual(preview.trip, newer.trip);
  const undo = { key: 'reverse-one', base: baseOf(retry.trip), operation: {
    type: 'reverseSettlement', settlementId: settlement.settlementId,
  } };
  assert.equal((await apply('partner', guest, undo)).status, 403);
  await access.revoke('host', trip.tripId, 'partner');
  assert.equal((await apply('partner', guest, request)).status, 403);
  assert.equal((await apply('partner', guest, undo)).status, 403);
  for (const replayed of [false, true]) {
    const response = await send(undo);
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.replayed, replayed);
    assert.deepEqual(values(result), values(owner));
    assert.ok(result.trip.settlements[0].reversed);
  }
  const saved = (await plans.load('host', trip.tripId)).trip;
  assert.equal(saved.revision, original.revision + 2);
  assert.deepEqual(saved.expenses, original.expenses);
  assert.deepEqual(saved.reservations, original.reservations);
  assert.equal(saved.currentVersionId, original.currentVersionId);
});

test('the owner planner rejects overpayments and attempts to erase settlement history', async t => {
  const { trip } = await fixture(t, { local: threePayments() });
  const library = createLibrary({ db, access, ownerUid: 'host', pilotTripId: trip.tripId });
  const save = next => library({ uid: 'host', token: 'host' }, { action: 'save', trip: next, expectedRevision: next.revision });
  const entry = { settlementId: 'entry', fromId: trip.participants[2].id, toId: trip.participants[0].id,
    currency: 'EUR', amountMinor: 300, reversed: false };
  await assert.rejects(save({ ...trip, settlements: [{ ...entry, amountMinor: 301 }] }), /outstanding/);
  const { trip: saved } = await save({ ...trip, settlements: [entry] });
  await assert.rejects(save({ ...saved, settlements: [] }));
  await assert.rejects(save({ ...saved, settlements: [{ ...entry, amountMinor: 299 }] }));
  assert.deepEqual((await plans.load('host', trip.tripId)).trip, saved);
});

test('a protected venue change keeps the itinerary editor signed in and the draft available', async t => {
  const { trip, phone } = await fixture(t, { local: dinnerTrip() });
  const grant = await access.issueInvitation('host', trip.tripId, { recipientUid: 'partner', role: 'editor' });
  await access.redeemInvitation('partner', trip.tripId, grant.code);
  const { page, tap, fill } = await phone('partner');
  await tap('Rename Lookout');
  await fill('Activity name', 'Overlook');
  const reply = page.waitForResponse(response => response.url().endsWith('/shared/api')
    && response.request().postDataJSON()?.action === 'apply');
  await tap('Save activity');
  assert.equal((await reply).status(), 422);
  await page.getByText(/affects protected details/i).waitFor();
  assert.equal(await page.getByLabel('Activity name').inputValue(), 'Overlook');
  assert.doesNotMatch(await page.locator('body').innerText(), /Access ended|Not a shared reference|19:30 UTC/);
  await tap('Cancel draft');
  await tap('Add activity for day 2');
  await fill('Activity name', 'Walk');
  await tap('Save activity');
  await page.getByText('Walk', { exact: true }).first().waitFor();
  const next = (await plans.load('host', trip.tripId)).trip;
  assert.deepEqual(next.routeData.legs, trip.routeData.legs);
  assert.deepEqual(next.reservations, trip.reservations);
});

async function olderActivity(t) {
  const { trip, phone } = await fixture(t);
  const { tripId } = trip;
  let latest = trip;
  const rename = async () => {
    latest = (await plans.apply('host', tripId, {
      key: 'rename-' + latest.revision, base: baseOf(latest),
      operation: { type: 'edit', visitId: trip.days[0].visits[0].visitId, changes: { name: 'Stop ' + latest.revision } },
    })).trip;
  };
  for (let i = 0; i < 9; i++) await rename();
  const { page, tap, text, fill } = await phone('partner');
  await tap('Change history');
  const panel = page.getByRole('region', { name: 'Trip history' });
  const filter = panel.getByLabel('Filter changes');
  await filter.selectOption('itinerary');
  await panel.getByText('Revision 10 · Owner').waitFor();
  return { page, panel, filter, tap, text, fill, rename };
}

test('live changes preserve an older activity history page, filter and focus through remote edits and a local save', async t => {
  const { page, panel, filter, tap, text, fill, rename } = await olderActivity(t);
  await tap('Older changes');
  await panel.getByText('Revision 2 · Owner').waitFor();
  await filter.focus();
  const previous = await panel.innerText();
  await rename();
  await text('Revision 11');
  assert.equal(await panel.count(), 1);
  assert.equal(await filter.inputValue(), 'itinerary');
  assert.ok(await filter.evaluate(node => node === document.activeElement));
  assert.equal(await panel.innerText(), previous);
  await tap('Rename Gallery');
  await fill('Activity name', 'Updated gallery');
  await tap('Save activity');
  await text('Revision 12');
  assert.equal(await panel.innerText(), previous);
  await tap('Latest changes');
  await panel.getByText('Revision 12 · Editor').waitFor();
  assert.equal(await filter.inputValue(), 'itinerary');
  await visibility(page, true);
  assert.equal(await panel.count(), 0);
  await visibility(page, false);
  await text('Confirmed');
  assert.equal(await panel.count(), 0);
});

test('an expired history page recovers at the latest entries of the same topic', async t => {
  const { page, panel, filter, tap } = await olderActivity(t);
  const seen = [];
  await page.route('**/shared/api', async route => {
    if (sharedAction(route.request()) === 'history') {
      const { input } = route.request().postDataJSON();
      seen.push(input.topic);
      if (input.before) return route.fulfill({ status: 409, json: {} });
    }
    return route.continue();
  });
  await tap('Older changes');
  await panel.getByText('History unavailable. Reload the latest changes.').waitFor();
  await tap('Latest changes');
  await panel.getByText('Revision 10 · Owner').waitFor();
  assert.equal(await filter.inputValue(), 'itinerary');
  assert.deepEqual(seen, ['itinerary', 'itinerary']);
});

test('a delayed activity history response keeps focus with the draft and cannot outlive revocation', { timeout: 20000 }, async t => {
  const { trip, phone } = await fixture(t);
  const { page, tap, text, fill } = await phone('partner');
  const gate = () => ({ arrived: Promise.withResolvers(), release: Promise.withResolvers(), sent: Promise.withResolvers() });
  let current = gate();
  await page.route('**/shared/api', async route => {
    if (sharedAction(route.request()) !== 'history') return route.continue();
    const block = current;
    const result = await route.fetch();
    block.arrived.resolve();
    await block.release.promise;
    await route.fulfill({ response: result }).catch(() => {});
    block.sent.resolve();
  });
  await tap('Change history');
  await current.arrived.promise;
  await plans.apply('host', trip.tripId, {
    key: 'live-rename', base: baseOf(trip),
    operation: { type: 'edit', visitId: trip.days[0].visits[0].visitId, changes: { name: 'Harbor' } },
  });
  await text('Revision 2');
  await tap('Rename Gallery');
  await fill('Activity name', 'Keep this draft');
  current.release.resolve();
  const panel = page.getByRole('region', { name: 'Trip history' });
  await panel.getByText('Revision 1 · Owner').waitFor();
  assert.ok(await page.getByLabel('Activity name').evaluate(node => node === document.activeElement));
  await tap('Cancel draft');
  current = gate();
  await tap('Latest changes');
  await current.arrived.promise;
  await access.revoke('host', trip.tripId, 'partner');
  await text('Access ended');
  current.release.resolve();
  await current.sent.promise;
  assert.equal(await panel.count(), 0);
  assert.doesNotMatch(await page.locator('body').innerText(), /Keep this draft|Revision 2 · Owner/);
});

for (const status of [409, 422, 503]) {
  test('history keeps its open page and filter after an interrupted save ' + status, async t => {
    const { page, panel, filter, tap, fill } = await olderActivity(t);
    await tap('Older changes');
    await panel.getByText('Revision 2 · Owner').waitFor();
    const previous = await panel.innerText();
    await page.route('**/shared/api', route => sharedAction(route.request()) === 'apply'
      ? route.fulfill({ status, json: {} }) : route.fallback());
    await tap('Rename Gallery');
    await fill('Activity name', 'Pending change');
    const reply = page.waitForResponse(response => sharedAction(response.request()) === 'apply');
    await tap('Save activity');
    assert.equal((await reply).status(), status);
    await page.locator(status === 503 ? '#status' : '#draft')
      .getByText(status === 503 ? /Pending|waiting|Offline|Retry/i : /plan changed|rejected|latest/i).first().waitFor();
    assert.equal(await panel.count(), 1);
    assert.equal(await filter.inputValue(), 'itinerary');
    assert.equal(await panel.innerText(), previous);
    await visibility(page, true);
    assert.equal(await panel.count(), 0);
  });
}

test('an owner settlement invalidates an itinerary preview and survives a reviewed edit, replay and undo', async t => {
  const { post, trip } = await fixture(t, { local: threePayments() });
  const load = async uid => (await post(uid, { action: 'load' })).json();
  const owner = await load('host'), guest = await load('partner');
  const edit = (action, input) => post('partner', { action, scope: guest.scope, input });
  const review = async snapshot => {
    const input = scheduleInput(snapshot, { changes: { time: '12:15', durationMinutes: 25, mode: 'train' } });
    const response = await edit('reviewSchedule', input);
    assert.equal(response.status, 200);
    const { operation } = await response.json();
    return { key: 'visit-schedule', base: input.base, operation: { ...operation, confirmed: true } };
  };
  const initial = await review(guest.trip);
  const settlement = { ...owner.trip.balances.plan[0], amountMinor: 100, currency: 'EUR', settlementId: 'separate' };
  const payment = { key: 'settle', base: baseOf(owner.trip), operation: { type: 'settlement', settlement } };
  const receipt = await post('host', { action: 'apply', scope: owner.scope, input: payment });
  assert.equal(receipt.status, 200);
  const settled = (await receipt.json()).trip;
  assert.equal((await edit('apply', initial)).status, 409);
  const refreshed = await load('partner');
  assert.deepEqual(refreshed.trip.balances, guest.trip.balances);
  const reviewed = await review(refreshed.trip);
  for (const replayed of [false, true]) {
    const response = await edit('apply', reviewed);
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.replayed, replayed);
    assert.equal(result.trip.days[1].visits[0].time, '12:15');
    assert.deepEqual(result.trip.balances, guest.trip.balances);
    assert.equal(Object.hasOwn(result.trip, 'settlements'), false);
  }
  const changed = (await load('host')).trip;
  assert.deepEqual(changed.settlements, settled.settlements);
  assert.deepEqual(changed.balances, settled.balances);
  const undo = await edit('apply', { key: 'undo-visit', base: baseOf(changed), operation: { type: 'undo' } });
  assert.equal(undo.status, 200);
  assert.equal(Object.hasOwn((await undo.json()).trip, 'settlements'), false);
  const restored = (await load('host')).trip;
  assert.deepEqual(restored.days, settled.days);
  assert.deepEqual(restored.settlements, settled.settlements);
  assert.deepEqual(restored.balances, settled.balances);
  assert.deepEqual(restored.spending, settled.spending);
});

test('an editor must acknowledge a domain scheduling warning even without a change of time zone', async t => {
  const source = createTrip({ title: 'Short trip', startDate: '2033-03-13', endDate: '2033-03-14' });
  const [today, tomorrow] = source.days;
  let local = addVisit(source, today.dayId, { name: 'Library', time: '09:00', timeZone: 'UTC', durationMinutes: 20 });
  local = addVisit(local, tomorrow.dayId, { name: 'Gallery', time: '11:00', timeZone: 'Asia/Tokyo', durationMinutes: 20 });
  const { visitId } = local.days[0].visits[0];
  local = configureRoute(local, { stops: [{ visitId, alwaysOpen: true }] });
  const { trip, phone } = await fixture(t, { local });
  const { page, tap, fill, text } = await phone('partner');
  await tap('Edit schedule Library');
  await fill('Local time', '09:30');
  await tap('Review schedule');
  const draft = page.locator('#draft');
  const save = draft.getByRole('button', { name: 'Save schedule' });
  await save.waitFor();
  assert.match(await draft.innerText(), /Check local times across different time zones/);
  assert.doesNotMatch(await draft.innerText(), /Gallery|Tokyo|11:00/);
  assert.ok(await save.isDisabled());
  assert.equal((await plans.load('host', trip.tripId)).trip.revision, trip.revision);
  await draft.getByLabel('I reviewed the scheduling warnings.').check();
  await save.tap();
  await text('Revision 2');
  assert.equal((await plans.load('host', trip.tripId)).trip.days[0].visits[0].time, '09:30');
});

function renamePair() {
  const trip = dinnerTrip();
  // A separate location keeps a rename independent of priced leg edits.
  for (const visit of trip.days[0].visits) visit.location = visit.name + ' entrance';
  return trip;
}

test('the rename service treats same-name probes and actual renames identically across a hidden booking day', async t => {
  const { trip, post } = await fixture(t, { local: renamePair() });
  const { tripId, days: [day, next] } = trip;
  const [done, plain, , booked] = day.visits;
  assert.ok(trip.reservations.some(row => row.visitId === booked.visitId));
  const invitation = await access.issueInvitation('host', tripId, { recipientUid: 'partner', role: 'editor' });
  await access.redeemInvitation('partner', tripId, invitation.code);
  const { scope } = await (await post('partner', { action: 'load' })).json();
  let current = trip;
  const projected = (actor, input) => plans.apply(actor, tripId, input);
  for (const visit of [plain, booked]) {
    const { visitId, name } = visit;
    const base = baseOf(current);
    const input = { key: crypto.randomUUID(), base, operation: { type: 'edit', visitId, changes: { name } } };
    const first = await projected('partner', input);
    assert.equal(first.replayed, false);
    assert.equal(first.trip.revision, current.revision + 1);
    assert.equal(first.trip.reservations, undefined);
    assert.equal(first.trip.days[0].visits.find(item => item.visitId === visitId).fixed, false);
    const receipt = await post('partner', { action: 'apply', scope, input });
    assert.equal(receipt.status, 200);
    const replay = await receipt.json();
    assert.equal(replay.replayed, true);
    assert.equal(replay.trip.undo, 'edit');
    const schedule = await post('partner', { action: 'reviewSchedule', scope, input: {
      base: baseOf(first.trip), visitId, dayId: day.dayId, changes: { time: '13:15' },
    } });
    assert.equal(schedule.status, 422);
    assert.deepEqual(await schedule.json(), {});
    const changed = await post('partner', { action: 'apply', scope, input: {
      key: crypto.randomUUID(), base: baseOf(first.trip), operation: { type: 'edit', visitId, changes: { name: 'New ' + name } },
    } });
    assert.equal(changed.status, 200);
    const value = await changed.json();
    assert.doesNotMatch(JSON.stringify(value), /reservation|providerReference|Not a shared reference|Private diary/i);
    current = (await plans.load('host', tripId)).trip;
    assert.deepEqual(current.days[0].visits.find(item => item.visitId === visitId), { ...visit, name: 'New ' + name });
    assert.deepEqual(current.reservations, trip.reservations);
    assert.equal(value.trip.undo, 'edit');
    const loaded = await (await post('partner', { action: 'load' })).json();
    assert.equal(loaded.trip.undo, value.trip.undo);
    const undone = await post('partner', { action: 'apply', scope, input: {
      key: crypto.randomUUID(), base: baseOf(loaded.trip), operation: { type: 'undo' },
    } });
    assert.equal(undone.status, 200);
    assert.equal((await undone.json()).trip.undo, null);
    current = (await plans.load('host', tripId)).trip;
    assert.deepEqual(current.days[0].visits.find(item => item.visitId === visitId), visit);
    assert.deepEqual(current.reservations, trip.reservations);
    assert.deepEqual(current.expenses, trip.expenses);
  }
  for (const visitId of [done.visitId, next.visits[0].visitId]) {
    await assert.rejects(projected('partner', { key: crypto.randomUUID(), base: baseOf(current),
      operation: { type: 'edit', visitId, changes: { name: 'Not allowed' } } }), /editable activity/);
  }
  assert.deepEqual((await plans.load('host', tripId)).trip, current);
});

test('rename controls match the editor projection for both stops on a hidden booking day', async t => {
  const { trip, phone } = await fixture(t, { local: renamePair() });
  const { tripId } = trip;
  const invitation = await access.issueInvitation('host', tripId, { recipientUid: 'partner', role: 'editor',
    permissions: { spending: true, reservations: false, spendingVersion: 2 } });
  await access.redeemInvitation('partner', tripId, invitation.code);
  const { page, tap, fill } = await phone('partner');
  assert.equal(await page.getByRole('button', { name: /Rename (Museum|Gallery)/ }).count(), 0);
  const [, plain, , booked] = trip.days[0].visits;
  for (const visit of [plain, booked]) {
    const name = 'New ' + visit.name;
    await tap('Rename ' + visit.name);
    await fill('Activity name', name);
    const saved = page.waitForResponse(reply => sharedAction(reply.request()) === 'apply');
    await tap('Save activity');
    assert.equal((await saved).status(), 200);
    await page.getByRole('button', { name: 'Rename ' + name }).waitFor();
    await page.getByRole('button', { name: 'Undo last edit', exact: true }).waitFor();
    await page.reload();
    await page.getByRole('button', { name: 'Undo last edit', exact: true }).waitFor({ timeout: 3000 });
    assert.doesNotMatch(await page.locator('body').innerText(), /Not a shared reference|Private diary|change was rejected/i);
  }
  await page.reload();
  await page.getByRole('button', { name: 'Rename New Dinner' }).waitFor();
  const saved = (await plans.load('host', tripId)).trip;
  assert.equal(saved.revision, trip.revision + 2);
  assert.deepEqual(saved.reservations, trip.reservations);
  assert.deepEqual(saved.expenses, trip.expenses);
  assert.equal(await page.locator('#plan').getByText(/Fixed/).count(), 1);
});

function reserveSlot(trip, day, visit, time = '09:00') {
  return saveReservation(trip, {
    visitId: visit.visitId, dayId: day.dayId, date: day.date, time, timeZone: 'UTC',
    attendeeIds: [trip.participants[0].id], status: 'confirmed', deadline: '',
    amountMinor: 0, depositMinor: 0, penaltyMinor: 0, feeMinor: 0, providerReference: 'Private slot', paymentIds: [],
  });
}

async function undoFixture(t, { local = scheduleTrip(), reservations = false, kind = 'reschedule' } = {}) {
  const { post, phone, trip } = await fixture(t, { local });
  const { tripId, days: [first, second] } = trip;
  const permissions = { reservations, spending: false };
  const grant = await access.issueInvitation('host', tripId, { recipientUid: 'partner', role: 'editor', permissions });
  await access.redeemInvitation('partner', tripId, grant.code);
  const { scope } = await (await post('partner', { action: 'load' })).json();
  const library = createLibrary({ db, access, ownerUid: 'host', pilotTripId: tripId });
  const save = async next => (await library({ uid: 'host', token: 'host' },
    { action: 'save', expectedRevision: next.revision, trip: next })).trip;
  const base = baseOf(trip), visitId = first.visits[0].visitId;
  const apply = input => post('partner', { action: 'apply', scope, input });
  const undo = current => apply({ key: crypto.randomUUID(), base: baseOf(current), operation: { type: 'undo' } });
  const owner = async () => (await plans.load('host', tripId)).trip;
  const load = async () => (await plans.load('partner', tripId)).trip;
  const preview = async () => (await access.withTrip('host', tripId, 'owner',
    context => previewGuest(context, 'editor', permissions))).trip;
  let operation;
  if (kind === 'approve') {
    const proposal = makeProposal(trip, [{ type: 'moveVisit', visitId, dayId: second.dayId }], 'guest-move');
    operation = { type: 'approve', preview: await plans.preview('partner', tripId, proposal) };
  } else if (kind === 'add') {
    operation = { type: 'add', dayId: first.dayId, visit: { name: 'Fresh stop' } };
  } else {
    const review = await plans.reviewSchedule('partner', tripId,
      { base, dayId: second.dayId, visitId, changes: { time: '15:00' } });
    assert.deepEqual(review.blockers, []);
    operation = { ...review.operation, confirmed: true };
  }
  const request = { key: 'first-edit', base, operation };
  const response = await apply(request);
  assert.equal(response.status, 200);
  const changed = (await response.json()).trip;
  const replay = async () => {
    const result = await (await apply(request)).json();
    assert.equal(result.replayed, true);
    return result.trip;
  };
  return { trip, save, phone, load, preview, changed, undo, replay, owner };
}

for (const kind of ['reschedule', 'add', 'approve']) {
  test('private saves expire guest undo identically for booking the target or editing a private note · ' + kind, async t => {
    const projected = [];
    for (const book of [false, true]) {
      const { save, load, preview, changed, undo, owner, replay } = await undoFixture(t, { kind });
      assert.equal(changed.undo, kind === 'approve' ? 'approval' : 'edit');
      const current = await owner();
      const day = current.days[kind === 'add' ? 0 : 1];
      const target = day.visits.at(-1);
      const next = book ? reserveSlot(current, day, target, '15:00') : structuredClone(current);
      if (!book) next.days[0].visits[0].note = 'Private note';
      const stored = await save(next);
      assert.equal(stored.currentVersionId, current.currentVersionId);
      assert.deepEqual(stored.routeUndo, current.routeUndo);
      assert.deepEqual(stored.proposalUndo, current.proposalUndo);
      const latest = await load();
      assert.deepEqual(latest, await replay());
      assert.deepEqual(latest, await preview());
      assert.doesNotMatch(JSON.stringify(latest), /reservation|Private slot|Private note|guestUndo/i);
      // Day availability is public. The identity of the booking and the
      // reason undo expired remain private.
      const days = changed.days.map(item => book && item.dayId === day.dayId
        ? { ...item, scheduleEditable: false } : item);
      assert.deepEqual(latest, { ...changed, days, revision: stored.revision, undo: null });
      projected.push(latest.undo);
      for (const base of [current, stored]) {
        const denied = await undo(base);
        assert.equal(denied.status, 409);
        assert.deepEqual(await denied.json(), {});
      }
      assert.deepEqual(await owner(), stored);
    }
    assert.deepEqual(projected, [null, null]);
  });
}

for (const reservations of [false, true]) {
  test('later bookings on the vacated slot forbid guest undo without changing either record · ' + reservations, async t => {
    const { save, load, undo, owner, replay } = await undoFixture(t, { reservations });
    const current = await owner();
    const [first] = current.days;
    const stored = await save(reserveSlot(current, first, first.visits[0]));
    const result = await undo(stored);
    assert.equal(result.status, 409);
    assert.deepEqual(await result.json(), {});
    assert.deepEqual(await owner(), stored);
    const latest = await load();
    assert.equal(latest.undo, null);
    assert.deepEqual(await replay(), latest);
    assert.equal(Boolean(latest.reservations), reservations);
    assert.doesNotMatch(JSON.stringify(latest), /Private slot|providerReference|amountMinor/);
    // A safe later shared write cannot reopen an expired inverse.
    const complete = { type: 'complete', visitId: current.days[1].visits[0].visitId, actualDate: current.days[1].date };
    await plans.apply('host', stored.tripId, { key: 'after-booking', base: baseOf(stored), operation: complete });
    assert.equal((await load()).undo, null);
    assert.equal((await undo(await owner())).status, 409);
    assert.deepEqual((await owner()).reservations, stored.reservations);
  });
}

test('guest undo cannot restore an existing overlap that a forward schedule review would reject', async t => {
  const local = scheduleTrip();
  const [first] = local.days;
  const { changed, load, undo, owner } = await undoFixture(t, {
    local: reserveSlot(local, first, first.visits[1]), reservations: true,
  });
  const before = await owner();
  assert.equal((await undo(changed)).status, 409);
  assert.equal(changed.undo, null);
  assert.equal((await load()).undo, null);
  assert.deepEqual(await owner(), before);
});

test('guest undo checks both days after reservation access changes', async t => {
  for (const bookedDay of [0, 1]) {
    const local = scheduleTrip();
    const day = local.days[bookedDay];
    const { changed, trip, load, owner, undo } = await undoFixture(t, {
      local: reserveSlot(local, day, day.visits.at(-1), '11:00'), reservations: true,
    });
    assert.equal(changed.undo, 'edit');
    const before = await owner();
    const grant = await access.issueInvitation('host', trip.tripId, { recipientUid: 'partner', role: 'editor' });
    await access.redeemInvitation('partner', trip.tripId, grant.code);
    assert.equal((await undo(changed)).status, 403);
    const limited = await load();
    assert.equal(limited.undo, null);
    assert.doesNotMatch(JSON.stringify(limited), /Private slot|reservation|providerReference/i);
    await assert.rejects(plans.apply('partner', trip.tripId,
      { key: 'restricted-inverse', base: baseOf(limited), operation: { type: 'undo' } }), /Undo is unavailable/);
    assert.deepEqual(await owner(), before);
  }
});

test('private saves remove an open guest undo and prevent the old confirmation after reload', async t => {
  const { phone, save, owner } = await undoFixture(t);
  const editor = await phone('partner');
  await editor.tap('Undo last edit');
  const current = await owner();
  const saved = await save(reserveSlot(current, current.days[0], current.days[0].visits[0]));
  await editor.text('Revision ' + saved.revision);
  const confirm = editor.page.getByRole('button', { name: 'Confirm undo' });
  assert.ok(!await confirm.count() || await confirm.isDisabled());
  assert.equal(await editor.page.getByRole('button', { name: 'Review latest records' }).count(), 0);
  await editor.page.reload();
  await editor.text('Revision ' + saved.revision);
  assert.equal(await editor.page.getByRole('button', { name: 'Undo last edit' }).count(), 0);
  assert.doesNotMatch(await editor.page.locator('body').innerText(), /Private slot|Access ended/);
  assert.deepEqual(await owner(), saved);
});

test('guest undo checks route blockers on the restored day even without a reservation', async t => {
  const local = scheduleTrip();
  local.days[0].visits[0].time = '16:00';
  const timed = configureRoute(local, {
    stops: [{ visitId: local.days[0].visits[0].visitId, opens: '07:00', closes: '15:45' }],
  });
  const { changed, undo, owner } = await undoFixture(t, { local: timed });
  const before = await owner();
  assert.equal(changed.undo, null);
  assert.equal((await undo(changed)).status, 409);
  assert.deepEqual(await owner(), before);
});

test('guest undo retains independent shared settlements and an unrelated day’s private booking', async t => {
  let local = threePayments();
  local = updateTrip(local, { endDate: endDateFor(local.startDate, 3) });
  local = addVisit(local, local.days[2].dayId, { name: 'Lighthouse', time: '09:00', timeZone: 'UTC' });
  local = reserveSlot(local, local.days[2], local.days[2].visits[0]);
  const { trip, changed, load, replay, undo, owner } = await undoFixture(t, { local });
  assert.equal(changed.undo, 'edit');
  const settlement = { fromId: trip.participants[2].id, toId: trip.participants[0].id,
    amountMinor: 100, currency: trip.currency, settlementId: 'after-edit' };
  const { trip: paid } = await plans.apply('host', trip.tripId, { key: 'settle-later', base: baseOf(changed),
    operation: { type: 'settlement', settlement } });
  const current = await load();
  assert.deepEqual(await replay(), current);
  assert.equal(current.undo, 'edit');
  assert.doesNotMatch(JSON.stringify(current), /settlement|Private slot|reservation|amountMinor/i);
  assert.equal((await undo(current)).status, 200);
  const restored = await owner();
  assert.deepEqual(restored.days, trip.days);
  assert.deepEqual(restored.reservations, paid.reservations);
  assert.deepEqual(restored.settlements, paid.settlements);
  assert.deepEqual(restored.expenses, paid.expenses);
});

test('legacy undo requires an unbroken revision and an older host cannot reopen it across a private save', async t => {
  const { trip, load, save, owner, changed, undo, replay } = await undoFixture(t);
  const registry = db.collection('tripAccess').doc(trip.tripId);
  const ref = db.collection('trips').doc(trip.tripId);
  const removeProof = () => registry.update({ guestUndoRevision: FieldValue.delete() });
  const checkPublic = async () => assert.equal((await ref.get()).get('guestUndoRevision'), undefined);
  await checkPublic();
  await removeProof();
  assert.equal((await load()).undo, 'edit');
  const current = await owner();
  const privateSave = await save({ ...current, title: current.title + ' continued' });
  await removeProof();
  assert.equal((await load()).undo, null);
  assert.equal((await undo(privateSave)).status, 409);
  await registry.update({ guestUndoRevision: changed.revision });
  assert.equal((await replay()).undo, null);
  assert.equal((await undo(privateSave)).status, 409);
  assert.deepEqual(await owner(), privateSave);
  const added = await plans.apply('partner', trip.tripId, { key: 'fresh', base: baseOf(privateSave),
    operation: { type: 'add', dayId: trip.days[0].dayId, visit: { name: 'Walk' } } });
  assert.equal(added.trip.undo, 'edit');
  await checkPublic();
  assert.equal((await undo(added.trip)).status, 200);
});

for (const conflict of ['closing time', 'fixed overlap']) {
  test('an authorized rename stays reversible despite an existing ' + conflict, async t => {
    let local = scheduleTrip();
    const [first] = local.days;
    const [target, other] = first.visits;
    if (conflict === 'closing time') {
      local = configureRoute(local, { stops: [{ visitId: target.visitId, opens: '07:00', closes: '09:10' }] });
    } else {
      Object.assign(other, { fixed: true, time: '09:15', timeZone: 'UTC', durationMinutes: 30 });
    }
    const { trip, post, phone } = await fixture(t, { local });
    const { tripId } = trip;
    const editor = await phone('partner');
    const incoming = editor.page.waitForRequest(req => sharedAction(req) === 'apply');
    await editor.tap('Rename Lookout');
    await editor.fill('Activity name', 'Roof garden');
    await editor.tap('Save activity');
    await editor.text('Revision 2');
    const request = (await incoming).postDataJSON();
    const receipt = await (await post('partner', request)).json();
    assert.equal(receipt.replayed, true);
    assert.equal(receipt.trip.undo, 'edit');
    assert.deepEqual(receipt.trip, (await plans.load('partner', tripId)).trip);
    for (const reservations of [true, false]) {
      const preview = await access.withTrip('host', tripId, 'owner',
        context => previewGuest(context, 'editor', { reservations, spending: false }));
      assert.equal(preview.trip.undo, 'edit');
    }
    await editor.tap('Undo last edit');
    await editor.tap('Confirm undo');
    await editor.text('Revision 3');
    const restored = (await plans.load('host', tripId)).trip;
    assert.deepEqual(restored.days, trip.days);
    assert.deepEqual(restored.routeData, trip.routeData);
    assert.deepEqual(restored.expenses, trip.expenses);
  });
}

test('rename undo respects a visible booking or later completion even for an otherwise eligible name change', async t => {
  const local = scheduleTrip();
  const [day] = local.days;
  const [{ visitId }] = day.visits;
  const { trip } = await fixture(t, { local: reserveSlot(local, day, day.visits[0]) });
  const { tripId } = trip;
  const invitation = await access.issueInvitation('host', tripId, { recipientUid: 'limited', role: 'editor' });
  await access.redeemInvitation('limited', tripId, invitation.code);
  const apply = (uid, key, before, operation) => plans.apply(uid, tripId, { key, base: baseOf(before), operation });
  const changed = await apply('limited', 'rename', trip, { type: 'edit', visitId, changes: { name: 'Tower' } });
  assert.equal(changed.trip.undo, 'edit');
  assert.equal((await plans.load('partner', tripId)).trip.undo, null);
  await assert.rejects(apply('partner', 'blocked', changed.trip, { type: 'undo' }), /Undo is unavailable/);
  const done = await apply('host', 'complete', changed.trip, { type: 'complete', visitId, actualDate: day.date });
  assert.equal((await plans.load('limited', tripId)).trip.undo, null);
  await assert.rejects(apply('limited', 'completed', done.trip, { type: 'undo' }), /Undo is unavailable/);
  assert.deepEqual((await plans.load('host', tripId)).trip, done.trip);
  assert.deepEqual(done.trip.reservations, trip.reservations);
});

for (const departureOnly of [false, true]) {
  test('approved delay undo checks the current editor’s booking scope · departure only ' + departureOnly, async t => {
    let local = dinnerTrip();
    if (departureOnly) {
      local = moveVisit(local, local.days[0].visits[2].visitId, null, { confirmed: true });
    }
    const { trip, post, phone } = await fixture(t, { local });
    const { tripId } = trip;
    const grant = await access.issueInvitation('host', tripId, { recipientUid: 'reader', role: 'editor',
      permissions: { reservations: false, spending: true, spendingVersion: 2 } });
    await access.redeemInvitation('reader', tripId, grant.code);
    const scope = async uid => (await (await post(uid, { action: 'load' })).json()).scope;
    const limited = await scope('reader'), allowed = await scope('partner');
    const base = baseOf(trip);
    const query = { dayId: trip.days[0].dayId, baseTime: '17:20', delayMinutes: 50 };
    const compare = (uid, scope) => post(uid, { action: 'delay', scope, input: { base, query } });
    assert.equal((await compare('reader', limited)).status, 422);
    const { options } = await (await compare('partner', allowed)).json();
    const candidateId = options.find(item => item.kind === 'keep').candidateId;
    const operation = { type: 'approveDelay', candidateId, query };
    const request = { action: 'apply', scope: allowed, input: { key: 'approved', base, operation } };
    const result = await post('partner', request);
    assert.equal(result.status, 200);
    const saved = (await result.json()).trip;
    assert.equal(saved.undo, 'approval');
    const before = (await plans.load('host', tripId)).trip;
    if (departureOnly) assert.deepEqual(before.days, trip.days);
    assert.notEqual(before.routeData.days[0].startTime, trip.routeData.days[0].startTime);
    const undo = (uid, scope) => post(uid, { action: 'apply', scope,
      input: { base: baseOf(saved), key: 'undo-approved', operation: { type: 'undo' } } });
    const rejected = await undo('reader', limited);
    assert.equal(rejected.status, 422);
    assert.deepEqual(await rejected.json(), { reason: 'protected' });
    assert.deepEqual((await plans.load('host', tripId)).trip, before);
    const narrow = (await plans.load('reader', tripId)).trip;
    assert.equal(narrow.undo, null);
    assert.doesNotMatch(JSON.stringify(narrow), /reservation|providerReference|Not a shared reference/i);
    const preview = await access.withTrip('host', tripId, 'owner', context =>
      previewGuest(context, 'editor', { reservations: false, spending: true, spendingVersion: 2 }));
    assert.deepEqual(preview.trip, narrow);
    const { page } = await phone('reader');
    assert.equal(await page.getByRole('button', { name: 'Undo approved change' }).count(), 0);
    assert.equal((await (await post('partner', request)).json()).trip.undo, 'approval');
    assert.equal((await undo('partner', allowed)).status, 200);
    const restored = (await plans.load('host', tripId)).trip;
    assert.deepEqual(restored.days, trip.days);
    assert.deepEqual(restored.routeData, trip.routeData);
    assert.deepEqual(restored.reservations, trip.reservations);
  });
}

test('multi-day approval undo checks each touched day and leaves an unrelated private booking alone', async t => {
  for (const booked of [0, 1, 2]) {
    let local = scheduleTrip();
    local = updateTrip(local, { endDate: endDateFor(local.startDate, 3) });
    local = addVisit(local, local.days[2].dayId, { name: 'Bridge', time: '13:00', timeZone: 'UTC', durationMinutes: 15 });
    const day = local.days[booked], stop = day.visits.at(-1);
    local = reserveSlot(local, day, stop, stop.time || '13:00');
    const { trip } = await fixture(t, { local });
    const { tripId, days: [first, second] } = trip;
    const grant = await access.issueInvitation('host', tripId, { recipientUid: 'basic', role: 'editor' });
    await access.redeemInvitation('basic', tripId, grant.code);
    const visitId = first.visits[0].visitId;
    const proposal = makeProposal(trip, [
      { type: 'editVisit', visitId, changes: { name: 'Viewpoint' } },
      { type: 'moveVisit', visitId, dayId: second.dayId },
    ], 'move-two-days');
    const preview = await plans.preview('host', tripId, proposal);
    assert.deepEqual(preview.blockers, []);
    const { trip: saved } = await plans.apply('host', tripId, { key: 'approve', base: baseOf(trip),
      operation: { type: 'approve', preview } });
    const load = async uid => (await plans.load(uid, tripId)).trip;
    const undo = uid => plans.apply(uid, tripId, { key: 'undo', base: baseOf(saved), operation: { type: 'undo' } });
    const narrow = await load('basic');
    assert.equal(narrow.undo, booked === 2 ? 'approval' : null);
    assert.doesNotMatch(JSON.stringify(narrow), /reservation|Private slot|providerReference/i);
    if (booked !== 2) {
      await assert.rejects(undo('basic'), /Undo is unavailable/);
      assert.deepEqual(await load('host'), saved);
    }
    assert.equal((await load('partner')).undo, 'approval');
    await undo(booked === 2 ? 'basic' : 'partner');
    assert.deepEqual((await load('host')).days, trip.days);
    assert.deepEqual((await load('host')).reservations, trip.reservations);
  }
});

for (const reason of ['protected overlap', 'closing time']) {
  test('approval inverse refuses to restore a ' + reason + ' conflict', async t => {
    let local = scheduleTrip();
    const first = local.days[0];
    const [target, other] = first.visits;
    if (reason === 'protected overlap') {
      Object.assign(other, { fixed: true, time: '09:00', timeZone: 'UTC', durationMinutes: 20 });
      first.visits.reverse();
    } else {
      local = configureRoute(local, { stops: [{ visitId: target.visitId, opens: '07:00', closes: '09:15' }] });
    }
    const { trip } = await fixture(t, { local });
    const { tripId } = trip;
    const proposal = makeProposal(trip, [{ type: 'editVisit', visitId: target.visitId,
      changes: { time: reason === 'protected overlap' ? '10:00' : '08:00' } }], 'repair');
    const preview = await plans.preview('host', tripId, proposal);
    assert.deepEqual(preview.blockers, []);
    const { trip: result } = await plans.apply('host', tripId, { key: 'approve', base: baseOf(trip),
      operation: { type: 'approve', preview } });
    const input = { key: 'undo-approval', base: baseOf(result), operation: { type: 'undo' } };
    await assert.rejects(plans.apply('partner', tripId, input), /Undo is unavailable/);
    assert.equal((await plans.load('partner', tripId)).trip.undo, null);
    assert.deepEqual((await plans.load('host', tripId)).trip, result);
    assert.deepEqual((await plans.apply('host', tripId, input)).trip.days, trip.days);
  });
}

test('whitespace-only schedule edits preserve newer fields when comparing and resubmitting a stale draft', async t => {
  const { trip, phone } = await fixture(t, { local: scheduleTrip() });
  const editor = await phone('partner'), owner = await phone('host');
  await editor.tap('Edit schedule Lookout');
  await editor.fill('Destination', ' Green pier ');
  await editor.fill('City', 'Harbor ');
  await editor.fill('Time zone', ' UTC ');
  await editor.fill('Duration in minutes', '030');
  await editor.fill('Local time', '10:15');
  await owner.tap('Edit schedule Lookout');
  await owner.fill('Destination', 'North pier');
  await owner.fill('City', 'New port');
  await owner.fill('Time zone', 'Europe/Paris');
  await owner.fill('Duration in minutes', '45');
  await confirmSchedule(owner);
  await editor.text('The saved schedule changed. Compare before reviewing again.');
  await editor.tap('Compare with latest');
  for (const [name, value] of [['Destination', 'North pier'], ['City', 'New port'], ['Time zone', 'Europe/Paris'],
    ['Duration in minutes', '45'], ['Local time', '10:15']]) {
    assert.equal(await editor.page.getByLabel(name, { exact: true }).inputValue(), value);
  }
  const review = editor.page.waitForRequest(req => sharedAction(req) === 'reviewSchedule');
  await confirmSchedule(editor);
  assert.deepEqual((await review).postDataJSON().input.changes, { time: '10:15' });
  await owner.text('Revision 3');
  const visit = (await plans.load('host', trip.tripId)).trip.days[0].visits[0];
  assert.deepEqual([visit.location, visit.city, visit.timeZone, visit.durationMinutes, visit.time],
    ['North pier', 'New port', 'Europe/Paris', 45, '10:15']);
});

test('approval inverse cannot move a completed stop but an unrelated completion still permits undo', async t => {
  for (const completeTarget of [true, false]) {
    const { trip, changed, load, undo, owner, replay } = await undoFixture(t, { kind: 'approve' });
    const day = changed.days[completeTarget ? 1 : 0];
    const target = day.visits.at(-1);
    const { trip: completed } = await plans.apply('host', trip.tripId, { base: baseOf(changed),
      key: 'late-visit', operation: { type: 'complete', visitId: target.visitId, actualDate: day.date } });
    assert.equal((await load()).undo, completeTarget ? null : 'approval');
    assert.deepEqual(await replay(), await load());
    assert.equal((await undo(completed)).status, completeTarget ? 409 : 200);
    const retained = await owner();
    assert.deepEqual(retained.days, completeTarget ? completed.days : trip.days);
    assert.deepEqual(retained.visitFacts, completed.visitFacts);
  }
});

test('an unrelated route error permits reviewed transport edits and moving away with safe guest undo', async t => {
  const local = scheduleTrip();
  const [day] = local.days;
  const [problem, target] = day.visits;
  problem.time = '16:00';
  target.durationMinutes = 20;
  const timed = configureRoute(local,
    { stops: [{ visitId: problem.visitId, opens: '07:00', closes: '15:45' }] });
  const { trip, phone } = await fixture(t, { local: timed });
  const grant = await access.issueInvitation('host', trip.tripId, { recipientUid: 'partner', role: 'editor' });
  await access.redeemInvitation('partner', trip.tripId, grant.code);
  const editor = await phone('partner');
  const owner = async () => (await plans.load('host', trip.tripId)).trip;
  let revision = 1;
  for (const move of [false, true]) {
    await editor.tap('Edit schedule Gallery');
    if (move) await editor.page.getByLabel('Trip day').selectOption(trip.days[1].dayId);
    else await editor.page.getByLabel('Transport').selectOption('bus');
    const review = editor.page.waitForResponse(reply => sharedAction(reply.request()) === 'reviewSchedule');
    await editor.tap('Review schedule');
    const result = await (await review).json();
    assert.deepEqual(result.blockers, []);
    assert.doesNotMatch(JSON.stringify(result), /Lookout|15:45|closes too early|Private route/i);
    if (result.warnings.length) await editor.page.getByLabel('I reviewed the scheduling warnings.').check();
    await editor.tap('Save schedule');
    await editor.text('Revision ' + ++revision);
    const saved = await owner();
    assert.deepEqual(saved.days[0].visits[0], trip.days[0].visits[0]);
    assert.deepEqual(saved.routeData, trip.routeData);
    if (move) assert.equal(saved.days[1].visits.at(-1).visitId, target.visitId);
    else assert.equal(saved.days[0].visits[1].mode, 'bus');
    await editor.tap('Undo last edit');
    await editor.tap('Confirm undo');
    await editor.text('Revision ' + ++revision);
    assert.deepEqual((await owner()).days, trip.days);
  }
});

for (const cause of ['remove', 'expire']) test('an online session survives saved day loss after a tab switch · ' + cause, async t => {
  const { phone } = await fixture(t);
  const { page, context, tap, text, fill } = await phone('partner');
  await page.getByText('Offline access', { exact: true }).click();
  await tap('Save day offline');
  await page.getByText(/Saved day · Revision 1/).waitFor();
  await context.setOffline(true);
  await visibility(page, true);
  await visibility(page, false);
  await text('Offline · waiting to check access');
  if (cause === 'remove') await tap('Remove offline copy');
  else await page.evaluate(() => {
    const key = 'travel-planner:single-day:v1';
    const value = JSON.parse(localStorage.getItem(key));
    value.savedAt -= 86400000;
    localStorage.setItem(key, JSON.stringify(value));
  });
  await page.getByText('Gallery', { exact: true }).waitFor({ state: 'hidden', timeout: 19500 });
  assert.ok(await page.getByRole('button', { name: 'Retry' }).isVisible());
  const calls = [];
  page.on('request', req => { if (sharedAction(req)) calls.push(sharedAction(req)); });
  const watch = page.waitForRequest(req => sharedAction(req) === 'watch');
  await context.setOffline(false);
  await watch;
  await text('Confirmed');
  assert.deepEqual(calls, ['load', 'watch']);
  await text('Gallery');
});

test('a blank completion date on an offline return cannot queue an invalid change', async t => {
  const { phone } = await fixture(t);
  const { page, context, tap, text, fill } = await phone('partner');
  await page.getByText('Offline access', { exact: true }).click();
  await tap('Save day offline');
  await page.getByText(/Saved day · Revision 1/).waitFor();
  await context.setOffline(true);
  await visibility(page, true);
  await visibility(page, false);
  await text('Offline · waiting to check access');
  await tap('Complete Lookout');
  const date = await page.getByLabel('Actual date').inputValue();
  await fill('Actual date', '');
  await tap('Confirm visit');
  assert.ok(await page.getByText('Choose a valid completion date.').isVisible());
  await fill('Actual date', date);
  await tap('Confirm visit');
  await text('Pending · waiting for confirmation');
  await context.setOffline(false);
  await text('Revision 2');
});

test('an offline language switch keeps the chosen day and the guest controls attached', async t => {
  const { shared } = await import('../../src/i18n/shared.mjs');
  const { phone, trip } = await fixture(t);
  const { page, tap } = await phone('partner');
  await page.getByText('Offline access', { exact: true }).click();
  const picker = page.locator('#offline-day select');
  await picker.selectOption(trip.days[1].dayId);
  await page.locator('#language').selectOption('es');
  assert.equal(await page.locator('#offline-day summary').innerText(), shared['Offline access']);
  assert.equal(await picker.inputValue(), trip.days[1].dayId);
  assert.match(await picker.locator('option:checked').innerText(), /02\/04\/2038/);
  await tap(shared['Save day offline']);
  await page.getByRole('button', { name: shared['Remove offline copy'] }).waitFor();
  await page.locator('#language').selectOption('en');
  await page.getByText(/Saved day · Revision 1/).waitFor();
});

for (const throttled of [true, false]) test('discarding a queued offline completion keeps owner tools and private draft inputs on reauthorization · ' + (throttled ? 'after throttling' : 'on resume'), async t => {
  const { phone, trip } = await fixture(t, {
    files: true, invitations: () => ({ members: [] }),
    remoteMcp: ({ input }) => input.action === 'clients' ? { clients: ['test'] } : { enabled: false },
  });
  const { page, context, tap, fill, text } = await phone('host');
  const address = ['waiting', 'example.invalid'].join('@');
  await tap('Manage access');
  await fill('Google account email', address);
  await page.getByText('Offline access', { exact: true }).click();
  await tap('Save day offline');
  await page.getByText(/Saved day · Revision 1/).waitFor();
  await context.setOffline(true);
  await visibility(page, true);
  await visibility(page, false);
  await tap('Complete Lookout');
  await tap('Confirm visit');
  await text('Pending · waiting for confirmation');
  if (throttled) {
    let attempts = 0;
    await page.route('**/shared/api', route => {
      if (sharedAction(route.request()) !== 'apply') return route.continue();
      attempts++;
      return route.fulfill({ status: 429, headers: { 'Retry-After': '2' } });
    });
    const rateLimit = page.waitForResponse(res => res.status() === 429);
    await context.setOffline(false);
    await rateLimit;
    await tap('Remove offline copy');
    await text('Confirmed');
    assert.equal(attempts, 1);
  } else {
    await tap('Remove offline copy');
    await context.setOffline(false);
    await text('Confirmed');
  }
  assert.equal(await page.getByRole('button', { name: 'Confirm visit' }).count(), 0);
  assert.equal(await page.getByRole('button', { name: 'My private files' }).count(), 1);
  assert.equal(await page.getByRole('button', { name: 'Remote chat' }).count(), 1);
  assert.equal(await page.getByLabel('Google account email').inputValue(), address);
  assert.equal((await plans.load('host', trip.tripId)).trip.visitFacts?.length ?? 0, 0);
});

for (const status of [409, 422]) test('owner tools survive a resumed write receiving ' + status, async t => {
  const { phone, trip } = await fixture(t, {
    files: true, invitations: () => ({ members: [] }),
    remoteMcp: ({ input }) => input.action === 'clients' ? { clients: ['test'] } : { enabled: false },
  });
  const { page, tap, fill, context, text } = await phone('host');
  const address = ['writer', 'example.invalid'].join('@');
  await tap('Manage access');
  await fill('Google account email', address);
  await page.getByLabel('Permission').selectOption('editor');
  await tap('My private files');
  await page.getByLabel('Private attachment').setInputFiles({
    name: 'map.txt', mimeType: 'text/plain', buffer: Buffer.from('Synthetic'),
  });
  await tap('Remote chat');
  await page.getByLabel('Calendar dates').check();
  await context.setOffline(true);
  await text('Offline · last confirmed plan');
  await tap('Rename Lookout');
  await fill('Activity name', 'Waiting');
  await tap('Save activity');
  await text('Pending · waiting for confirmation');
  await page.locator('#language').selectOption('es');
  assert.ok(await page.locator('#extensions').isHidden());
  await page.locator('#language').selectOption('en');
  await visibility(page, true);
  if (status === 409) {
    await plans.apply('host', trip.tripId, { key: 'competing-rename', base: baseOf(trip),
      operation: { type: 'edit', visitId: trip.days[0].visits[0].visitId, changes: { name: 'Revised' } } });
  } else {
    await page.route('**/shared/api', route => sharedAction(route.request()) === 'apply'
      ? route.fulfill({ status, body: '{}' }) : route.continue());
  }
  const watch = page.waitForRequest(request => sharedAction(request) === 'watch');
  await context.setOffline(false);
  await page.waitForFunction(() => navigator.onLine);
  await visibility(page, false);
  await watch;
  assert.equal(await page.getByLabel('Google account email').count(), 1);
  assert.equal(await page.getByLabel('Google account email').inputValue(), address);
  assert.equal(await page.getByLabel('Permission').inputValue(), 'editor');
  assert.equal(await page.getByLabel('Private attachment').evaluate(input => input.files[0].name), 'map.txt');
  if (status === 422) assert.ok(await page.getByLabel('Calendar dates').isChecked());
  assert.equal(await page.getByLabel('Activity name').inputValue(), 'Waiting');
});

test('removing a saved day in another tab preserves an online draft while sign-out closes it', async t => {
  const { phone } = await fixture(t);
  const { page, context, tap } = await phone('partner');
  await page.getByText('Offline access', { exact: true }).click();
  await tap('Save day offline');
  await page.getByText(/Saved day · Revision 1/).waitFor();
  const sibling = await context.newPage();
  sibling.setDefaultTimeout(6000);
  await sibling.goto(page.url(), { waitUntil: 'domcontentloaded' });
  await sibling.getByRole('button', { name: 'Rename Lookout' }).click();
  const field = sibling.getByLabel('Activity name', { exact: true });
  await field.fill('Hidden cove');
  await sibling.getByRole('button', { name: 'Remove offline copy' }).waitFor();
  await tap('Remove offline copy');
  await sibling.getByRole('button', { name: 'Remove offline copy' }).waitFor({ state: 'hidden' });
  assert.equal(await sibling.getByText('Closed', { exact: true }).count(), 0);
  assert.equal(await field.inputValue(), 'Hidden cove');
  await tap('Sign out');
  await sibling.getByText('Closed', { exact: true }).waitFor();
  assert.equal(await field.count(), 0);
});

test('a missed Firestore notification still reports the latest revision at watch renewal', async t => {
  const { trip, post } = await fixture(t);
  const { scope, role } = await (await post('partner', { action: 'load' })).json();
  const listening = Promise.withResolvers();
  const ref = db.doc('trips/' + trip.tripId);
  let subscribed = 0;
  // Hold both listener callbacks, as if the stream stopped delivering.
  t.mock.method(Object.getPrototypeOf(ref), 'onSnapshot', () => {
    if (++subscribed === 2) listening.resolve();
    return () => {};
  });
  const wait = () => post('partner', { action: 'watch', scope, input: { revision: trip.revision, role } });
  const pending = wait();
  await listening.promise;
  await plans.apply('host', trip.tripId, {
    key: 'during-watch', base: baseOf(trip),
    operation: { type: 'complete', visitId: trip.days[0].visits[0].visitId, actualDate: trip.startDate },
  });
  assert.deepEqual(await (await pending).json(), { changed: true });
  // An already-stale client has no reason to open another listener.
  assert.deepEqual(await (await wait()).json(), { changed: true });
  assert.equal(subscribed, 2);
});

for (const language of ['en', 'es']) {
  test('accessible guest editor reorders a single day by keyboard and corrects a payment · ' + language, async t => {
    const { trip, phone } = await fixture(t);
    const { page } = await phone('partner');
    const label = key => language === 'es' ? shared[key] : key;
    const button = name => page.getByRole('button', { name, exact: true });
    const field = key => ['Move to day', 'Position'].includes(key)
      ? page.getByRole('combobox', { name: label(key), exact: true }) : page.getByLabel(label(key), { exact: true });
    const press = value => page.keyboard.press(value);
    const activate = async name => {
      await keyboardTarget(page, button(name));
      await press('Enter');
    };
    await page.setViewportSize({ width: 320, height: 640 });
    await page.locator('#language').selectOption(language);
    await activate(label('Move ') + 'Gallery');
    await focused(field('Move to day'));
    await page.keyboard.type(label('Day ') + '1');
    await press('Tab');
    await focused(field('Position'));
    await page.keyboard.type(label('Before ').slice(0, 3));
    assert.equal(await field('Position').inputValue(), '0');
    await activate(label('Review move'));
    await button(label('Approve move')).waitFor();
    await focused(page.locator('#draft h2').first());
    await activate(label('Approve move'));
    const first = page.locator('#plan article').first();
    await first.getByText('Gallery', { exact: true }).waitFor();
    await visibleFocus(button(label('Move ') + 'Gallery'));
    await activate(label('Rename ') + 'Lookout');
    await focused(field('Activity name'));
    await press('Escape');
    await focused(button(label('Rename ') + 'Lookout'));
    await activate(label('Add expense for day ') + '1');
    await focused(field('Description'));
    await activate(label('Review expense'));
    await focused(field('Description'));
    const required = label('Please complete this field.');
    if (language === 'es') assert.ok(required && required !== 'Please complete this field.');
    assert.equal(await page.locator('#draft-error[role=alert]').innerText(), required);
    const description = await treeNode(page, 'textbox', label('Description'));
    assert.equal(description.properties.invalid, 'true');
    assert.equal(description.description, required);
    assert.equal(await field('Description').getAttribute('aria-describedby'), 'draft-error');
    await page.keyboard.type('Dock');
    assert.equal(await field('Description').getAttribute('aria-invalid'), null);
    assert.equal(await field('Description').getAttribute('aria-describedby'), null);
    assert.equal(await page.locator('#draft-error').count(), 0);
    await press('Tab');
    await visibleFocus(field('Amount'));
    await page.keyboard.type('oops');
    await activate(label('Review expense'));
    await focused(field('Amount'));
    const amount = await treeNode(page, 'textbox', label('Amount'));
    assert.equal(amount.properties.invalid, 'true');
    assert.ok(amount.description.includes(label('Check the amount and currency.')));
    await scale(page);
    await scale(page, 'zoom');
    await field('Amount').fill(language === 'es' ? '7,55' : '7.55');
    assert.equal(await field('Amount').getAttribute('aria-invalid'), null);
    await page.getByRole('combobox', { name: label('Paid by') }).selectOption({ index: 1 });
    await button(label('Review expense')).tap();
    await button(label('Save expense')).tap();
    await page.getByText('Dock', { exact: true }).waitFor();
    await focused(button(label('Add expense for day ') + '1'));
    const saved = (await plans.load('host', trip.tripId)).trip;
    assert.deepEqual(saved.days[0].visits.map(stop => stop.name), ['Gallery', 'Lookout']);
    assert.deepEqual(saved.expenses.map(payment => payment.amountMinor), [755]);
  });
}

test('accessible guest on WebKit can reorder a one-day itinerary while the viewer has no editing controls', async t => {
  let local = createTrip({ title: 'Waterfront', startDate: '2038-04-01', endDate: '2038-04-01', currency: 'EUR' });
  for (const name of ['Pier', 'Ferry']) local = addVisit(local, local.days[0].dayId, { name });
  const { phone } = await fixture(t, { local });
  const browser = await webkit.launch();
  t.after(() => browser.close());
  const viewer = await phone('reader', browser);
  await scale(viewer.page);
  assert.equal(await viewer.page.locator('#plan button').count(), 0);
  const { page, tap } = await phone('partner', browser);
  await page.locator('#language').selectOption('es');
  await scale(page);
  await tap(shared['Move '] + 'Pier');
  await fits(page);
  const position = page.getByRole('combobox', { name: shared.Position });
  assert.equal(await position.inputValue(), '1');
  await tap(shared['Review move']);
  await tap(shared['Approve move']);
  await page.locator('#plan article').first().getByText('Ferry', { exact: true }).waitFor();
  await focused(page.getByRole('button', { name: shared['Move '] + 'Pier' }));
  await viewer.text('Revision 2');
  await viewer.page.locator('#plan article').first().getByText('Ferry', { exact: true }).waitFor();
  assert.equal(await viewer.page.locator('#plan button').count(), 0);
});

test('accessible guest keeps text selection and focus when a new revision arrives in the background', async t => {
  const { phone } = await fixture(t);
  const a = await phone('partner'), b = await phone('host');
  await a.tap('Rename Lookout');
  const name = a.page.getByLabel('Activity name', { exact: true });
  await name.fill('Upper overlook');
  await a.page.keyboard.press('Shift+ArrowLeft');
  await b.tap('Rename Gallery');
  await b.fill('Activity name', 'Market');
  await b.tap('Save activity');
  await a.text('Revision 2');
  await focused(name);
  assert.deepEqual(await name.evaluate(input => [input.selectionStart, input.selectionEnd]), [13, 14]);
  await a.page.keyboard.press('Escape');
  await focused(a.page.getByRole('button', { name: 'Rename Lookout' }));
});

test('accessible guest sees a rejected write focused once after the access check', async t => {
  const { phone } = await fixture(t);
  const { page, tap, fill } = await phone('partner');
  await page.route('**/shared/api', route => sharedAction(route.request()) === 'apply'
    ? route.fulfill({ status: 422 }) : route.continue());
  await page.evaluate(() => {
    window.errorAlerts = 0;
    new MutationObserver(records => {
      for (const record of records) for (const node of record.addedNodes) {
        if (node.matches?.('#draft-error[role=alert]')) window.errorAlerts++;
      }
    }).observe(document.querySelector('#draft'), { childList: true });
  });
  await tap('Rename Gallery');
  await fill('Activity name', 'Keep this');
  const watching = page.waitForRequest(request => sharedAction(request) === 'watch');
  await tap('Save activity');
  await watching;
  const error = page.locator('#draft-error');
  await focused(error);
  assert.equal(await error.innerText(), 'The change was rejected. Check your draft.');
  assert.equal(await page.evaluate(() => window.errorAlerts), 0);
  await page.keyboard.press('Escape');
  await focused(page.getByRole('button', { name: 'Rename Gallery' }));
});

test('a delayed replay of our own committed rename never presents a false conflict', async t => {
  const { phone, trip } = await fixture(t);
  const { page, tap, fill, text } = await phone('partner');
  const committed = Promise.withResolvers(), replay = Promise.withResolvers();
  const release = Promise.withResolvers(), attempts = [];
  await page.route('**/shared/api', async route => {
    if (sharedAction(route.request()) === 'apply') {
      attempts.push(route.request().postDataJSON().input);
      if (attempts.length === 1) {
        committed.resolve((await route.fetch()).status());
        return;
      }
      replay.resolve();
      await release.promise;
    }
    await route.continue();
  });
  await tap('Rename Lookout');
  await fill('Activity name', 'Late ferry');
  await tap('Save activity');
  assert.equal(await committed.promise, 200);
  await visibility(page, true);
  await visibility(page, false);
  await replay.promise;
  try {
    await text('Revision 2');
    await text('Pending · waiting for confirmation');
    assert.doesNotMatch(await page.locator('#draft').innerText(), /shared plan changed|compare with latest/i);
    assert.equal(await page.getByLabel('Activity name').inputValue(), 'Late ferry');
    assert.deepEqual(attempts, [attempts[0], attempts[0]]);
  } finally { release.resolve(); }
  await text('Confirmed');
  await text('Late ferry');
  assert.equal((await plans.load('host', trip.tripId)).trip.revision, 2);
});

for (const reason of ['day', 'revision', 'pending']) {
  test('a sibling tab replaces an offline projection and immediately hides the outdated ' + reason, async t => {
    const { phone } = await fixture(t);
    const { page, context, tap, text } = await phone('partner');
    await page.getByText('Offline access', { exact: true }).click();
    await tap('Save day offline');
    await page.getByText(/Saved day · Revision 1/).waitFor();
    const sibling = await context.newPage();
    sibling.setDefaultTimeout(6000);
    await sibling.goto(page.url(), { waitUntil: 'domcontentloaded' });
    await sibling.getByText('Confirmed', { exact: true }).waitFor();
    await page.evaluate(() => window.dispatchEvent(new Event('offline')));
    await visibility(page, true);
    await visibility(page, false);
    await text('Offline · waiting to check access');
    await text('Lookout');
    await page.evaluate(() => {
      window.changed = new Promise(resolve => addEventListener('storage', () => resolve(true), { once: true }));
    });
    if (reason === 'day') {
      await sibling.getByText('Offline access', { exact: true }).click();
      await sibling.getByLabel('Day to keep offline').selectOption({ index: 1 });
      await sibling.getByRole('button', { name: 'Save day offline' }).click();
    } else if (reason === 'revision') {
      await sibling.getByRole('button', { name: 'Rename Lookout' }).click();
      await sibling.getByLabel('Activity name').fill('Other stop');
      await sibling.getByRole('button', { name: 'Save activity' }).click();
    } else {
      await sibling.evaluate(() => window.dispatchEvent(new Event('offline')));
      await sibling.getByRole('button', { name: 'Complete Lookout' }).click();
      await sibling.getByRole('button', { name: 'Confirm visit' }).click();
    }
    await page.waitForFunction(() => window.changed, undefined, { timeout: 4000 });
    assert.equal(await page.getByText('Lookout', { exact: true }).count(), 0);
    assert.equal(await page.getByRole('button', { name: 'Complete Lookout' }).count(), 0);
    assert.ok(await page.getByRole('button', { name: 'Retry' }).isVisible());
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await text('Confirmed');
    await text(reason === 'revision' ? 'Other stop' : 'Lookout');
  });
}

test('a full browser after an offline restart keeps the unpersisted completion through an age check', async t => {
  const { phone, origin, trip } = await fixture(t);
  const first = await phone('partner');
  await first.page.getByText('Offline access', { exact: true }).click();
  await first.tap('Save day offline');
  await first.page.getByText(/Saved day · Revision 1/).waitFor();
  await first.context.setOffline(true);
  await first.page.close();
  const page = await first.context.newPage();
  page.setDefaultTimeout(6500);
  await page.clock.install();
  await page.goto(origin + '/shared/');
  const tap = name => page.getByRole('button', { name, exact: true }).tap();
  await page.getByText(/Saved day · Revision 1/).waitFor();
  await page.evaluate(() => {
    Storage.prototype.setItem = () => { throw new DOMException('Full', 'QuotaExceededError'); };
  });
  await tap('Complete Lookout');
  await tap('Confirm visit');
  await page.getByText('Pending · waiting for confirmation').waitFor();
  await visibility(page, true);
  await visibility(page, false);
  await page.clock.fastForward(16000);
  assert.equal(await page.getByText('Pending · waiting for confirmation').count(), 1);
  assert.equal(await page.getByText('Lookout', { exact: true }).count(), 1);
  await first.context.setOffline(false);
  await page.clock.fastForward(32000);
  await page.getByText('Revision 2', { exact: true }).waitFor();
  assert.equal((await plans.load('host', trip.tripId)).trip.visitFacts.length, 1);
});

async function renameInBackground(trip, page, label = key => key) {
  const { trip: latest } = await plans.load('host', trip.tripId);
  const visitId = trip.days[0].visits[1].visitId;
  await plans.apply('host', trip.tripId, {
    key: crypto.randomUUID(), base: baseOf(latest),
    operation: { type: 'edit', visitId, changes: { name: 'Gallery ' + latest.revision } },
  });
  await page.getByText(label('Revision ') + (latest.revision + 1), { exact: true }).waitFor({ timeout: 20000 });
}

for (const [language, engine] of [['en', chromium], ['es', webkit]]) {
  test('shared focus follows live draft buttons and falls back when Save is disabled · ' + language, async t => {
    const { phone, trip } = await fixture(t);
    const browser = await engine.launch();
    t.after(() => browser.close());
    const { page, tap } = await phone('partner', browser);
    await page.setViewportSize({ width: 320, height: 640 });
    await page.locator('#language').selectOption(language);
    const label = key => language === 'es' ? shared[key] : key;
    const button = key => page.getByRole('button', { name: label(key), exact: true });
    await tap(label('Rename ') + 'Lookout');
    await page.getByLabel(label('Activity name'), { exact: true }).fill('My private draft');
    if (language === 'en') await page.keyboard.press('Tab');
    else await button('Save activity').focus();
    await focused(button('Save activity'));
    await renameInBackground(trip, page, label);
    assert.ok(await button('Save activity').isDisabled());
    await focused(page.locator('#draft-heading'));
    for (const key of ['Cancel draft', 'Compare with latest']) {
      await button(key).focus();
      await renameInBackground(trip, page, label);
      await focused(button(key));
    }
    await fits(page);
    await page.keyboard.press('Escape');
    await focused(page.getByRole('button', { name: label('Rename ') + 'Lookout', exact: true }));
    assert.equal((await plans.load('host', trip.tripId)).trip.days[0].visits[0].name, 'Lookout');
  });
}

test('shared focus preserves the proposal picker then the completion fallback heading across revisions', async t => {
  const { phone, trip } = await fixture(t);
  const { page, tap, text } = await phone('partner');
  await scale(page);
  const file = page.getByLabel('Review proposal file', { exact: true });
  await keyboardTarget(page, file);
  await renameInBackground(trip, page);
  await focused(file);
  await tap('Complete Lookout');
  await tap('Confirm visit');
  await text('Revision 3');
  const heading = page.locator('#summary h1');
  await focused(heading);
  const scroll = await page.evaluate(() => scrollY);
  await renameInBackground(trip, page);
  await focused(heading);
  assert.equal(await page.evaluate(() => scrollY), scroll);
  await page.locator('#language').focus();
  await renameInBackground(trip, page);
  await focused(page.locator('#language'));
  await fits(page);
});

test('shared focus stays on Retry while access is checked and lands on the heading when it disappears', async t => {
  const { phone } = await fixture(t);
  const { page, text } = await phone('partner');
  await page.setViewportSize({ width: 320, height: 640 });
  await visibility(page, true);
  let reads = 0;
  const held = Promise.withResolvers();
  await page.route('**/shared/api', async route => {
    if (sharedAction(route.request()) === 'load') {
      if (++reads === 1) return route.fulfill({ status: 422, body: '{}' });
      await held.promise;
    }
    return route.continue();
  });
  await visibility(page, false);
  await text('Access check failed · select Retry');
  const retry = page.getByRole('button', { name: 'Retry', exact: true });
  try {
    await retry.focus();
    await page.keyboard.press('Enter');
    await text('Connecting…');
    await visibleFocus(retry);
  } finally { held.resolve(); }
  await text('Confirmed');
  await focused(page.locator('#summary h1'));
  assert.equal(reads, 2);
});

test('shared focus stays with the selected delay action as the language changes', async t => {
  const { phone } = await fixture(t, { local: dinnerTrip() });
  const { page, tap, fill } = await phone('partner');
  await page.setViewportSize({ width: 320, height: 640 });
  const change = language => page.locator('#language').evaluate((input, language) => {
    input.value = language;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, language);
  const button = name => page.getByRole('button', { name, exact: true });
  await tap('Compare after a delay on day 1');
  await fill('Delay (min)', '50');
  await button('Compare options').focus();
  await change('es');
  await focused(button(shared['Compare options']));
  await page.keyboard.press('Enter');
  await button(shared['Review '] + shared['Keep one more stop']).focus();
  await change('en');
  await focused(button('Review Keep one more stop'));
  await page.keyboard.press('Enter');
  await button('Back to options').focus();
  await change('es');
  await focused(button(shared['Back to options']));
  await fits(page);
});

test('shared focus and Escape preserve an unseen draft until reconnection or explicit discard', async t => {
  const { phone, trip } = await fixture(t);
  const { page, tap, text, fill } = await phone('partner');
  await page.setViewportSize({ width: 320, height: 640 });
  await page.getByText('Offline access', { exact: true }).click();
  await tap('Save day offline');
  await page.getByText(/Saved day · Revision 1/).waitFor();
  await tap('Rename Lookout');
  await fill('Activity name', 'Offline draft');
  const offline = async () => {
    await page.evaluate(() => window.dispatchEvent(new Event('offline')));
    await visibility(page, true);
    await visibility(page, false);
    await text('Offline · waiting to check access');
  };
  const discard = page.getByRole('button', { name: 'Discard hidden draft', exact: true });
  await offline();
  await discard.focus();
  await page.keyboard.press('Escape');
  assert.ok(await discard.isVisible());
  await focused(discard);
  assert.doesNotMatch(await page.locator('body').innerText(), /Offline draft/);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await text('Confirmed');
  assert.equal(await page.getByLabel('Activity name', { exact: true }).inputValue(), 'Offline draft');
  await offline();
  await discard.focus();
  await page.keyboard.press('Enter');
  await tap('Complete Gallery');
  await page.keyboard.press('Escape');
  await focused(page.getByRole('button', { name: 'Complete Gallery', exact: true }));
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await text('Confirmed');
  assert.equal(await page.locator('#draft input').count(), 0);
  assert.deepEqual((await plans.load('host', trip.tripId)).trip, trip);
});

for (const request of ['preview', 'delay']) {
  test('shared focus stays in the waiting editor without stealing focus on ' + request + ' completion', async t => {
    const delay = request === 'delay';
    const { phone } = await fixture(t, { local: delay ? dinnerTrip() : museumWeekend() });
    const { page, tap, fill } = await phone('partner');
    await page.setViewportSize({ width: 320, height: 640 });
    const held = Promise.withResolvers();
    await page.route('**/shared/api', async route => {
      if (sharedAction(route.request()) === request) await held.promise;
      return route.continue();
    });
    await tap(delay ? 'Compare after a delay on day 1' : 'Move Lookout');
    if (delay) await fill('Delay (min)', '50');
    const menu = page.locator('#language');
    try {
      const waiting = page.waitForRequest(req => sharedAction(req) === request);
      await page.getByRole('button', { name: delay ? 'Compare options' : 'Review move', exact: true }).press('Enter');
      await waiting;
      await focused(page.locator('#draft-heading'));
      await page.keyboard.press('Escape');
      assert.ok(await page.locator('#draft-heading').isVisible());
      await menu.focus();
    } finally { held.resolve(); }
    await page.getByRole('button', { name: delay ? 'Review Keep one more stop' : 'Approve move' }).waitFor();
    await focused(menu);
  });
}

test('shared focus resumes the same field after a scoped access check unless the user moved on', async t => {
  const { phone } = await fixture(t);
  const { page, tap, fill, text } = await phone('partner');
  const field = page.getByLabel('Activity name', { exact: true }), menu = page.locator('#language');
  await tap('Rename Gallery');
  await fill('Activity name', 'North gallery');
  await field.evaluate(node => node.setSelectionRange(1, 4, 'backward'));
  await visibility(page, true);
  await focused(page.locator('#status'));
  await visibility(page, false);
  await text('Confirmed');
  await focused(field);
  assert.deepEqual(await field.evaluate(node => [node.selectionStart, node.selectionEnd, node.selectionDirection]),
    [1, 4, 'backward']);
  await visibility(page, true);
  await menu.focus();
  await visibility(page, false);
  await text('Confirmed');
  await focused(menu);
});

test('shared print preview follows current permissions and closes during revocation', async t => {
  const base = dinnerTrip();
  const local = addExpense(base, base.days[0].dayId, { description: 'Private purchase', amountMinor: 895 });
  const { phone, trip } = await fixture(t, { local });
  await access.revoke('host', trip.tripId, 'reader');
  const grant = await access.issueInvitation('host', trip.tripId, { recipientUid: 'reader', role: 'viewer' });
  await access.redeemInvitation('reader', trip.tripId, grant.code);
  const restricted = await phone('reader');
  await restricted.tap('Print itinerary');
  const preview = restricted.page.getByRole('dialog', { name: 'Print preview' });
  assert.equal(await preview.getByLabel('Reservation status and times').count(), 0);
  assert.equal(await preview.getByLabel('Payments in trip currency').count(), 0);
  assert.doesNotMatch(await preview.innerText(), /Private|shared reference|8\.95/);
  await restricted.page.keyboard.press('Escape');

  const { page, tap } = await phone('partner');
  await tap('Print itinerary');
  const dialog = page.getByRole('dialog', { name: 'Print preview' });
  const paper = dialog.locator('.itinerary-paper');
  assert.doesNotMatch(await paper.innerText(), /Private|shared reference|8\.95/);
  await dialog.getByLabel('Reservation status and times').check();
  await dialog.getByLabel('Payments in trip currency').check();
  assert.match(await paper.innerText(), /8\.95/);
  assert.ok(await paper.getByText(/booking/).count() > 0);
  assert.doesNotMatch(await paper.innerText(), /Private|shared reference/);
  await page.evaluate(() => {
    const open = window.open;
    window.open = (...args) => {
      const child = open(...args);
      child.print = () => {};
      return child;
    };
  });
  const [output] = await Promise.all([page.waitForEvent('popup'), tap('Print or save PDF')]);
  assert.match(await output.locator('body').innerText(), /8\.95/);
  assert.doesNotMatch(await output.content(), /Private|shared reference/);
  const closed = output.waitForEvent('close');
  await access.revoke('host', trip.tripId, 'partner');
  await visibility(page, true);
  await visibility(page, false);
  await page.getByText('Access ended', { exact: true }).waitFor();
  await dialog.waitFor({ state: 'detached' });
  await closed;
  assert.doesNotMatch(await page.locator('body').innerText(), /Private|Print itinerary|8\.95/);
});

test('shared print keeps the same preview, focused choice, warning and scroll positions during a different day edit', async t => {
  let local = createTrip({ title: 'Long route', startDate: '2038-04-01', endDate: '2038-04-16', currency: 'EUR' });
  for (let i = 0; i < 12; i++) {
    local = addVisit(local, local.days[0].dayId, { name: 'Gallery ' + (i + 1), location: 'Public square' });
  }
  const { phone, trip } = await fixture(t, { local });
  const { page, tap, text } = await phone('partner', undefined, 320);
  await page.evaluate(() => { window.open = () => null; });
  await tap('Print itinerary');
  const dialog = page.getByRole('dialog', { name: 'Print preview' });
  await dialog.getByLabel('Addresses and time zones').check();
  await tap('Print or save PDF');
  const warning = 'Allow a new window to print, then try again.';
  assert.equal(await dialog.getByRole('alert').innerText(), warning);
  const positions = await dialog.evaluate(node => {
    const list = node.querySelector('.print-days');
    const focus = node.querySelectorAll('fieldset')[1].querySelector('input');
    focus.focus({ preventScroll: true });
    node.scrollTop = 110;
    list.scrollTop = 180;
    window.review = { node, list, focus, day: list.querySelector('input'), paper: node.querySelector('.itinerary-paper'), updates: 0 };
    new MutationObserver(() => window.review.updates++).observe(node.querySelector('[role=status]'), { childList: true });
    return [node.scrollTop, list.scrollTop];
  });
  assert.ok(positions.every(value => value > 0));
  const add = (version, index, key, name) => plans.apply('host', trip.tripId, {
    key, base: baseOf(version), operation: { type: 'add', dayId: trip.days[index].dayId, visit: { name } },
  });
  const { trip: second } = await add(trip, 1, 'another-day', 'Second day stop');
  await text('Revision 2');
  const snapshot = () => dialog.evaluate(node => {
    const { node: original, list, focus, day, paper, updates } = window.review;
    return { same: original === node, focus: document.activeElement === focus, day: node.querySelector('.print-days input') === day,
      positions: [node.scrollTop, list.scrollTop], paper: node.querySelector('.itinerary-paper') === paper, updates };
  });
  assert.deepEqual(await snapshot(), { same: true, focus: true, day: true, positions, paper: true, updates: 0 });
  assert.equal(await dialog.getByRole('alert').innerText(), warning);
  assert.doesNotMatch(await dialog.locator('.itinerary-paper').innerText(), /Second day stop/);
  const { trip: third } = await add(second, 0, 'selected-day', 'Latest stop');
  await text('Revision 3');
  assert.deepEqual(await snapshot(), { same: true, focus: true, day: true, positions, paper: false, updates: 0 });
  assert.match(await dialog.getByRole('alert').innerText(), /selected itinerary changed/);
  assert.match(await dialog.locator('.itinerary-paper').innerText(), /Latest stop/);
  await add(third, 2, 'third-day', 'Third day stop');
  await text('Revision 4');
  assert.match(await dialog.getByRole('alert').innerText(), /selected itinerary changed/);
  await tap('Close preview');
  await focused(page.locator('#print-itinerary'));
  await tap('Print itinerary');
  await tap('Select all');
  const fresh = await dialog.locator('.itinerary-paper').innerText();
  for (const name of ['Latest stop', 'Second day stop', 'Third day stop']) assert.ok(fresh.includes(name));
});

for (const engine of [chromium, webkit]) test('shared print keeps keyboard focus on its opener through a live update in ' +
  engine.name(), async t => {
  const { phone, trip } = await fixture(t);
  const browser = await engine.launch();
  t.after(() => browser.close());
  const { page, text } = await phone(engine === chromium ? 'partner' : 'reader', browser);
  const opener = page.locator('#print-itinerary');
  await opener.press('Enter');
  const preview = page.getByRole('dialog', { name: 'Print preview' });
  await preview.waitFor();
  if (engine === chromium) await preview.getByRole('button', { name: 'Close preview' }).press('Enter');
  else await page.keyboard.press('Escape');
  await preview.waitFor({ state: 'detached' });
  await focused(opener);
  await plans.apply('host', trip.tripId, {
    key: 'live-print-update', base: baseOf(trip),
    operation: { type: 'add', dayId: trip.days[0].dayId, visit: { name: 'New stop' } },
  });
  await text('Revision 2');
  await focused(opener);
  await page.keyboard.press('Enter');
  await preview.locator('.itinerary-paper').getByText('New stop', { exact: true }).waitFor();
});

test('shared print stays closed while an editor continues an offline rename after reconnecting', async t => {
  const { phone } = await fixture(t);
  const { page, tap, fill, text, context } = await phone('partner', undefined, 320);
  await tap('Print itinerary');
  const dialog = page.getByRole('dialog', { name: 'Print preview' });
  await dialog.getByLabel('Addresses and time zones').check();
  await dialog.getByLabel('Trip title').check();
  await context.setOffline(true);
  await text('Offline · last confirmed plan');
  assert.equal(await dialog.count(), 0);
  assert.equal(await page.locator('#print-itinerary').count(), 0);
  await tap('Rename Gallery');
  await fill('Activity name', 'New gallery name');
  const field = page.getByLabel('Activity name', { exact: true });
  await field.evaluate(node => node.setSelectionRange(1, 4, 'backward'));
  await context.setOffline(false);
  await text('Confirmed');
  assert.equal(await dialog.count(), 0);
  await focused(field);
  assert.equal(await field.inputValue(), 'New gallery name');
  assert.deepEqual(await field.evaluate(node => [node.selectionStart, node.selectionEnd, node.selectionDirection]),
    [1, 4, 'backward']);
  await tap('Print itinerary');
  assert.ok(!await dialog.getByLabel('Trip title').isChecked());
  assert.ok(!await dialog.getByLabel('Addresses and time zones').isChecked());
  await tap('Close preview');
  assert.equal(await field.inputValue(), 'New gallery name');
});

test('shared print leaves a newly focused control alone during a scoped check', async t => {
  const { phone } = await fixture(t);
  const { page, tap, text } = await phone('partner');
  await tap('Print itinerary');
  const dialog = page.getByRole('dialog', { name: 'Print preview' });
  await dialog.getByLabel('Trip title').check();
  await visibility(page, true);
  const menu = page.locator('#language');
  await menu.focus();
  await visibility(page, false);
  await text('Confirmed');
  assert.equal(await dialog.count(), 0);
  await focused(menu);
  await tap('Print itinerary');
  assert.ok(!await dialog.getByLabel('Trip title').isChecked());
});

test('shared print survives a tab return, unrelated edits and cancellation without exposing a stale preview', async t => {
  const base = museumWeekend();
  const local = addExpense(base, base.days[0].dayId, { description: 'Hidden purchase', amountMinor: 950 });
  const { phone, trip } = await fixture(t, { local });
  const { page, tap, text } = await phone('partner');
  await tap('Print itinerary');
  await page.getByLabel('Payments in trip currency').check();
  const dialog = page.getByRole('dialog', { name: 'Print preview' });
  await dialog.getByLabel('Trip title').check();
  await dialog.getByLabel('Addresses and time zones').check();
  await page.evaluate(() => {
    const open = window.open;
    window.open = (...args) => {
      const child = open(...args);
      child.print = () => {};
      return child;
    };
  });
  const [child] = await Promise.all([page.waitForEvent('popup'), tap('Print or save PDF')]);
  const held = Promise.withResolvers();
  await page.route('**/shared/api', async route => {
    if (sharedAction(route.request()) === 'load') await held.promise;
    await route.continue();
  });
  await visibility(page, true);
  const read = page.waitForRequest(request => sharedAction(request) === 'load');
  await visibility(page, false);
  await read;
  assert.equal(await dialog.count(), 0);
  assert.doesNotMatch(await page.locator('body').innerText(), /Museum weekend|Lookout/);
  held.resolve();
  await text('Confirmed');
  assert.ok(!child.isClosed());
  assert.ok(await dialog.getByLabel('Trip title').isChecked());
  assert.ok(await dialog.getByLabel('Addresses and time zones').isChecked());
  const { trip: latest } = await plans.apply('host', trip.tripId, {
    key: 'second-day', base: baseOf(trip),
    operation: { type: 'add', dayId: trip.days[1].dayId, visit: { name: 'Outside selection' } },
  });
  await text('Revision 2');
  assert.ok(!child.isClosed());
  assert.doesNotMatch(await child.locator('body').innerText(), /Outside selection/);
  assert.ok(await dialog.getByLabel('Trip title').isChecked());
  const closed = child.waitForEvent('close');
  await visibility(page, true);
  await child.evaluate(() => { setTimeout(() => dispatchEvent(new Event('afterprint'))); });
  await closed;
  await visibility(page, false);
  await text('Confirmed');
  assert.ok(await dialog.getByLabel('Trip title').isChecked());
  assert.deepEqual(await dialog.locator('.print-days input').evaluateAll(rows => rows.map(r => r.checked)), [true, false]);
  await plans.apply('host', trip.tripId, {
    key: 'rename-printed', base: baseOf(latest),
    operation: { type: 'edit', visitId: trip.days[0].visits[0].visitId, changes: { name: 'Updated lookout' } },
  });
  await text('Revision 3');
  assert.ok(await dialog.getByLabel('Trip title').isChecked());
  assert.ok(await dialog.getByLabel('Payments in trip currency').isChecked());
  assert.match(await dialog.locator('.itinerary-paper').innerText(), /Updated lookout/);
  assert.match(await dialog.getByRole('alert').innerText(), /Review/);
});

test('direct shared printing explains unavailable access in both languages without revealing trip data', async t => {
  const { phone } = await fixture(t);
  const { page, tap } = await phone('partner');
  const hint = () => page.locator('body').getAttribute('data-print-hint');
  assert.match(await hint(), /Use Print itinerary/);
  await visibility(page, true);
  assert.match(await hint(), /unavailable/);
  await page.locator('#language').selectOption('es');
  const unavailable = 'Printing is unavailable until trip access is confirmed.';
  assert.ok(shared[unavailable]);
  assert.equal(await hint(), shared[unavailable]);
  await page.emulateMedia({ media: 'print' });
  const rendered = await page.evaluate(() => getComputedStyle(document.body, '::before').content);
  assert.ok(rendered.includes(shared[unavailable]));
  assert.doesNotMatch(await page.locator('body').innerText(), /Lookout|Museum weekend/);
  await page.emulateMedia({ media: 'screen' });
  await visibility(page, false);
  await page.getByRole('button', { name: shared['Print itinerary'] }).waitFor();
  await tap(shared['Sign out']);
  await page.getByText(shared['Signed out'], { exact: true }).waitFor();
  assert.equal(await hint(), shared[unavailable]);
});

for (const change of ['role', 'permissions']) {
  test('shared print retires after a change to ' + change + ' within the same scope', async t => {
    const { phone, post } = await fixture(t, { local: dinnerTrip() });
    const { page, tap, text } = await phone('partner');
    await tap('Print itinerary');
    await page.getByLabel('Reservation status and times').check();
    await visibility(page, true);
    const body = await (await post('partner', { action: 'load' })).json();
    if (change === 'role') body.role = 'viewer';
    else delete body.trip.reservations;
    await page.route('**/shared/api', route => sharedAction(route.request()) === 'load'
      ? route.fulfill({ json: body }) : route.continue());
    await visibility(page, false);
    await text('Confirmed');
    assert.equal(await page.getByRole('dialog').count(), 0);
    await tap('Print itinerary');
    if (change === 'role') assert.ok(!await page.getByLabel('Reservation status and times').isChecked());
    else assert.equal(await page.getByLabel('Reservation status and times').count(), 0);
  });
}

test('shared print hint uses the stored language during initial saved-day verification', async t => {
  const { phone } = await fixture(t);
  const { page, tap } = await phone('partner');
  await page.getByText('Offline access', { exact: true }).click();
  await tap('Save day offline');
  await page.getByText(/Saved day · Revision 1/).waitFor();
  await page.locator('#language').selectOption('es');
  const held = Promise.withResolvers();
  await page.route('**/shared/api', async route => {
    if (sharedAction(route.request()) === 'load') await held.promise;
    await route.continue();
  });
  const read = page.waitForRequest(request => sharedAction(request) === 'load');
  await page.reload({ waitUntil: 'commit' });
  await read;
  const hint = await page.locator('body').getAttribute('data-print-hint');
  held.resolve();
  await page.getByRole('button', { name: shared['Print itinerary'] }).waitFor();
  assert.equal(hint, shared['Printing is unavailable until trip access is confirmed.']);
});

test('switching language during a shared print check keeps an unchanged payment and booking window open', async t => {
  const base = dinnerTrip();
  const local = addExpense(base, base.days[0].dayId, { description: 'Private purchase', amountMinor: 895 });
  const { phone } = await fixture(t, { local });
  const { page, tap } = await phone('partner');
  const dialog = page.getByRole('dialog');
  await tap('Print itinerary');
  await dialog.getByLabel('Reservation status and times').check();
  await dialog.getByLabel('Payments in trip currency').check();
  await page.evaluate(() => {
    const open = window.open;
    window.open = (...args) => {
      const child = open(...args);
      child.print = () => {};
      return child;
    };
  });
  const [output] = await Promise.all([page.waitForEvent('popup'), tap('Print or save PDF')]);
  await visibility(page, true);
  const held = Promise.withResolvers();
  await page.route('**/shared/api', async route => {
    if (sharedAction(route.request()) === 'load') await held.promise;
    await route.continue();
  });
  const read = page.waitForRequest(request => sharedAction(request) === 'load');
  await visibility(page, false);
  await read;
  await page.locator('#language').selectOption('es');
  held.resolve();
  const paper = dialog.locator('.itinerary-paper');
  await paper.waitFor();
  assert.ok(!output.isClosed());
  assert.equal(await dialog.locator('[role=alert]').textContent(), '');
  assert.match(await paper.innerText(), /8,95/);
  assert.ok((await paper.innerText()).includes(shared['Confirmed booking']));
  assert.match(await output.locator('body').innerText(), /8\.95/);
  const closed = output.waitForEvent('close');
  await dialog.getByRole('button', { name: shared['Close preview'] }).click();
  await closed;
});

test('self-hosted device days preserve the old opt-in and isolate an explicitly selected multi-day reader', async t => {
  const { phone, origin, trip } = await fixture(t);
  const device = await phone('partner');
  await device.page.getByText('Keep days on this device', { exact: true }).click();
  await device.page.getByRole('checkbox', { name: /^Day 1 ·/ }).check();
  await device.page.getByRole('checkbox', { name: /^Day 2 ·/ }).check();
  await device.tap('Save selected days');
  await device.page.getByText(/2 saved days/).first().waitFor();
  await device.context.setOffline(true);
  await device.page.close();
  const reader = await device.context.newPage();
  reader.setDefaultTimeout(7500);
  await reader.goto(origin + '/shared/');
  await reader.getByRole('button', { name: 'Complete Lookout' }).click();
  await reader.getByText('Waiting to sync', { exact: true }).waitFor();
  assert.doesNotMatch(await reader.locator('body').innerText(), /Private traveler|Private diary/);
  // Chromium can reset navigator.onLine when the worker supplies a new document.
  const network = await device.context.newCDPSession(reader);
  const connection = offline => network.send('Network.overrideNetworkState', {
    offline, latency: 0, uploadThroughput: -1, downloadThroughput: -1,
  });
  await connection(true);
  await device.context.setOffline(false);
  await connection(false);
  await reader.getByText('Visits confirmed', { exact: true }).waitFor();
  await network.detach();
  assert.equal((await plans.load('host', trip.tripId)).trip.visitFacts.length, 1);
  await reader.getByRole('button', { name: 'Sign out' }).click();
  await reader.getByText('Signed out', { exact: true }).waitFor();
  assert.equal(await reader.evaluate(() => localStorage.getItem('travel-planner:selected-days:v2')), null);
});

test('offline edge returns to the self-hosted one-day fallback after multi-day expiry', async t => {
  const { phone, origin } = await fixture(t);
  const device = await phone('partner');
  await device.page.getByText('Keep days on this device', { exact: true }).click();
  await device.page.getByRole('checkbox', { name: /^Day 1 ·/ }).check();
  await device.tap('Save selected days');
  await device.page.getByRole('link', { name: 'Open saved days' }).waitFor();
  await device.page.evaluate(() => {
    const key = 'travel-planner:selected-days:v2';
    const copy = JSON.parse(localStorage.getItem(key));
    copy.savedAt -= 86400000;
    localStorage.setItem(key, JSON.stringify(copy));
  });
  await device.page.reload();
  await device.page.getByText('Offline access', { exact: true }).click();
  await device.tap('Save day offline');
  await device.page.getByText(/Saved day · Revision 1.*min ago/).waitFor();
  assert.equal(await device.page.evaluate(() => caches.has('travel-planner-reader-v2')), false);
  await device.context.setOffline(true);
  await device.page.close();
  const reader = await device.context.newPage();
  reader.setDefaultTimeout(7500);
  await reader.goto(origin + '/shared/');
  await reader.getByText(/Saved day · Revision 1.*min ago/).waitFor();
  await reader.getByRole('button', { name: 'Complete Lookout' }).waitFor();
  assert.equal(await reader.getByRole('heading', { name: /Day 2/ }).count(), 0);
});

test('reader safeguards distinguish an unverified self-hosted identity from explicit withdrawal', async t => {
  const { post, sessions, trip } = await fixture(t);
  sessions.get('partner').token = 'invalid/identity';
  assert.equal((await post('partner', { action: 'load' })).status, 401);
  sessions.get('partner').token = 'partner';
  await access.revoke('host', trip.tripId, 'partner');
  assert.equal((await post('partner', { action: 'load' })).status, 403);
});

test('Today identifies an omitted date in the self-hosted one-day copy in both languages', async t => {
  const { phone, origin, trip } = await fixture(t);
  const device = await phone('partner', undefined, 320);
  await device.page.clock.setFixedTime(new Date('2038-04-01T14:00:00'));
  await device.page.reload();
  await device.page.locator('#mobile-today').getByRole('heading', { name: 'Lookout' }).waitFor();
  await device.page.getByText('Offline access', { exact: true }).click();
  await device.page.getByLabel('Day to keep offline').selectOption(trip.days[1].dayId);
  await device.tap('Save day offline');
  await device.page.getByText(/Saved day · Revision 1/).waitFor();
  await device.context.setOffline(true);
  await device.page.close();
  const page = await device.context.newPage();
  page.setDefaultTimeout(6500);
  await page.goto(origin + '/shared/');
  await page.getByText(/Saved day · Revision 1/).waitFor();
  const card = page.locator('#mobile-today');
  const status = card.getByRole('status');
  const message = 'This copy doesn’t include today. Open the live trip to check for stops.';
  assert.equal(await status.innerText(), message);
  await page.locator('#language').selectOption('es');
  assert.equal(await status.innerText(), shared[message]);
  assert.doesNotMatch(await page.locator('body').innerText(), /Lookout|Gallery/);
  assert.equal(await card.getByRole('button').count(), 0);
  assert.ok(await card.evaluate(node => node.scrollWidth <= node.clientWidth));
  await page.clock.setFixedTime(new Date('2038-04-02T08:00:00'));
  await card.dispatchEvent('minute');
  assert.equal(await status.innerText(), shared['No stops planned for today.']);
  await page.locator('#language').selectOption('en');
  assert.equal(await status.innerText(), 'No stops planned for today.');
});

test('Today advances one self-hosted saved day during a queued visit and confirms it after another restart', async t => {
  const { phone, origin, trip } = await fixture(t);
  const device = await phone('host');
  const moment = new Date('2038-04-01T14:00:00Z');
  // Retry deadlines must advance while the local calendar stays on the trip.
  await device.page.clock.install({ time: moment });
  await device.page.reload();
  await device.page.getByText('Offline access', { exact: true }).click();
  await device.tap('Save day offline');
  await device.page.getByText(/Saved day · Revision 1/).waitFor();
  await device.context.setOffline(true);
  await device.page.close();
  let network;
  const connection = offline => network.send('Network.overrideNetworkState', {
    offline, latency: 0, uploadThroughput: -1, downloadThroughput: -1,
  });
  async function launch() {
    const page = await device.context.newPage();
    page.setDefaultTimeout(6000);
    await page.goto(origin + '/shared/');
    await page.getByText(/Saved day · Revision 1/).waitFor();
    // Keep navigator.onLine consistent with the blocked network when
    // Chromium loads a fresh document from the service worker.
    network = await device.context.newCDPSession(page);
    await connection(true);
    await page.waitForFunction(() => !navigator.onLine);
    return page;
  }
  let page = await launch();
  const card = () => page.locator('#mobile-today');
  await card().getByRole('heading', { name: 'Lookout' }).waitFor();
  await card().getByRole('button', { name: 'Mark visited' }).tap();
  await page.getByText('Pending · waiting for confirmation', { exact: true }).waitFor();
  for (const reopen of [false, true]) {
    if (reopen) {
      await page.close();
      page = await launch();
    }
    await card().getByRole('heading', { name: 'Gallery' }).waitFor();
    assert.match(await card().innerText(), /Next stop · visit queued for Lookout/);
    assert.doesNotMatch(await card().innerText(), /queued for Gallery/);
    assert.match(await card().innerText(), /Visits queued. Reconnect to confirm/);
    assert.equal(await card().getByRole('button', { name: 'Mark visited' }).count(), 0);
    assert.deepEqual((await plans.load('host', trip.tripId)).trip.visitFacts ?? [], []);
  }
  await device.context.setOffline(false);
  await connection(false);
  await page.getByText(/Saved day · Revision 2/).waitFor();
  await network.detach();
  await card().getByRole('heading', { name: 'Gallery' }).waitFor();
  await card().getByRole('button', { name: 'Mark visited' }).waitFor();
  assert.doesNotMatch(await card().innerText(), /visit queued/);
  assert.equal((await plans.load('host', trip.tripId)).trip.visitFacts.length, 1);
});

test('open spending details and keyboard focus survive an incoming edit and a language switch', async t => {
  const { phone } = await fixture(t);
  const reader = await phone('partner'), owner = await phone('host');
  const { page } = reader;
  const disclosure = page.locator('#summary .spending-summary summary');
  await disclosure.click();
  await disclosure.focus();
  const expanded = () => disclosure.evaluate(node => node.closest('details').open);
  assert.equal(await expanded(), true);
  await owner.tap('Rename Lookout');
  await owner.fill('Activity name', 'Hilltop');
  await owner.tap('Save activity');
  await reader.text('Revision 2');
  assert.equal(await expanded(), true);
  await focused(disclosure);
  await page.locator('#language').evaluate(input => {
    input.value = 'es';
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  assert.equal(await expanded(), true);
  await focused(disclosure);
  await disclosure.click();
  await page.locator('#language').selectOption('en');
  assert.equal(await expanded(), false);
});

test('the shared fund can pay without being named as a traveler who benefits', async t => {
  const { phone } = await fixture(t);
  const { page, tap, fill, text } = await phone('partner');
  await tap('Add expense for day 1');
  await fill('Description', 'Station lockers');
  await fill('Amount', '8');
  await page.getByRole('combobox', { name: 'Paid by' }).selectOption('shared-fund');
  await tap('Review expense');
  const draft = page.locator('#draft');
  await draft.getByText('Paid by · Shared fund', { exact: true }).waitFor();
  assert.doesNotMatch(await draft.innerText(), /Benefits ·/);
  await tap('Save expense');
  await text('Revision 2');
  await text('Station lockers');
  await page.reload();
  await text('Paid by · Shared fund');
  assert.doesNotMatch(await page.locator('body').innerText(), /Benefits · Shared fund/);
});
test('a route-only editor cannot bypass schedule restrictions using detailed additions or edits', async t => {
  const { trip, post } = await fixture(t, { local: dinnerTrip() });
  const grant = await access.issueInvitation('host', trip.tripId, { recipientUid: 'partner', role: 'editor' });
  await access.redeemInvitation('partner', trip.tripId, grant.code);
  const { scope } = await (await post('partner', { action: 'load' })).json();
  const { dayId, visitId } = trip.reservations[0];
  for (const [key, value] of Object.entries({ time: '08:00', timeZone: 'UTC', location: 'Pier',
    fixed: false, city: 'Bay', mode: 'Walking', durationMinutes: 600 })) {
    const detail = { name: 'Dinner', [key]: value };
    for (const operation of [{ type: 'edit', visitId, changes: detail }, { type: 'add', dayId, visit: detail }]) {
      const input = { base: baseOf(trip), key: operation.type + '-' + key, operation };
      const http = await post('partner', { action: 'apply', scope, input });
      assert.equal(http.status, 422);
      assert.deepEqual(await http.json(), {});
      await assert.rejects(plans.apply('partner', trip.tripId, input, scope),
        error => error.status === 422 && error.code === 'protected');
    }
  }
  assert.deepEqual((await plans.load('host', trip.tripId)).trip, trip);
});

for (const stage of ['installing', 'waiting', 'late update', 'stalled']) {
  test('saving through a slow legacy shell upgrade · ' + stage, async t => {
    const { phone, trip } = await fixture(t);
    const { page, tap } = await phone('partner');
    const open = () => page.getByText('Offline access', { exact: true }).click();
    await open();
    await tap('Save day offline');
    await page.getByText(/Saved day · Revision 1/).waitFor();
    const read = () => page.evaluate(() => localStorage.getItem('travel-planner:single-day:v1'));
    const before = await read();
    await page.clock.install();
    // Model an old worker that does not reply. Finish with the real
    // registered worker so the version and full cache must still match.
    await page.evaluate(async stage => {
      const { active, scope } = await navigator.serviceWorker.ready;
      const old = Object.assign(new EventTarget(), { state: 'activated', postMessage() {} });
      const next = Object.assign(new EventTarget(), {
        state: stage === 'waiting' ? 'installed' : 'installing',
        postMessage: (...args) => active.postMessage(...args),
      });
      const registration = { active: old, scope, [stage === 'waiting' ? 'waiting' : 'installing']: next };
      if (stage === 'late update') {
        registration.installing = null;
        old.postMessage = () => { registration.installing = next; };
      }
      navigator.serviceWorker.register = async () => registration;
      window.activateRelease = () => {
        registration.installing = registration.waiting = null;
        registration.active = next;
        next.state = 'activated';
        next.dispatchEvent(new Event('statechange'));
      };
    }, stage);
    await open();
    await page.getByLabel('Day to keep offline').selectOption(trip.days[1].dayId);
    await tap('Save day offline');
    await page.clock.fastForward(5000);
    assert.equal(await read(), before);
    assert.ok(await page.getByRole('button', { name: 'Save day offline' }).isDisabled());
    if (stage === 'stalled') {
      await page.clock.fastForward(60000);
      await page.getByText(/Could not save the day/).waitFor();
      assert.equal(await read(), before);
      assert.ok(await page.getByRole('button', { name: 'Save day offline' }).isEnabled());
    } else {
      await page.evaluate(() => window.activateRelease());
      await page.waitForFunction(id => JSON.parse(localStorage.getItem('travel-planner:single-day:v1')).dayId === id, trip.days[1].dayId);
      assert.equal(await page.getByText(/Could not save the day/).count(), 0);
    }
  });
}

for (const scenario of ['extra release', 'missing shell', 'incomplete shell', 'missing schedule', 'missing modes']) {
  test('a saved day follows the active shared shell · ' + scenario, async t => {
    const { phone, trip } = await fixture(t);
    const { page, tap } = await phone('partner');
    const open = () => page.getByText('Offline access', { exact: true }).click();
    await open();
    await tap('Save day offline');
    await page.getByText(/Saved day · Revision 1/).waitFor();
    const before = await page.evaluate(() => localStorage.getItem('travel-planner:single-day:v1'));
    const activeKey = await page.evaluate(async scenario => {
      const [active] = (await caches.keys()).filter(name => name.startsWith('travel-planner-shared-shell-'));
      const stale = await caches.open('travel-planner-shared-shell-' + 'f'.repeat(64));
      await stale.put('./', new Response('Stale release'));
      if (scenario === 'missing shell') await caches.delete(active);
      if (scenario === 'incomplete shell') await (await caches.open(active)).delete('./i18n/language.mjs');
      if (scenario === 'missing schedule') await (await caches.open(active)).delete('./itinerary.mjs');
      if (scenario === 'missing modes') await (await caches.open(active)).delete('./transport.mjs');
      return active;
    }, scenario);
    await open();
    await page.getByLabel('Day to keep offline').selectOption(trip.days[1].dayId);
    await tap('Save day offline');
    if (scenario === 'extra release') {
      await page.waitForFunction(id => JSON.parse(localStorage.getItem('travel-planner:single-day:v1')).dayId === id, trip.days[1].dayId);
      assert.equal(await page.getByText(/Could not save the day/).count(), 0);
    } else {
      await page.getByText(/Could not save the day/).waitFor();
      assert.equal(await page.evaluate(() => localStorage.getItem('travel-planner:single-day:v1')), before);
      if (scenario === 'missing shell') assert.ok(!await page.evaluate(name => caches.has(name), activeKey));
    }
  });
}

for (const kind of ['add', 'move', 'approveDelay']) {
  test('guest undo cannot change a restricted schedule after ' + kind, async t => {
    const { trip, post, phone } = await fixture(t, { local: dinnerTrip() });
    const { tripId } = trip;
    const dayId = trip.days[0].dayId;
    const grant = await access.issueInvitation('host', tripId, { recipientUid: 'partner', role: 'editor' });
    await access.redeemInvitation('partner', tripId, grant.code);
    const read = async who => (await post(who, { action: 'load' })).json();
    const { scope } = await read('partner');
    const send = (base, operation) => post('partner', { action: 'apply', scope,
      input: { key: crypto.randomUUID(), base, operation } });
    const add = { type: 'add', dayId, visit: { name: 'Extra stop' } };
    let operation = add;
    if (kind === 'move') {
      operation = { type: 'move', dayId: trip.days[1].dayId, visitId: trip.days[0].visits[1].visitId, confirmed: true };
    } else if (kind === 'approveDelay') {
      const query = { dayId, baseTime: '17:20', delayMinutes: 50 };
      const report = await plans.delay('host', tripId, { base: baseOf(trip), query }, (await read('host')).scope);
      operation = { type: 'approveDelay', query, candidateId: report.options[0].candidateId };
    }
    const result = await plans.apply('host', tripId, { key: crypto.randomUUID(), base: baseOf(trip), operation });
    const loaded = await read('partner');
    assert.equal(loaded.trip.undo, null);
    const { page } = await phone('partner');
    assert.equal(await page.getByRole('button', { name: 'Add activity for day 1' }).count(), 0);
    for (const input of [add, { type: 'undo' }]) {
      const rejected = await send(baseOf(result.trip), input);
      assert.equal(rejected.status, 422);
      assert.deepEqual(await rejected.json(), { reason: 'protected' });
    }
    assert.deepEqual((await plans.load('host', tripId)).trip, result.trip);
  });
}

for (const engine of [chromium, webkit]) {
  test('integrated schedule switches language without changing the selected day, text or approval · ' + engine.name(), async t => {
    const { phone, trip } = await fixture(t, { local: scheduleTrip() });
    const browser = await engine.launch();
    t.after(() => browser.close());
    const { page, tap, text } = await phone('partner', browser, 320);
    const opener = page.getByRole('button', { name: 'Edit schedule Lookout', exact: true });
    await opener.press('Enter');
    const day = page.locator('#draft [name=dayId]');
    await focused(day);
    await day.selectOption(trip.days[1].dayId);
    await page.getByLabel('Destination', { exact: true }).fill('Café del Sol');
    await page.getByRole('combobox', { name: 'Transport', exact: true }).selectOption('bus');
    const language = page.locator('#language');
    await language.selectOption('es');
    const spanish = shared['Edit schedule {0}'].replace('{0}', 'Lookout');
    await text(spanish);
    assert.equal(await day.inputValue(), trip.days[1].dayId);
    assert.equal(await page.getByLabel(shared.Destination).inputValue(), 'Café del Sol');
    assert.equal(await day.locator('option:checked').innerText(), shared['Day {0}'].replace('{0}', '2') + ' · 02/04/2038');
    assert.equal(await page.getByRole('combobox', { name: shared.Transport, exact: true }).locator('option:checked').innerText(), shared.Bus);
    await tap(shared['Review schedule']);
    await text(shared['Changing the destination resets its saved venue and travel details.']);
    const check = page.getByLabel(shared['I reviewed the scheduling warnings.']);
    await check.check();
    await fits(page);
    await language.selectOption('en');
    assert.ok(await page.getByLabel('I reviewed the scheduling warnings.').isChecked());
    await language.selectOption('es');
    await tap(shared['Save schedule']);
    await text(shared['Revision '] + '2');
    await focused(page.getByRole('button', { name: spanish, exact: true }));
    const moved = page.locator('#plan article').filter({ hasText: 'Lookout' });
    assert.ok((await moved.innerText()).includes(shared.Bus));
    const saved = (await plans.load('host', trip.tripId)).trip;
    const visit = saved.days[1].visits.at(-1);
    assert.deepEqual([visit.visitId, visit.location, visit.mode, visit.note],
      [trip.days[0].visits[0].visitId, 'Café del Sol', 'bus', trip.days[0].visits[0].note]);
    await tap(spanish);
    await page.keyboard.press('Escape');
    await focused(page.getByRole('button', { name: spanish, exact: true }));
  });
}

test('integrated schedule omits a protected day from source actions and destination choices', async t => {
  const local = scheduleTrip();
  const first = local.days[0], second = local.days[1];
  const { phone, trip, post } = await fixture(t, { local: reserveSlot(local, first, first.visits[0]) });
  const grant = await access.issueInvitation('host', trip.tripId, { recipientUid: 'partner', role: 'editor' });
  await access.redeemInvitation('partner', trip.tripId, grant.code);
  const { page, tap } = await phone('partner');
  assert.equal(await page.getByRole('button', { name: /^Edit schedule (Lookout|Gallery)$/ }).count(), 0);
  assert.equal(await page.getByRole('button', { name: /^Rename (Lookout|Gallery)$/ }).count(), 2);
  await tap('Edit schedule Park');
  assert.deepEqual(await page.locator('#draft [name=dayId] option').evaluateAll(nodes => nodes.map(n => n.value)), [second.dayId]);
  await tap('Cancel draft');
  await focused(page.getByRole('button', { name: 'Edit schedule Park' }));
  const { scope } = await (await post('partner', { action: 'load' })).json();
  for (const [from, to] of [[first, second], [second, first]]) {
    const input = { base: baseOf(trip), visitId: from.visits.at(-1).visitId, dayId: to.dayId, changes: { time: '08:00' } };
    const rejected = await post('partner', { action: 'reviewSchedule', scope, input });
    assert.equal(rejected.status, 422);
    assert.deepEqual(await rejected.json(), {});
  }
  assert.deepEqual((await plans.load('host', trip.tripId)).trip, trip);
});

test('integrated schedule drops approval if the owner locks the selected day after review', async t => {
  const { phone, trip } = await fixture(t, { local: scheduleTrip() });
  const { tripId } = trip;
  const grant = await access.issueInvitation('host', tripId, { recipientUid: 'partner', role: 'editor' });
  await access.redeemInvitation('partner', tripId, grant.code);
  const { page, tap, text } = await phone('partner');
  await tap('Edit schedule Lookout');
  await page.getByLabel('Trip day').selectOption(trip.days[1].dayId);
  await tap('Review schedule');
  await page.getByRole('button', { name: 'Save schedule' }).waitFor();
  const owner = createLibrary({ db, access, ownerUid: 'host', pilotTripId: tripId });
  const next = reserveSlot(trip, trip.days[1], trip.days[1].visits[0], '11:00');
  await owner({ uid: 'host', token: 'host' }, { action: 'save', trip: next, expectedRevision: trip.revision });
  await text('Revision 2');
  const draft = page.locator('#draft');
  assert.equal(await draft.getByRole('button').count(), 1);
  await page.locator('#language').selectOption('es');
  await draft.getByText(shared['Schedule changes are unavailable on this day.']).waitFor();
  assert.doesNotMatch(await draft.innerText(), /Private slot|11:00/);
  await tap(shared['Cancel draft']);
  await focused(page.getByRole('button', { name: shared['Edit schedule {0}'].replace('{0}', 'Lookout'), exact: true }));
  assert.deepEqual((await plans.load('host', tripId)).trip.days, trip.days);
});

test('a draft error stays linked without repeated alerts on revision, resume or translation', async t => {
  const { phone, trip } = await fixture(t);
  const { page, tap, fill } = await phone('partner');
  await tap('Add expense for day 1');
  await fill('Description', 'Ferry');
  await fill('Amount', 'oops');
  await tap('Review expense');
  const error = page.locator('#draft-error');
  const field = page.locator('#draft [name=amount]');
  await focused(field);
  assert.equal(await error.getAttribute('role'), 'alert');
  await visibility(page, true);
  await visibility(page, false);
  await focused(field);
  assert.equal(await error.getAttribute('role'), null);
  await page.locator('#language').selectOption('es');
  assert.equal(await error.getAttribute('role'), null);
  assert.equal(await field.getAttribute('aria-describedby'), 'draft-error');
  const node = await treeNode(page, 'textbox', shared.Amount);
  assert.equal(node.properties.invalid, 'true');
  assert.equal(node.description, shared['Check the amount and currency.']);
  await field.fill('4,50');
  assert.equal(await error.count(), 0);
  await renameInBackground(trip, page, key => shared[key]);
  // Hide the old roster until a fresh review, even after an unrelated edit.
  assert.equal(await error.count(), 0);
  assert.equal(await field.count(), 0);
  await tap(shared['Review latest travelers']);
  assert.equal(await field.inputValue(), '4,50');
  await field.fill('oops');
  await tap(shared['Review expense']);
  assert.equal(await error.getAttribute('role'), 'alert');
  await focused(field);
  assert.equal((await plans.load('host', trip.tripId)).trip.expenses.length, 0);
});

test('the guest announces the delay failure once and keeps the translated text visible', async t => {
  const { phone } = await fixture(t, { local: dinnerTrip() });
  const { page, tap, fill } = await phone('partner');
  await page.route('**/shared/api', route => sharedAction(route.request()) === 'delay'
    ? route.fulfill({ status: 422 }) : route.continue());
  await tap('Compare after a delay on day 1');
  await fill('Delay (min)', '50');
  await tap('Compare options');
  const error = page.locator('#draft-error');
  await error.waitFor();
  assert.equal(await error.getAttribute('role'), 'alert');
  const original = await error.innerText();
  await page.locator('#language').selectOption('es');
  assert.equal(await error.innerText(), shared[original]);
  assert.equal(await error.getAttribute('role'), null);
  await tap(shared['Compare options']);
  await page.locator('#draft-error[role=alert]').waitFor();
});

async function movingGuest(t) {
  const start = museumWeekend();
  const target = start.days[1].dayId;
  const local = addVisit(addVisit(start, target, { name: 'Pier' }), target, { name: 'Ferry' });
  const { trip, phone } = await fixture(t, { local });
  const guest = await phone('partner');
  const owner = await phone('host');
  const { page, tap } = guest;
  const previews = [];
  page.on('request', request => {
    if (sharedAction(request) === 'preview') previews.push(request.postDataJSON().input.operations[0]);
  });
  await page.setViewportSize({ width: 320, height: 640 });
  await tap('Move Gallery');
  const position = page.getByRole('combobox', { name: 'Position', exact: true });
  await position.selectOption({ label: 'Before Ferry' });
  const order = async () => (await plans.load('host', trip.tripId)).trip.days[1].visits.map(v => v.name);
  return { guest, owner, position, previews, order };
}

for (const reviewed of [false, true]) {
  test('shared move anchor follows the chosen stop when another leaves the day · ' + reviewed, async t => {
    const { guest, owner, position, previews, order } = await movingGuest(t);
    const { page, tap, text } = guest;
    if (reviewed) {
      await tap('Review move');
      await page.getByRole('button', { name: 'Approve move' }).waitFor();
    } else await position.focus();
    await owner.tap('Move Pier');
    await owner.tap('Review move');
    await owner.tap('Approve move');
    await text('Revision 2');
    if (!reviewed) {
      await focused(position);
      assert.equal(await position.locator('option:checked').innerText(), 'Before Ferry');
    }
    await tap('Recompute proposal');
    await page.getByRole('button', { name: 'Approve move', disabled: false }).waitFor();
    assert.equal(previews.at(-1).index, 0);
    await tap('Approve move');
    await text('Revision 3');
    assert.deepEqual(await order(), ['Gallery', 'Ferry']);
    await focused(page.getByRole('button', { name: 'Move Gallery' }));
  });
}

test('Last follows the current end after an extra visit arrives during a reviewed move', async t => {
  const { guest, owner, position, previews, order } = await movingGuest(t);
  const { page, tap, text } = guest;
  await position.selectOption({ label: 'Last' });
  await tap('Review move');
  await page.getByRole('button', { name: 'Approve move' }).waitFor();
  await owner.tap('Move Lookout');
  await owner.tap('Review move');
  await owner.tap('Approve move');
  await text('Revision 2');
  await tap('Recompute proposal');
  await page.getByRole('button', { name: 'Approve move', disabled: false }).waitFor();
  assert.equal(previews.at(-1).index, 3);
  await tap('Approve move');
  await text('Revision 3');
  assert.deepEqual(await order(), ['Pier', 'Ferry', 'Lookout', 'Gallery']);
});

for (const [reviewed, event] of [[false, 'completion'], [true, 'completion'], [true, 'move']]) {
  test('shared move anchor requires another explicit choice after ' + event + ' · ' + reviewed, async t => {
    const { guest, owner, position, previews, order } = await movingGuest(t);
    const { page, tap, text } = guest;
    if (reviewed) {
      await tap('Review move');
      await page.getByRole('button', { name: 'Approve move' }).waitFor();
    } else await position.focus();
    if (event === 'move') {
      await owner.tap('Move Ferry');
      await owner.tap('Review move');
      await owner.tap('Approve move');
    } else {
      await owner.tap('Complete Ferry');
      await owner.tap('Confirm visit');
    }
    await text('Revision 2');
    assert.equal(await page.getByRole('button', { name: 'Recompute proposal' }).count(), 0);
    assert.ok(await page.locator('#shared-submit').isDisabled());
    assert.equal(await position.inputValue(), '');
    assert.ok(await position.locator('option:checked').innerText());
    assert.equal(await position.getAttribute('aria-invalid'), 'true');
    assert.equal(previews.length, Number(reviewed));
    await page.locator('#language').selectOption('es');
    const translated = page.getByRole('combobox', { name: shared.Position });
    const notice = shared['The chosen position is unavailable. Choose another position before reviewing.'];
    assert.equal((await treeNode(page, 'combobox', shared.Position)).description, notice);
    await fits(page);
    await translated.focus();
    await page.keyboard.type(shared['Before '].slice(0, 3));
    await focused(translated);
    assert.equal(await translated.getAttribute('aria-invalid'), null);
    await tap(shared['Recompute proposal']);
    await page.getByRole('button', { name: shared['Approve move'], disabled: false }).waitFor();
    assert.equal(previews.at(-1).index, 0);
    await tap(shared['Approve move']);
    await page.getByText(shared['Revision '] + '3', { exact: true }).waitFor();
    assert.deepEqual(await order(), event === 'move' ? ['Gallery', 'Pier'] : ['Gallery', 'Pier', 'Ferry']);
  });
}

async function delayedGuestAction(t, engine, request) {
  const delay = request === 'delay', save = request === 'apply', schedule = request === 'reviewSchedule';
  const { phone } = await fixture(t, { local: delay ? dinnerTrip() : schedule ? scheduleTrip() : museumWeekend() });
  const browser = await engine.launch();
  t.after(() => browser.close());
  const { page, tap, fill } = await phone('partner', browser);
  await page.setViewportSize({ width: 320, height: 360 });
  const release = Promise.withResolvers();
  t.after(() => release.resolve());
  await page.route('**/shared/api', async route => {
    if (sharedAction(route.request()) === request) await release.promise;
    await route.continue();
  });
  await tap(delay ? 'Compare after a delay on day 1' : save ? 'Rename Gallery' : schedule ? 'Edit schedule Lookout' : 'Move Lookout');
  if (delay) await fill('Delay (min)', '50');
  if (schedule) await fill('Destination', 'Seaside');
  if (save) await fill('Activity name', 'City gallery');
  const waiting = page.waitForRequest(req => sharedAction(req) === request);
  await tap(delay ? 'Compare options' : save ? 'Save activity' : schedule ? 'Review schedule' : 'Review move');
  await waiting;
  const reply = page.getByRole('button', {
    name: delay ? 'Review Keep one more stop' : save ? 'Rename City gallery' : schedule ? 'Save schedule' : 'Approve move', exact: true,
  });
  async function finish() {
    release.resolve();
    await reply.waitFor();
  }
  return { page, finish, reply };
}

for (const request of ['preview', 'delay', 'apply', 'reviewSchedule']) {
  for (const engine of [chromium, webkit]) {
    test(engine.name() + ' keeps the guest reading the itinerary while waiting for ' + request, async t => {
      const { page, finish } = await delayedGuestAction(t, engine, request);
      const reading = request === 'apply' ? page.locator('#plan article strong').last() : page.locator('#plan section h2').first();
      await reading.evaluate(node => node.scrollIntoView({ block: 'center' }));
      if (engine === webkit) await reading.tap();
      else await reading.click();
      assert.ok(await page.evaluate(() => document.activeElement === document.body));
      const top = (await reading.boundingBox()).y;
      await finish();
      assert.ok(await page.evaluate(() => document.activeElement === document.body));
      const offset = (await reading.boundingBox()).y - top;
      assert.ok(Math.abs(offset) <= 2, 'Reading position changed by ' + offset);
    });
  }

  test('WebKit tap stays in the panel when the guest waits for ' + request, async t => {
    const { page, finish, reply } = await delayedGuestAction(t, webkit, request);
    const heading = page.locator('#draft-heading');
    await focused(heading);
    await finish();
    await focused(request === 'apply' ? reply : heading);
  });
}

for (const reviewed of [false, true]) {
  test('a shortened trip describes the missing day and requires a fresh selection · ' + reviewed, async t => {
    const { phone, trip } = await fixture(t);
    const { page, tap, text } = await phone('partner');
    await page.setViewportSize({ width: 320, height: 640 });
    await tap('Move Lookout');
    if (reviewed) {
      await tap('Review move');
      await page.getByRole('button', { name: 'Approve move' }).waitFor();
    }
    const library = createLibrary({ db, access, ownerUid: 'host', pilotTripId: trip.tripId });
    await library({ uid: 'host', token: 'host' }, {
      action: 'save', trip: updateTrip(trip, { endDate: trip.startDate }), expectedRevision: trip.revision,
    });
    await text('Revision 2');
    const day = page.locator('#draft [name=dayId]');
    const position = page.locator('#draft [name=index]');
    if (!reviewed) await focused(day);
    const error = 'The chosen day is no longer in this trip. Choose another day.';
    for (const language of ['en', 'es']) {
      const label = key => language === 'es' ? shared[key] : key;
      await page.locator('#language').selectOption(language);
      assert.equal(await day.inputValue(), '');
      assert.equal(await day.locator('option:checked').innerText(), label('Choose a day from this trip.'));
      assert.equal(await day.getAttribute('aria-describedby'), 'move-day-error');
      assert.ok(await position.isDisabled());
      assert.equal(await position.getAttribute('aria-invalid'), null);
      assert.equal(await page.locator('#move-position-error').count(), 0);
      const node = await treeNode(page, 'combobox', label('Move to day'));
      assert.equal(node.properties.invalid, 'true');
      assert.equal(node.description, label(error));
      assert.equal(await page.locator('#shared-compare-latest').count(), 0);
      assert.ok(await page.locator('#shared-submit').isDisabled());
      await fits(page);
    }
    await day.focus();
    await page.keyboard.type(shared['Day '] + '1');
    await focused(day);
    assert.ok(await position.isEnabled());
    assert.equal(await day.getAttribute('aria-invalid'), null);
    assert.equal(await day.getAttribute('aria-describedby'), null);
    assert.equal(await page.locator('#move-day-error').count(), 0);
    await tap(shared['Recompute proposal']);
    await tap(shared['Approve move']);
    await text(shared['Revision '] + '3');
    const saved = (await plans.load('host', trip.tripId)).trip;
    assert.equal(saved.days.length, 1);
    assert.deepEqual(saved.days[0].visits.map(visit => visit.name), ['Gallery', 'Lookout']);
  });
}

test('activity validation stays linked without a second announcement after a background edit', async t => {
  const { trip, phone } = await fixture(t);
  const { page, tap } = await phone('partner');
  await tap('Add activity for day 1');
  await tap('Save activity');
  const field = page.locator('#draft [name=name]');
  const error = page.locator('#draft-error');
  assert.equal(await error.getAttribute('role'), 'alert');
  await focused(field);
  await renameInBackground(trip, page);
  await focused(field);
  assert.equal(await error.getAttribute('role'), null);
  assert.equal(await field.getAttribute('aria-describedby'), 'draft-error');
  await page.locator('#language').selectOption('es');
  assert.equal(await error.innerText(), shared['Enter an activity name.']);
  assert.equal(await error.getAttribute('role'), null);
  await tap(shared['Compare with latest']);
  await tap(shared['Save activity']);
  assert.equal(await error.getAttribute('role'), 'alert');
});

test('invalid proposal files expose one translated error through background revisions and retries', async t => {
  const { phone, trip } = await fixture(t);
  const { page } = await phone('partner');
  const file = page.locator('#shared-proposal');
  const warning = page.locator('#shared-proposal-error');
  const message = 'Choose a single move proposal for this trip.';
  for (const contents of ['{', '{"tripId":"other"}']) {
    await file.setInputFiles({ name: 'invalid.json', mimeType: 'application/json', buffer: Buffer.from(contents) });
    await page.getByRole('alert').filter({ hasText: message }).waitFor({ timeout: 1600 });
    assert.equal(await file.getAttribute('aria-invalid'), 'true');
    assert.equal(await file.getAttribute('aria-describedby'), 'shared-proposal-error');
    assert.equal(await warning.count(), 1);
    assert.equal(await page.getByLabel('Review proposal file', { exact: true }).count(), 1);
  }
  await renameInBackground(trip, page);
  assert.equal(await warning.innerText(), message);
  assert.equal(await warning.getAttribute('role'), null);
  await page.locator('#language').selectOption('es');
  assert.equal(await warning.innerText(), shared[message]);
  assert.equal(await warning.getAttribute('role'), null);
  assert.equal(await file.getAttribute('aria-describedby'), 'shared-proposal-error');
  assert.equal((await plans.load('host', trip.tripId)).trip.revision, trip.revision + 1);
});

test('integrated schedule announces a new error once and keeps it translated through a rerender', async t => {
  const { phone } = await fixture(t, { local: scheduleTrip() });
  const { page, tap } = await phone('partner');
  await tap('Edit schedule Lookout');
  await tap('Review schedule');
  const error = page.locator('#draft-error');
  assert.equal(await error.getAttribute('role'), 'alert');
  const message = await error.innerText();
  assert.equal(message, 'Change a schedule detail before reviewing.');
  await page.locator('#language').selectOption('es');
  assert.equal(await error.innerText(), shared[message]);
  assert.equal(await error.getAttribute('role'), null);
  await page.locator('#draft [name=timeZone]').fill('Invalid/Zone');
  await tap(shared['Review schedule']);
  const invalid = 'Check your details or ask the owner about protected stops.';
  await page.getByText(shared[invalid], { exact: true }).waitFor();
  assert.equal(await error.getAttribute('role'), 'alert');
  await page.locator('#language').selectOption('en');
  assert.equal(await error.innerText(), invalid);
  assert.equal(await error.getAttribute('role'), null);
  await tap('Cancel draft');
  await focused(page.getByRole('button', { name: 'Edit schedule Lookout', exact: true }));
});

test('a shared poll rechecks viewer scope, denies hidden selectors and never sends another member’s ballot', async t => {
  const { trip, post } = await fixture(t);
  const actor = async uid => {
    const { scope } = await (await post(uid, { action: 'load' })).json();
    return input => post(uid, { action: 'poll', scope, input });
  };
  const owner = await actor('host'), viewer = await actor('reader'), editor = await actor('partner');
  const open = { op: 'open', previous: null, key: crypto.randomUUID(), expectedRevision: trip.revision, kind: 'accommodation',
    labels: ['The Lodge', 'The Cottage'], confirmed: true };
  assert.equal((await viewer(open)).status, 403);
  const started = await owner(open);
  assert.equal(started.status, 200);
  const { poll: { id } } = await started.json();
  assert.equal((await viewer({ op: 'load', tripId: trip.tripId })).status, 422);
  assert.equal((await post('reader', { action: 'poll', input: { op: 'load' } })).status, 403);
  const input = { op: 'vote', id, choice: 0, version: 0 };
  assert.equal((await viewer(input)).status, 200);
  const visible = await (await editor({ op: 'load' })).json();
  assert.deepEqual(visible.poll.counts, [1, 0]);
  assert.equal(visible.poll.mine, null);
  assert.doesNotMatch(JSON.stringify(visible), /reader|partner|host|Private|traveler|ballot|membership/);
  assert.equal((await editor({ op: 'close', id })).status, 403);
  await access.revoke('host', trip.tripId, 'reader');
  assert.equal((await viewer(input)).status, 403);
  assert.deepEqual((await (await owner({ op: 'close', id })).json()).poll.counts, [0, 0]);
  assert.equal((await editor(input)).status, 409);
});

for (const scenario of ['background rename', 'stale review', 'rejected write']) {
  test('an expense preserves choices and requires fresh review after ' + scenario, async t => {
    const local = updateTrip(museumWeekend(), { participants: ['Sky', 'River'] });
    const { phone, trip } = await fixture(t, { local });
    const { page, tap, fill } = await phone('partner');
    const calls = [];
    let interrupted = false;
    await page.route('**/shared/api', route => {
      const action = sharedAction(route.request());
      calls.push(action);
      if (!interrupted && ((scenario === 'stale review' && action === 'reviewExpense')
          || (scenario === 'rejected write' && action === 'apply'))) {
        interrupted = true;
        return route.fulfill({ status: action === 'apply' ? 422 : 409 });
      }
      return route.continue();
    });
    await tap('Add expense for day 1');
    const input = key => page.locator('#draft [name="' + key + '"]');
    const [first, second] = trip.participants;
    await fill('Description', 'Botanical garden');
    await fill('Amount', '12.34');
    await input('payerId').selectOption(second.id);
    await input('split').selectOption('exact');
    await input('exact-' + first.id).fill('4.34');
    await input('exact-' + second.id).fill('8');
    await input('benefits-' + first.id).check();
    await input('reimburse').check();
    if (scenario === 'background rename') {
      await renameInBackground(trip, page);
    } else {
      await tap('Review expense');
      if (scenario === 'rejected write') await tap('Save expense');
    }
    if (scenario === 'rejected write') {
      await page.locator('#draft-error').waitFor({ timeout: 2500 });
      assert.equal(await page.locator('#draft-error').innerText(), 'The change was rejected. Check your draft.');
      assert.doesNotMatch(await page.locator('#draft').innerText(), /traveler link changed/);
    } else {
      await tap('Review latest travelers');
      if (scenario === 'stale review') {
        assert.ok(calls.lastIndexOf('load') > calls.indexOf('reviewExpense'));
      }
    }
    assert.equal(await input('payerId').inputValue(), second.id);
    assert.equal(await input('split').inputValue(), 'exact');
    assert.equal(await input('exact-' + first.id).inputValue(), '4.34');
    assert.equal(await input('exact-' + second.id).inputValue(), '8');
    assert.equal(await input('benefits-' + first.id).isChecked(), true);
    assert.equal(await input('reimburse').isChecked(), true);
    assert.equal(await page.getByRole('button', { name: 'Save expense' }).count(), 0);
    assert.equal((await plans.load('host', trip.tripId)).trip.expenses.length, trip.expenses.length);
    await tap('Review expense');
    await tap('Save expense');
    await page.locator('#plan').getByText('Botanical garden', { exact: true }).waitFor();
    const saved = (await plans.load('host', trip.tripId)).trip.expenses;
    assert.equal(saved.length, trip.expenses.length + 1);
    assert.equal(saved.at(-1).payerId, second.id);
    assert.deepEqual(saved.at(-1).allocations.map(item => item.amountMinor), [434, 800]);
  });
}
test('renaming a stop cannot drop an unpriced leg on a protected day', async t => {
  const local = dinnerTrip();
  for (const leg of local.routeData.legs) leg.estimateMinor = null;
  const { trip, post } = await fixture(t, { local });
  const grant = await access.issueInvitation('host', trip.tripId, { recipientUid: 'partner', role: 'editor' });
  await access.redeemInvitation('partner', trip.tripId, grant.code);
  const { scope } = await (await post('partner', { action: 'load' })).json();
  const { visitId } = trip.days[0].visits.find(visit => visit.name === 'Lookout');
  const input = { base: baseOf(trip), key: 'protected-rename',
    operation: { type: 'edit', visitId, changes: { name: 'Overlook' } } };
  const result = await post('partner', { action: 'apply', scope, input });
  assert.equal(result.status, 422);
  assert.deepEqual(await result.json(), { reason: 'protected' });
  assert.deepEqual((await plans.load('host', trip.tripId)).trip, trip);
});

for (const reply of ['visible', 'hidden', 'hidden failure']) {
  const finishHidden = reply !== 'visible';
  test('a pending invitation keeps its status through an access check · ' + reply, async t => {
    const entered = Promise.withResolvers(), released = Promise.withResolvers();
    const { phone } = await fixture(t, {
      async invitations({ input }) {
        if (input.action === 'invite') {
          entered.resolve();
          await released.promise;
          if (reply === 'hidden failure') throw new Error('Unavailable');
        }
        return { members: [] };
      },
    });
    const { page, text, tap, fill } = await phone('host');
    try {
      await tap('Manage access');
      const address = page.getByLabel('Google account email');
      await fill('Google account email', ['friend','example.invalid'].join('@'));
      await focused(address);
      await visibility(page, true);
      const status = page.locator('#status');
      await focused(status);
      await visibility(page, false);
      await text('Confirmed');
      await focused(address);
      await tap('Invite');
      await entered.promise;
      const panel = page.locator('#extensions .invitations');
      const heading = panel.getByRole('heading', { name: 'Who can open this trip', exact: true });
      const result = panel.locator('[role=status]');
      await focused(heading);
      assert.equal(await result.innerText(), 'Updating access…');
      await visibility(page, true);
      await focused(status);
      const failed = reply === 'hidden failure';
      const final = panel.getByText(failed ? /Could not confirm the change/ : /Invitation saved/);
      if (finishHidden) {
        released.resolve();
        await final.waitFor({ state: 'attached' });
      }
      await visibility(page, false);
      await text('Confirmed');
      if (failed) {
        await focused(panel.getByRole('alert'));
        await tap('Refresh access');
        await focused(address);
      } else {
        await focused(finishHidden ? result : heading);
        released.resolve();
        await final.waitFor();
        await focused(finishHidden ? result : heading);
        // A later access check must not replay a result that was already visible.
        await visibility(page, true);
        await focused(status);
        await visibility(page, false);
        await text('Confirmed');
        await focused(finishHidden ? result : heading);
      }
      await address.focus();
      await visibility(page, true);
      const language = page.locator('#language');
      await language.focus();
      await visibility(page, false);
      await text('Confirmed');
      await focused(language);
    } finally { released.resolve(); }
  });
}


test('canceling an approved schedule preview leaves both histories, revisions and guest undo unchanged', async t => {
  const { trip, phone } = await fixture(t, { local: scheduleTrip() });
  const { tripId } = trip;
  const snapshot = async () => {
    const history = user => plans.history(user, tripId, { topic: 'all', before: null });
    const marker = await db.doc('tripAccess/' + tripId).get();
    return { owner: await history('host'), guest: await history('partner'),
      revision: (await plans.load('host', tripId)).trip.revision, undo: marker.get('guestUndoRevision') };
  };
  const before = await snapshot();
  const { page, tap } = await phone('partner');
  await tap('Edit schedule Lookout');
  await page.getByLabel('Transport').selectOption('cycling');
  await tap('Review schedule');
  await page.getByLabel('I reviewed the scheduling warnings.').check();
  await tap('Cancel draft');
  await page.getByRole('button', { name: 'Edit schedule Lookout' }).waitFor();
  assert.deepEqual(await snapshot(), before);
});

test('shared poll publication follows the latest watched trip revision without losing the draft', async t => {
  const { phone, trip, post } = await fixture(t);
  const { page, tap, fill, text } = await phone('host');
  const opens = [];
  page.on('request', req => {
    if (req.method() === 'POST' && req.url().endsWith('/shared/api')) {
      const { action, input } = req.postDataJSON();
      if (action === 'poll' && input.op === 'open') opens.push(input);
    }
  });
  await tap('Group poll');
  await tap('New poll');
  await fill('Option 1', 'Bay');
  await fill('Option 2', 'Garden');
  const { scope } = await (await post('partner', { action: 'load' })).json();
  const edit = { key: 'watch', base: baseOf(trip), operation: { type: 'add', dayId: trip.days[0].dayId, visit: { name: 'Museum' } } };
  assert.equal((await post('partner', { action: 'apply', scope, input: edit })).status, 200);
  await text('Revision ' + (trip.revision + 1));
  await page.getByRole('checkbox', { name: /choices are safe/ }).check();
  await tap('Open poll');
  const panel = page.locator('#group-poll');
  await panel.locator('[role=alert]:visible, input[type=radio]').first().waitFor();
  assert.deepEqual(opens.map(input => input.expectedRevision), [trip.revision + 1]);
  await panel.getByRole('radio', { name: 'Garden' }).waitFor();
});

test('a shared owner can open another poll after applying before the trip watch catches up', async t => {
  const { trip, phone, post } = await fixture(t);
  const { scope } = await (await post('host', { action: 'load' })).json();
  const act = async input => {
    const result = await post('host', { action: 'poll', scope, input });
    assert.equal(result.status, 200);
    return (await result.json()).poll;
  };
  const { id } = await act({ op: 'open', kind: 'activity', previous: null, key: 'first', expectedRevision: trip.revision,
    labels: ['Café', 'Pool'], confirmed: true });
  await act({ op: 'vote', id, choice: 0, version: 0 });
  await act({ op: 'close', id });
  const { page, tap, fill, text } = await phone('host');
  const resume = Promise.withResolvers();
  t.after(() => resume.resolve());
  const sent = [];
  await page.route('**/shared/api', async route => {
    const { action, input } = route.request().postDataJSON();
    if (action === 'load') await resume.promise;
    if (action === 'poll' && input.op === 'open') sent.push(input);
    return route.fallback();
  });
  await tap('Group poll');
  await tap('Review outcome');
  await tap('Apply to trip');
  await text('Applied in revision ' + (trip.revision + 1) + '.');
  await tap('New poll');
  await fill('Option 1', 'Coast');
  await fill('Option 2', 'Forest');
  await page.getByRole('checkbox', { name: /choices are safe/ }).check();
  await tap('Open poll');
  const panel = page.locator('#group-poll');
  await panel.locator('[role=alert]:visible, input[type=radio]').first().waitFor();
  resume.resolve();
  assert.deepEqual(sent.map(input => input.expectedRevision), [trip.revision + 1]);
  await panel.getByRole('radio', { name: 'Forest' }).waitFor();
  await text('Revision ' + (trip.revision + 1));
});

async function pollSession(post, user) {
  const { scope } = await (await post(user, { action: 'load' })).json();
  return async input => {
    const result = await post(user, { action: 'poll', scope, input });
    assert.equal(result.status, 200);
    return (await result.json()).poll;
  };
}

const openActivity = (trip, previous = null) => ({
  op: 'open', previous, key: crypto.randomUUID(), expectedRevision: trip.revision, kind: 'activity',
  labels: ['Bay', 'Garden'], confirmed: true,
});

for (const replaced of [false, true]) test('shared poll retries an unknown opening after a watched edit · replaced ' + replaced, async t => {
  const { trip, phone, post } = await fixture(t);
  const owner = await pollSession(post, 'host'), voter = await pollSession(post, 'partner');
  const { page, tap, text, fill } = await phone('host');
  const opens = [];
  await page.route('**/shared/api', async route => {
    const body = route.request().postDataJSON();
    if (body.action !== 'poll' || body.input.op !== 'open') return route.fallback();
    opens.push(body.input);
    if (opens.length > 1) return route.fallback();
    const result = await post('host', body);
    assert.equal(result.status, 200);
    return route.abort();
  });
  await tap('Group poll');
  await tap('New poll');
  await fill('Option 1', 'Dunes');
  await fill('Option 2', 'Lake');
  await page.getByRole('checkbox', { name: /choices are safe/ }).check();
  await tap('Open poll');
  const panel = page.locator('#group-poll');
  await panel.getByText(/No confirmation/).waitFor();
  const { id } = await owner({ op: 'load' });
  await voter({ op: 'vote', id, choice: 1, version: 0 });
  if (replaced) {
    await owner({ op: 'close', id });
    await owner(openActivity(trip, id));
  }
  await plans.apply('partner', trip.tripId, { key: 'revision', base: baseOf(trip),
    operation: { type: 'add', dayId: trip.days[0].dayId, visit: { name: 'Square' } } });
  await text('Revision ' + (trip.revision + 1));
  await tap('Open poll');
  await panel.locator('[role=alert]:visible, input[type=radio]').first().waitFor();
  assert.deepEqual(opens, [opens[0], opens[0]]);
  const current = await owner({ op: 'load' });
  if (replaced) {
    await tap('Open poll');
    await panel.getByText(/Another poll has replaced/).waitFor();
    assert.notEqual(current.id, id);
    assert.deepEqual(current.labels, ['Bay', 'Garden']);
    assert.equal(await panel.getByLabel('Option 2').inputValue(), 'Lake');
    assert.equal(opens.length, 2);
  } else {
    assert.equal(current.id, id);
    assert.deepEqual(current.counts, [0, 1]);
    await panel.getByText('Leading · Lake').waitFor();
    assert.equal(await panel.getByRole('alert').count(), 0);
  }
});

for (const pause of ['hidden', 'offline']) test('shared poll keeps a draft behind the access check after ' + pause, async t => {
  const { phone } = await fixture(t);
  const { page, context, tap, fill } = await phone('host');
  await tap('Group poll');
  await tap('New poll');
  const panel = page.locator('#group-poll');
  await panel.getByRole('combobox', { name: 'Poll topic' }).selectOption('activity');
  await fill('Option 1', 'Falls');
  await fill('Option 2', 'Beach');
  await panel.getByRole('checkbox').check();
  const field = await panel.getByLabel('Option 2').elementHandle();
  await field.focus();
  if (pause === 'hidden') await visibility(page, true);
  else await context.setOffline(true);
  await panel.waitFor({ state: 'hidden' });
  assert.doesNotMatch(await page.locator('body').innerText(), /Poll topic|Open poll/);
  assert.doesNotMatch(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage])), /Falls|Beach/);
  const release = Promise.withResolvers();
  t.after(() => release.resolve());
  await page.route('**/shared/api', async route => {
    if (sharedAction(route.request()) === 'load') await release.promise;
    return route.fallback();
  });
  const checking = page.waitForRequest(request => sharedAction(request) === 'load');
  if (pause === 'hidden') await visibility(page, false);
  else await context.setOffline(false);
  await checking;
  assert.equal(await panel.isVisible(), false);
  release.resolve();
  await page.getByRole('button', { name: 'Group poll', exact: true }).waitFor();
  assert.ok(await panel.isVisible());
  assert.equal(await panel.getByRole('combobox', { name: 'Poll topic' }).inputValue(), 'activity');
  assert.equal(await panel.getByLabel('Option 1').inputValue(), 'Falls');
  assert.equal(await panel.getByLabel('Option 2').inputValue(), 'Beach');
  assert.ok(await panel.getByRole('checkbox').isChecked());
  assert.ok(await field.evaluate(node => document.activeElement === node));
  await tap('Open poll');
  await panel.getByText('Poll opened.').waitFor();
});

test('shared poll keeps the reviewed revision across a tab switch and refuses stale application', async t => {
  const { trip, phone, post } = await fixture(t);
  const owner = await pollSession(post, 'host');
  const { id } = await owner(openActivity(trip));
  await owner({ op: 'vote', id, choice: 1, version: 0 });
  await owner({ op: 'close', id });
  const { page, tap, text } = await phone('host');
  await tap('Group poll');
  await tap('Review outcome');
  const apply = page.getByRole('button', { name: 'Apply to trip' });
  await apply.waitFor();
  await visibility(page, true);
  assert.equal(await apply.isVisible(), false);
  await plans.apply('partner', trip.tripId, { key: 'revision', base: baseOf(trip),
    operation: { type: 'add', dayId: trip.days[0].dayId, visit: { name: 'Park' } } });
  await visibility(page, false);
  await text('Revision ' + (trip.revision + 1));
  assert.ok(await apply.isVisible());
  await apply.press('Enter');
  await page.locator('#group-poll [role=alert]').waitFor();
  assert.equal((await owner({ op: 'load' })).status, 'closed');
  const latest = (await plans.load('host', trip.tripId)).trip;
  assert.equal(latest.revision, trip.revision + 1);
  assert.ok(!latest.days[0].visits.some(visit => visit.name === 'Garden'));
});

test('shared poll restores one in-flight vote after a hidden interval and destroys the panel on revocation', async t => {
  const { trip, phone, post } = await fixture(t);
  const owner = await pollSession(post, 'host');
  await owner(openActivity(trip));
  const { page, tap, text } = await phone('reader');
  const committed = Promise.withResolvers(), release = Promise.withResolvers();
  t.after(() => release.resolve());
  let votes = 0;
  await page.route('**/shared/api', async route => {
    const body = route.request().postDataJSON();
    if (body.action !== 'poll' || body.input.op !== 'vote') return route.fallback();
    votes++;
    const response = await post('reader', body);
    assert.equal(response.status, 200);
    committed.resolve();
    await release.promise;
    return route.fulfill({ json: await response.json() });
  });
  await tap('Group poll');
  const panel = page.locator('#group-poll');
  await panel.getByRole('radio', { name: 'Garden' }).check();
  await tap('Save vote');
  await committed.promise;
  await visibility(page, true);
  const result = page.waitForResponse(r => sharedAction(r.request()) === 'poll');
  release.resolve();
  await (await result).finished();
  assert.equal(await panel.isVisible(), false);
  await visibility(page, false);
  await text('Confirmed');
  assert.ok(await panel.isVisible());
  await panel.getByText('Vote saved.').waitFor();
  await panel.getByText('Your vote · Garden').waitFor();
  assert.equal(votes, 1);
  assert.deepEqual((await owner({ op: 'load' })).counts, [0, 1]);
  await visibility(page, true);
  await access.revoke('host', trip.tripId, 'reader');
  await visibility(page, false);
  await text('Access ended');
  assert.equal(await panel.count(), 0);
  assert.doesNotMatch(await page.locator('body').innerText(), /Garden|Vote saved/);
});
