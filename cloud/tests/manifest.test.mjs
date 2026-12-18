import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { digest } from '../records.mjs';
import { createEmulatorAccess } from '../access.mjs';
import { createCloudTrips, baseOf } from '../plans.mjs';
import { saveReservation } from '../../src/domain/reservations.mjs';
import { addVisit, createTrip, updateTrip } from '../../src/domain/trips.mjs';
import { createWorkspace } from '../workspace.mjs';
import { collectionCache } from '../../src/storage/cloud-cache.mjs';
import { buildClient } from '../../scripts/build.mjs';

const projectId = process.env.GCLOUD_PROJECT;
assert.equal(projectId, 'demo-planner-test');
assert.match(process.env.FIRESTORE_EMULATOR_HOST, /^127\.0\.0\.1:\d+$/);
const app = initializeApp({ projectId }, 'manifest');
const db = getFirestore(app);
after(() => deleteApp(app));
const access = createEmulatorAccess({ app, verifyIdToken: async uid =>
  ({ uid, email_verified: true, firebase: { sign_in_provider: 'google.com' } }) });
const plans = createCloudTrips(access);

async function setup() {
  const uid = crypto.randomUUID();
  const { trip: pilot } = await plans.migrate(uid, createTrip({ title: 'Old plan' }));
  // Count actual documents returned by the emulator for the business reads
  // after authorization. Login, membership and session reads are separate.
  let reads = 0;
  const counted = { withTrip: (token, id, permission, work) =>
    access.withTrip(token, id, permission, scope => work({ ...scope,
      tx: new Proxy(scope.tx, { get(target, key) {
        if (key === 'get' || key === 'getAll') return async (...args) => {
          const result = await target[key](...args);
          reads += Array.isArray(result) ? result.length : result.size ?? 1;
          return result;
        };
        const value = target[key];
        return typeof value === 'function' ? value.bind(target) : value;
      } }),
    })) };
  const workspace = createWorkspace({ db, access: counted, ownerUid: uid, tripId: pilot.tripId });
  const send = (input, token = uid) => workspace.dispatch({ uid, token }, input);
  const save = async trip => (await send({ action: 'save', trip, expectedRevision: trip.revision || null })).trip;
  return { send, save, uid, pilot, count: () => reads };
}

function known({ stamp, trips, entries }) {
  return { stamp, revisions: (trips ?? entries).map(row => [row.tripId ?? row.key, row.revision]) };
}

test('an old manifest cannot hide legacy destinations and the owner repairs summaries only once', async () => {
  const { uid, send, save, pilot, count } = await setup();
  const a = await save(createTrip({ title: 'First', destinations: ['Lisbon', 'Porto'],
    planning: { stage: 'Planning', notes: 'Private draft', archived: false, timeWindow: '' } }));
  const b = await save(createTrip({ title: 'Second' }));
  const refs = [a, b].map(trip => db.doc('tripAccess/' + trip.tripId));
  for (const ref of refs) await ref.update({ 'summary.destinations': FieldValue.delete() });
  const generation = (await db.doc('plannerManifests/' + uid).get()).get('trips');
  const revisions = [pilot, a, b].map(trip => [trip.tripId, trip.revision]).sort();
  const stamp = generation + '.' + digest([1, uid, 'trips', generation, revisions]);
  const request = { action: 'list', manifest: { stamp, revisions } };
  await assert.rejects(send(request, 'other'), /denied/);
  assert.equal((await refs[0].get()).get('summary.destinations'), undefined);
  const start = count();
  const refreshed = await send(request);
  const upgradeReads = count() - start;
  assert.equal(refreshed.replace, true);
  assert.deepEqual(refreshed.trips.find(row => row.tripId === a.tripId).destinations, ['Lisbon', 'Porto']);
  assert.deepEqual(refreshed.trips.find(row => row.tripId === b.tripId).destinations, []);
  assert.doesNotMatch(JSON.stringify(refreshed), /Private draft/);
  const initial = await refs[0].get();
  assert.deepEqual(initial.get('summary.destinations'), a.destinations);
  assert.deepEqual((await refs[1].get()).get('summary.destinations'), []);
  assert.equal(initial.get('summary.revision'), a.revision);
  assert.equal(initial.get('ownerUid'), uid);
  const before = count();
  assert.deepEqual((await send({ action: 'list', manifest: known(refreshed) })).trips, []);
  assert.equal(count() - before, 1);
  const cold = count();
  await send({ action: 'list' });
  assert.equal(upgradeReads - (count() - cold), 2);
  assert.ok(initial.updateTime.isEqual((await refs[0].get()).updateTime));
});

