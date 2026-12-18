import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { readFileSync, rmdirSync, unlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { chromium } from 'playwright-core';
import { createEmulatorAccess } from '../access.mjs';
import { createPrivateHost } from '../private-host.mjs';
import { fromBackup } from '../../src/domain/trips.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));

function generate(t) {
  const output = execFileSync(process.execPath, ['scripts/shared-pilot.mjs'], { cwd: root, encoding: 'utf8' });
  const paths = output.trim().split(/\r?\n/).map(file => resolve(root, file));
  assert.equal(paths.length, 2);
  const [backup, move] = paths;
  const folder = dirname(backup);
  assert.equal(dirname(folder), join(root, '.private'));
  assert.deepEqual(paths, ['shared-trip.json', 'move-lookout.json'].map(name => join(folder, name)));
  t.after(() => {
    for (const file of paths) unlinkSync(file);
    rmdirSync(folder);
  });
  const read = file => JSON.parse(readFileSync(file, 'utf8'));
  return { trip: fromBackup(read(backup)), proposal: read(move), move };
}

test('the generator pairs a fresh two-day backup with exactly one move from that same trip', t => {
  const first = generate(t), second = generate(t);
  assert.notEqual(first.trip.tripId, second.trip.tripId);
  assert.notEqual(first.move, second.move);
  for (const { trip, proposal } of [first, second]) {
    assert.equal(trip.days.length, 2);
    assert.equal(trip.currency, 'EUR');
    assert.equal(trip.participants.length, 2);
    assert.deepEqual(trip.expenses, []);
    const [source, target] = trip.days;
    assert.deepEqual(source.visits.map(v => v.name), ['Lookout', 'Gallery']);
    assert.deepEqual(target.visits.map(v => v.name), ['Pier']);
    assert.equal(Date.parse(target.date) - Date.parse(source.date), 86400000);
    assert.equal(proposal.tripId, trip.tripId);
    assert.equal(proposal.parentVersionId, trip.currentVersionId);
    assert.deepEqual(proposal.operations, [{
      type: 'moveVisit', visitId: source.visits[0].visitId, dayId: target.dayId,
    }]);
  }
});

test('J and K use the generated files to review a conflict, undo a move and reconnect two shared sessions', async t => {
  const projectId = process.env.GCLOUD_PROJECT;
  assert.equal(projectId, 'demo-planner-test');
  assert.match(process.env.FIRESTORE_EMULATOR_HOST, /^127\.0\.0\.1:\d+$/);
  const { trip, proposal, move } = generate(t);
  const { tripId, days: [first, second] } = trip;
  const app = initializeApp({ projectId }, 'paired-pilot');
  const server = createServer();
  let browser;
  t.after(async () => {
    await browser?.close();
    server.closeAllConnections();
    server.close();
    await deleteApp(app);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const access = createEmulatorAccess({ app, verifyIdToken: async uid =>
    ({ uid, email_verified: true, firebase: { sign_in_provider: 'password' } }) });
  const sessions = new Map(['owner', 'editor'].map(token => ['demo=' + token, { token, tripId }]));
  const host = createPrivateHost({
    enabled: true, origin, access, session: req => sessions.get(req.headers.cookie),
    signOut: req => sessions.delete(req.headers.cookie),
  });
  server.on('request', host.handler);
  const { trip: saved } = await host.plans.migrate('owner', trip);
  const grant = await access.issueInvitation('owner', tripId, { recipientUid: 'editor', role: 'editor',
    permissions: { spending: true, reservations: false, spendingVersion: 2 } });
  await access.redeemInvitation('editor', tripId, grant.code);
  const review = await host.plans.preview('editor', tripId, proposal);
  assert.deepEqual(review.blockers, []);
  assert.deepEqual(review.warnings, []);
  assert.equal(review.forecast.deltaMinor, 0);
  assert.deepEqual(review.days.map(day => day.after.order),
    [[first.visits[1].visitId], [second.visits[0].visitId, first.visits[0].visitId]]);
  assert.deepEqual((await host.plans.load('owner', tripId)).trip, saved);

  browser = await chromium.launch();
  const errors = [];
  async function phone(uid) {
    const context = await browser.newContext({ viewport: { width: 360, height: 800 }, hasTouch: true });
    await context.addCookies([{ name: 'demo', value: uid, httpOnly: true, sameSite: 'Strict', url: origin }]);
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.name));
    page.on('request', req => { if (new URL(req.url()).origin !== origin) errors.push('Unexpected request'); });
    page.setDefaultTimeout(8000);
    await page.goto(origin + '/shared/', { waitUntil: 'domcontentloaded' });
    const text = name => page.getByText(name, { exact: true }).waitFor();
    const tap = name => page.getByRole('button', { name, exact: true }).tap();
    await text('Revision 1');
    await text('Scenario coast · pilot-1');
    return { context, page, text, tap };
  }
  const a = await phone('owner'), b = await phone('editor');

  // J. The second session changes the stop after the owner opens the file.
  await a.page.getByLabel('Review proposal file').setInputFiles(move);
  const approve = a.page.getByRole('button', { name: 'Approve move' });
  await approve.waitFor();
  await b.tap('Rename Lookout');
  await b.page.getByLabel('Activity name').fill('West lookout');
  await b.tap('Save activity');
  await a.text('Revision 2');
  assert.ok(await approve.isDisabled());
  await a.tap('Recompute proposal');
  await a.page.getByRole('button', { name: 'Approve move', disabled: false }).waitFor();
  assert.match(await a.page.locator('#draft').innerText(), /West lookout/);
  assert.equal(await a.page.locator('#draft small').count(), 0);
  await a.tap('Approve move');
  for (const device of [a, b]) {
    await device.text('Revision 3');
    const day = device.page.locator('#plan section').nth(1);
    assert.deepEqual(await day.locator('article strong').allTextContents(), ['Pier', 'West lookout']);
  }
  await b.tap('Complete Gallery');
  await b.tap('Confirm visit');
  await a.text('Revision 4');
  await a.tap('Undo approved change');
  await a.tap('Confirm undo');
  for (const device of [a, b]) {
    await device.text('Revision 5');
    await device.text('Gallery · visited ' + first.date);
    await device.page.locator('#plan section').first().getByText('West lookout', { exact: true }).waitFor();
  }

  // K. Keep the shared page open until the offline expense is acknowledged.
  await b.context.setOffline(true);
  await b.text('Offline · last confirmed plan');
  await b.tap('Add expense for day 1');
  await b.page.getByLabel('Description').fill('Lunch');
  await b.page.getByLabel('Amount', { exact: true }).fill('12');
  const payer = b.page.getByRole('combobox', { name: 'Paid by' });
  assert.equal(await payer.inputValue(), '');
  await payer.selectOption({ index: 1 });
  await b.tap('Review expense');
  await b.page.getByText(/Paid by · Traveler 1/).waitFor();
  await b.tap('Save expense');
  await b.text('Pending · waiting for confirmation');
  assert.equal((await host.plans.load('owner', tripId)).trip.expenses.length, 0);
  await b.context.setOffline(false);
  for (const device of [a, b]) {
    await device.text('Revision 6');
    await device.text('Confirmed');
    await device.text('Lunch');
    await device.page.reload({ waitUntil: 'domcontentloaded' });
    await device.text('Revision 6');
    await device.text('Confirmed');
    await device.text('Gallery · visited ' + first.date);
    const day = device.page.locator('#plan section').first();
    assert.equal(await day.getByText('Lunch', { exact: true }).count(), 1);
    assert.equal(await day.getByText('EUR 12.00', { exact: true }).count(), 1);
  }
  const { trip: latest } = await host.plans.load('owner', tripId);
  assert.deepEqual(latest.expenses.map(e => [e.dayId, e.amountMinor]), [[first.dayId, 1200]]);
  assert.deepEqual(latest.visitFacts.map(f => f.visitId), [first.visits[1].visitId]);
  assert.deepEqual(errors, []);
});