test('an inconsistent count leaves tasks unknown, preserves destinations and keeps the warm path until the next edit', async () => {
  const { send, save, uid, count } = await setup();
  const start = createTrip({ title: 'Weekend', destinations: ['Harbor'],
    startDate: '2032-02-29', endDate: '2032-03-01', currency: 'EUR' });
  const { dayId, date } = start.days[0];
  const trip = addVisit(start, dayId, { name: 'Boat', time: '11:00', timeZone: 'UTC' });
  const saved = await save(saveReservation(trip, {
    dayId, date, visitId: trip.days[0].visits[0].visitId, time: '11:00', timeZone: 'UTC',
    attendeeIds: [trip.participants[0].id], status: 'confirmed', deadline: date + 'T09:00',
    amountMinor: 1000, depositMinor: 0, penaltyMinor: 0, feeMinor: 0,
    providerReference: 'Private identifier', paymentIds: [],
  }));
  const registry = db.doc('tripAccess/' + saved.tripId);
  const core = db.doc('trips/' + saved.tripId + '/parts/core');
  const generation = async () => (await db.doc('plannerManifests/' + uid).get()).get('trips');
  const before = await generation();
  await registry.update({ 'summary.destinations': FieldValue.delete(), 'summary.openTasks': FieldValue.delete() });
  await core.update({ 'counts.reserved': 2 });
  const get = list => list.trips.find(row => row.tripId === saved.tripId);
  const cache = collectionCache('list', 'trips');
  const first = await cache.read(send);
  assert.deepEqual(get(first).destinations, ['Harbor']);
  assert.equal(get(first).openTasks, undefined);
  const partial = await registry.get();
  assert.deepEqual(partial.get('summary.destinations'), ['Harbor']);
  assert.equal(partial.get('summary.openTasks'), undefined);
  assert.equal(typeof first.stamp, 'string');
  assert.equal(partial.get('summaryRepairRevision'), saved.revision);
  const prior = count();
  const retry = await cache.read(send);
  assert.equal(get(retry).openTasks, undefined);
  assert.equal(retry.stamp, first.stamp);
  assert.equal(count() - prior, 1);
  assert.ok(partial.updateTime.isEqual((await registry.get()).updateTime));
  assert.equal(await generation(), before);

  // An explicit zero with an existing reservation is also inconsistent.
  await core.update({ 'counts.reserved': 0 });
  await registry.update({ summaryRepairRevision: FieldValue.delete() });
  const zero = await send({ action: 'list' });
  assert.equal(get(zero).openTasks, undefined);
  assert.equal(typeof zero.stamp, 'string');
  assert.equal((await registry.get()).get('summaryRepairRevision'), saved.revision);

  // Restore the fixture to a readable snapshot. The next normal edit
  // advances the summary revision. Exercise a legacy writer at that revision.
  await core.update({ 'counts.reserved': 1 });
  const next = await save(updateTrip(saved, { title: 'Updated weekend' }));
  await registry.update({ 'summary.openTasks': FieldValue.delete() });
  const complete = await cache.read(send);
  assert.equal(get(complete).revision, next.revision);
  assert.equal(get(complete).openTasks, 1);
  assert.equal((await registry.get()).get('summary.openTasks'), 1);
  assert.equal(typeof complete.stamp, 'string');
  assert.notEqual(await generation(), before);
  assert.doesNotMatch(JSON.stringify([first, retry, zero, complete]), /Private identifier|Boat|deadline|summaryRepairRevision/);
  const reads = count();
  assert.deepEqual((await send({ action: 'list', manifest: known(complete) })).trips, []);
  assert.equal(count() - reads, 1);
});

test('a cached v3 summary with missing task counts is refreshed even at the same revision', async () => {
  const { send, save, uid, pilot } = await setup();
  const trip = await save(createTrip({ title: 'Old trip' }));
  await db.doc('tripAccess/' + trip.tripId).update({ 'summary.openTasks': FieldValue.delete() });
  const generation = (await db.doc('plannerManifests/' + uid).get()).get('trips');
  const revisions = [pilot, trip].map(row => [row.tripId, row.revision]).sort();
  const stamp = generation + '.' + digest([3, uid, 'trips', generation, revisions]);
  const result = await send({ action: 'list', manifest: { stamp, revisions } });
  assert.equal(result.replace, true);
  assert.equal(result.trips.find(row => row.tripId === trip.tripId).openTasks, 0);
});

test('a legacy summary never acquires destinations from an inconsistent core', async () => {
  const { send, save, count } = await setup();
  const a = await save(createTrip({ title: 'Legacy', destinations: ['Private place'] }));
  const registry = db.doc('tripAccess/' + a.tripId);
  await registry.update({ 'summary.destinations': FieldValue.delete() });
  const core = db.doc('trips/' + a.tripId + '/parts/core');
  for (const change of [{ 'trip.revision': 5 }, { 'trip.revision': a.revision, 'trip.tripId': 'another' }]) {
    // Exercise each independent mismatch, including a first read with
    // no previous decision for this summary revision.
    await registry.update({ summaryRepairRevision: FieldValue.delete() });
    await core.update(change);
    const list = await send({ action: 'list' });
    assert.equal(list.trips.find(row => row.tripId === a.tripId).destinations, undefined);
    assert.equal(typeof list.stamp, 'string');
    assert.equal((await registry.get()).get('summary.destinations'), undefined);
    assert.equal((await registry.get()).get('summaryRepairRevision'), a.revision);
    const before = count();
    assert.deepEqual((await send({ action: 'list', manifest: known(list) })).trips, []);
    assert.equal(count() - before, 1);
  }
  await core.update({ 'trip.tripId': a.tripId, 'trip.revision': a.revision + 1 });
  await registry.update({ 'summary.revision': a.revision + 1 });
  const latest = await send({ action: 'list' });
  assert.deepEqual(latest.trips.find(row => row.tripId === a.tripId).destinations, a.destinations);
});

test('unchanged manifests avoid loading the library and never bypass real authorization', async () => {
  const { send, save, count } = await setup();
  const a = await save(createTrip({ title: 'One' }));
  const b = await save(createTrip({ title: 'Two' }));
  const before = count();
  const first = await send({ action: 'list' });
  const firstReads = count() - before;
  assert.equal(typeof first.stamp, 'string');
  const input = { action: 'list', manifest: known(first) };
  await assert.rejects(send(input, 'outsider'), /denied/);
  const start = count();
  const same = await send(input);
  assert.equal(count() - start, 1);
  assert.ok(firstReads >= 4);
  console.log('Library documents returned on cold and warm visit', firstReads, count() - start);
  console.log('Library JSON response bytes', Buffer.byteLength(JSON.stringify(first)), Buffer.byteLength(JSON.stringify(same)));
  assert.deepEqual(same.trips, []);
  assert.equal(same.stamp, first.stamp);
  assert.ok(JSON.stringify(same).length < JSON.stringify(first).length / 2);
  await save(updateTrip(a, { title: 'Updated' }));
  await send({ action: 'delete', tripId: b.tripId, expectedRevision: b.revision });
  const changed = await send(input);
  assert.deepEqual(changed.trips.map(x => x.title), ['Updated']);
  assert.deepEqual(changed.removed, [b.tripId]);
  const invalid = await send({ action: 'list', manifest: { stamp: first.stamp, revisions: [['bad']] } });
  assert.equal(invalid.trips.length, 2);
  assert.equal(invalid.replace, true);
});

test('an edit by another traveler invalidates the owner marker in the same transaction', async () => {
  const { uid, send, save } = await setup();
  const trip = await save(createTrip({ title: 'Beach', relativeDays: 1 }));
  const { tripId } = trip;
  const { code } = await access.issueInvitation(uid, tripId, { recipientUid: 'guest', role: 'editor' });
  await access.redeemInvitation('guest', tripId, code);
  const manifest = known(await send({ action: 'list' }));
  await plans.apply('guest', tripId, { key: crypto.randomUUID(), base: baseOf(trip),
    operation: { type: 'add', dayId: trip.days[0].dayId, visit: { name: 'Pier' } } });
  const { trips } = await send({ action: 'list', manifest });
  assert.deepEqual(trips.map(item => item.revision), [2]);
});

test('private entry sync isolates changes and removes deleted trip settings', async () => {
  const { send, save } = await setup();
  const trip = await save(createTrip({ title: 'Private' }));
  const put = (key, language, revision = null) => send({ action: 'putPrivate', key, value: { language }, revision });
  const profile = await put('profile', 'English');
  const key = 'trip-' + trip.tripId;
  await put(key, 'English');
  const manifest = known(await send({ action: 'private' }));
  const query = { action: 'private', manifest };
  assert.deepEqual((await send(query)).entries, []);
  await put('profile', 'Spanish', profile.revision);
  await send({ action: 'delete', tripId: trip.tripId, expectedRevision: 1 });
  const delta = await send(query);
  assert.deepEqual(delta.entries.map(entry => entry.value.language), ['Spanish']);
  assert.deepEqual(delta.removed, [key]);
});

test('the web library reuses unchanged rows and merges a second browser update', async t => {
  const { send, save } = await setup();
  const a = await save(createTrip({ title: 'One', destinations: ['Lisbon'] }));
  const b = await save(createTrip({ title: 'Two' }));
  await db.doc('tripAccess/' + a.tripId).update({ 'summary.destinations': FieldValue.delete() });
  const assets = await buildClient(fileURLToPath(new URL('../../', import.meta.url)), { hosted: true });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(7000);
  const replies = [];
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    assert.equal(url.origin, 'https://planner.invalid');
    if (req.method() === 'POST') {
      const input = req.postDataJSON();
      const response = await send(input);
      if (input.action === 'list') replies.push(response.trips.length);
      return route.fulfill({ json: response });
    }
    const file = url.pathname.slice('/planner/'.length) || 'index.html';
    const types = { js: 'text/javascript', css: 'text/css', html: 'text/html', svg: 'image/svg+xml' };
    return route.fulfill({ contentType: types[file.split('.').pop()], body: assets.get(file) });
  });
  const button = name => page.getByRole('button', { name, exact: true });
  await page.goto('https://planner.invalid/planner/');
  await button(a.title).waitFor();
  assert.match(await page.locator('#trips').innerText(), /Lisbon/);
  const search = page.getByRole('searchbox');
  await search.fill('lisbon');
  assert.equal(await button(b.title).count(), 0);
  assert.equal(await button(a.title).count(), 1);
  assert.equal(await page.getByText(/Some destinations are unavailable/).isVisible(), false);
  await search.clear();
  await button(a.title).click();
  await button('My trips').click();
  await button(b.title).click();
  await save(updateTrip(a, { title: 'Renamed elsewhere' }));
  await button('My trips').click();
  await button('Renamed elsewhere').waitFor();
  assert.deepEqual(replies, [3, 0, 1]);
  assert.equal(await button(b.title).count(), 1);
  await page.reload();
  await button('Renamed elsewhere').waitFor();
  assert.equal(replies.at(-1), 3);
});

test('large legacy libraries repair a bounded share per visit and then become cacheable', async () => {
  const { uid, send, count } = await setup();
  const writes = db.batch();
  for (let i = 0; i < 105; i++) {
    const tripId = 'legacy-' + crypto.randomUUID();
    const summary = { tripId, revision: 1, title: 'Legacy ' + i, destinations: ['Coast'] };
    writes.set(db.doc('tripAccess/' + tripId), { ownerUid: uid, summary });
    const parts = db.collection('trips/' + tripId + '/parts');
    writes.set(parts.doc('core'), { trip: summary, counts: { reserved: 1 } });
    const id = crypto.randomUUID();
    writes.set(parts.doc('reserved-' + id), { kind: 'reserved', value: {
      reservationId: id, status: 'confirmed', deadline: '2031-08-03T09:00',
    } });
  }
  await writes.commit();
  let previous = 0, manifest;
  for (let pass = 0; pass < 7; pass++) {
    const before = count();
    const page = await send({ action: 'list', ...(manifest && { manifest }) });
    const repaired = page.trips.filter(t => t.openTasks === 1).length;
    assert.ok(repaired > previous && repaired <= previous + 20, 'Bound each repair attempt');
    assert.ok(count() - before <= 155, 'Avoid fetching every reservations collection');
    previous = repaired;
    manifest = known(page);
    if (page.stamp) break;
  }
  assert.equal(previous, 105);
  assert.ok(manifest.stamp);
  const before = count();
  assert.deepEqual((await send({ action: 'list', manifest })).trips, []);
  assert.equal(count() - before, 1);
});

test('bad destination metadata cannot block independently verified tasks or disable the warm path', async () => {
  const { uid, send, count } = await setup();
  const writes = db.batch();
  for (let i = 0; i < 26; i++) {
    const tripId = 'legacy-' + i;
    const summary = { tripId, revision: 1, title: 'Legacy ' + i };
    if (i === 25) summary.destinations = ['Verified'];
    writes.set(db.doc('tripAccess/' + tripId), { ownerUid: uid, summary });
    writes.set(db.doc('trips/' + tripId + '/parts/core'), {
      trip: { ...summary, destinations: ['x'.repeat(151)], checklist: [{ status: 'open' }] },
    });
  }
  await writes.commit();
  const first = await send({ action: 'list' });
  assert.equal(first.stamp, null);
  const final = await send({ action: 'list', manifest: known(first) });
  assert.equal(typeof final.stamp, 'string');
  const rows = final.trips.filter(row => row.tripId.startsWith('legacy-'));
  assert.equal(rows.length, 26);
  assert.ok(rows.every(row => row.openTasks === 1));
  for (const row of rows) {
    assert.deepEqual(row.destinations, row.tripId === 'legacy-25' ? ['Verified'] : undefined);
    assert.equal(Object.hasOwn(row, 'summaryRepairRevision'), false);
  }
  const before = count();
  assert.deepEqual((await send({ action: 'list', manifest: known(final) })).trips, []);
  assert.equal(count() - before, 1);
});
