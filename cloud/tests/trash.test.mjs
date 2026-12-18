import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test, { after } from 'node:test';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { FieldValue, getFirestore, Transaction } from 'firebase-admin/firestore';
import { createTrip, createVisit, fromBackup, toBackup, updateTrip } from '../../src/domain/trips.mjs';
import { emptyShortlist, upsertCandidate } from '../../src/domain/shortlist.mjs';
import { emptyScenarios, upsertScenario } from '../../src/domain/scenarios.mjs';
import { createEmulatorAccess } from '../access.mjs';
import { createCloudTrips } from '../plans.mjs';
import { travelerActions, delegatedCall } from '../remote-grants.mjs';
import { digest } from '../records.mjs';
import { createWorkspace } from '../workspace.mjs';

const projectId = process.env.GCLOUD_PROJECT;
assert.equal(projectId, 'demo-planner-test');
assert.match(process.env.FIRESTORE_EMULATOR_HOST, /^127\.0\.0\.1:\d+$/);
const app = initializeApp({ projectId }, 'trash');
const db = getFirestore(app);
after(() => deleteApp(app));
const day = 86400000;
const trash = { action: 'trash' };
const remove = trip => ({ action: 'delete', tripId: trip.tripId, expectedRevision: trip.revision });
const permanent = trip => ({ ...remove(trip), confirmedPermanent: true });
const restore = trashId => ({ action: 'restoreTrash', trashId });
const purge = trashId => ({ action: 'purgeTrash', trashId, confirmed: true });

async function fixture() {
  const uid = crypto.randomUUID();
  let clock = Date.now();
  const now = () => clock;
  const auth = { verifyIdToken: async uid => ({ uid, email_verified: true, firebase: { sign_in_provider: 'google.com' } }) };
  const access = createEmulatorAccess({ app, ...auth, now });
  const plans = createCloudTrips(access);
  const { trip: pilot } = await plans.migrate(uid, createTrip({ title: 'Example' }));
  const workspace = provider => createWorkspace({ db, access: provider, ownerUid: uid, tripId: pilot.tripId, auth, now });
  const owner = { uid, token: uid };
  const send = (input, identity = owner) => workspace(access).dispatch(identity, input);
  // Let both real transactions finish their reads before either commits.
  // A commit racing a still-open Trash query can leave the emulator retrying
  // that query on a closed transaction. Keep the write race and SDK retries.
  const race = (...inputs) => {
    const ready = Promise.withResolvers();
    let prepared = 0;
    const competing = workspace({
      withTrip: (token, id, role, work) => access.withTrip(token, id, role, async scope => {
        const result = await work(scope);
        if (++prepared === inputs.length) ready.resolve();
        await ready.promise;
        return result;
      }),
    });
    // A validation or access failure must also release the other request.
    return inputs.map(input => competing.dispatch(owner, input).finally(ready.resolve));
  };
  const abort = input => workspace({
    withTrip: (token, id, role, work) => access.withTrip(token, id, role, async scope => {
      await work(scope);
      throw new Error('Interrupted before commit');
    }),
  }).dispatch(owner, input);
  const save = async trip => (await send({ action: 'save', trip, expectedRevision: trip.revision || null })).trip;
  const create = title => save(createTrip({ title, relativeDays: 1 }));
  return { uid, pilot, access, plans, send, race, save, create, now, advance: ms => { clock += ms; }, abort,
    items: db.collection('plannerTrash').doc(uid).collection('items') };
}

test('restore returns the trip and its private research with fresh revisions, never a grant or invitation', async () => {
  const { uid, access, plans, send, create, now, items } = await fixture();
  const trip = await create('Private holiday');
  const { tripId } = trip;
  const settings = [];
  for (const [prefix, value] of [['trip-', { interests: 'Secret interest' }], ['weather-', []], ['operators-', []]]) {
    settings.push(await send({ action: 'putPrivate', key: prefix + tripId, value, revision: null }));
  }
  const options = async (operation, tripRevision, list) => (await send({ action: 'options', operation, tripId,
    tripRevision, ...(list && { list }) })).value;
  const shortlist = await options('saveShortlist', 1, upsertCandidate(emptyShortlist(tripId), { destination: 'Quiet pier' }));
  const scenarios = await options('saveScenarios', 1, upsertScenario(emptyScenarios(tripId), {
    name: 'Two days', destination: 'Harbor', window: '', startDate: '', days: 2, people: 1, pace: '',
    travelMinutes: null, currency: 'USD', budgetMinor: 50000, stops: [], packageMinor: null, bufferMinor: 0,
    conversion: null, costs: { flights: 35000, accommodation: 5000, localTransport: 0, meals: 0, activities: 0 },
  }));
  const { code } = await access.issueInvitation(uid, tripId, { recipientUid: 'visitor', role: 'editor' });
  await access.redeemInvitation('visitor', tripId, code);
  const pending = await access.issueInvitation(uid, tripId, { recipientUid: 'pending', role: 'viewer' });
  const actor = travelerActions(access, ['client']);
  const extension = input => actor.extension({ token: uid, tripId, input: { ...input, clientId: 'client' } });
  const { consentId } = await extension({ action: 'preview', fields: { dates: false, times: false, costs: false, proposals: false } });
  await extension({ action: 'grant', consentId });
  const claims = await actor.authorization({ token: uid, tripId, clientId: 'client' });
  const delegate = () => access.delegated(async () => ({ ...claims, exp: Math.ceil(now() / 1000) + 600 }))('token', delegatedCall);
  await delegate();
  await send(remove(trip));
  await assert.rejects(plans.load('visitor', tripId), /denied/);
  await assert.rejects(delegate());
  const { entries, limit, retentionDays } = await send(trash);
  const [{ trashId }] = entries;
  assert.equal(limit, 10);
  assert.equal(retentionDays, 30);
  assert.deepEqual(entries, [{ trashId, title: trip.title, deletedAt: now(), expiresAt: now() + 30 * day }]);
  const privateRows = await send({ action: 'private' });
  assert.deepEqual(privateRows.entries, []);
  const trips = await send({ action: 'list' });
  const { tripId: restoredId } = await send(restore(trashId));
  assert.equal(restoredId, tripId);
  assert.equal((await items.get()).empty, true);
  const latest = await send({ action: 'list', manifest: { stamp: trips.stamp, revisions: trips.trips.map(row => [row.tripId, row.revision]) } });
  assert.deepEqual(latest.trips.map(row => row.tripId), [tripId]);
  const restored = (await send({ action: 'load', tripId })).trip;
  assert.deepEqual(restored, { ...trip, revision: 2 });
  const delta = await send({ action: 'private', manifest: { stamp: privateRows.stamp, revisions: [] } });
  assert.equal(delta.entries.length, settings.length);
  for (const row of settings) {
    const fresh = delta.entries.find(item => item.key === row.key);
    assert.deepEqual(fresh.value, row.value);
    assert.notEqual(fresh.revision, row.revision);
    await assert.rejects(send({ action: 'putPrivate', ...row }), /changed/);
  }
  for (const [operation, saved] of [['loadShortlist', shortlist], ['loadScenarios', scenarios]]) {
    const fresh = await options(operation, restored.revision);
    assert.ok(fresh.revision);
    assert.notEqual(fresh.revision, saved.revision);
    assert.deepEqual(fresh, { ...saved, revision: fresh.revision });
  }
  await assert.rejects(access.redeemInvitation('pending', tripId, pending.code), /denied/);
  await assert.rejects(plans.load('visitor', tripId), /denied/);
  await assert.rejects(delegate());
  assert.equal((await extension({ action: 'status' })).enabled, false);
  await assert.rejects(send(remove(trip)), /changed/);
  await assert.rejects(send(restore(trashId)), /changed/);
});

test('only the authenticated owner can see and dispose of one exact deletion', async () => {
  const { send, create, uid, pilot, items } = await fixture();
  const other = await fixture();
  const trip = await create('Mine');
  await assert.rejects(send(remove(pilot)), /denied/);
  await send(remove(trip));
  await assert.rejects(send(remove(trip)), { code: 'TRASH_GONE' });
  const { entries } = await send(trash);
  assert.equal(entries.length, 1);
  const [{ trashId }] = entries;
  assert.deepEqual((await other.send(trash)).entries, []);
  for (const input of [trash, restore(trashId), purge(trashId)]) {
    await assert.rejects(send(input, { uid, token: 'guest' }), /denied/);
    await assert.rejects(send(input, { uid: 'guest', token: 'guest' }), /denied/);
    await assert.rejects(send({ ...input, ownerUid: uid }));
    if (input !== trash) await assert.rejects(other.send(input), /changed/);
  }
  for (const input of [{ ...purge(trashId), confirmed: false }, { action: 'purgeTrash', trashId },
    restore('../another'), { ...restore(trashId), trip }, { ...trash, now: 1 }]) await assert.rejects(send(input));
  assert.deepEqual((await send(trash)).entries, entries);
  await send(purge(trashId));
  await assert.rejects(send(purge(trashId)), /changed/);
  await assert.rejects(send(restore(trashId)), /changed/);
  assert.equal((await items.get()).empty, true);
  assert.deepEqual((await send({ action: 'load', tripId: pilot.tripId })).trip, pilot);
});

test('a matching backup or orphan blocks restore, distinct deletion IDs survive reuse and never rewind revisions', async () => {
  const { send, save, create } = await fixture();
  const first = await create('First');
  const { tripId } = first;
  await send(remove(first));
  const [a] = (await send(trash)).entries;
  const backup = await save({ ...fromBackup(toBackup(first)), title: 'Reimported' });
  await assert.rejects(send(restore(a.trashId)), /already exists/);
  assert.deepEqual((await send({ action: 'load', tripId })).trip, backup);
  await send(remove(backup));
  const b = (await send(trash)).entries.find(row => row.title === 'Reimported');
  assert.notEqual(a.trashId, b.trashId);
  const orphan = db.doc('tripAccess/' + tripId + '/members/orphan');
  await orphan.set({ role: 'editor' });
  await assert.rejects(send(restore(a.trashId)), /already exists/);
  assert.equal((await send(trash)).entries.length, 2);
  await orphan.delete();
  await send(restore(a.trashId));
  await send(purge(b.trashId));
  const latest = (await send({ action: 'load', tripId })).trip;
  assert.deepEqual(latest, { ...first, revision: backup.revision + 1 });
  await assert.rejects(save(backup), /changed/);
});

test('a full bin refuses deletion, exact expiry frees space without evicting live entries', async () => {
  const { create, send, advance, items } = await fixture();
  await send(remove(await create('Earliest')));
  const [first] = (await send(trash)).entries;
  advance(day);
  for (let i = 0; i < 9; i++) await send(remove(await create('Later ' + i)));
  const last = await create('Stay active');
  advance(29 * day - 1);
  await assert.rejects(send(remove(last)), /full/);
  await assert.rejects(send(permanent(last)), /fits in Trash/);
  assert.deepEqual((await send({ action: 'load', tripId: last.tripId })).trip, last);
  assert.equal((await send(trash)).entries.length, 10);
  advance(1);
  await send(remove(last));
  const entries = (await send(trash)).entries;
  assert.equal(entries.length, 10);
  assert.ok(entries.every(row => row.trashId !== first.trashId));
  assert.equal((await items.doc(first.trashId).get()).exists, false);
  advance(day);
  await send({ action: 'list' });
  assert.equal((await items.get()).size, 1);
  assert.equal((await send(trash)).entries[0].title, last.title);
});

test('expired entries disappear even on direct restore without a previous library visit', async () => {
  const { create, send, advance, items } = await fixture();
  const trip = await create('Temporary');
  await send(remove(trip));
  const [{ trashId }] = (await send(trash)).entries;
  advance(day * 30);
  await assert.rejects(send(restore(trashId)), /changed/);
  assert.equal((await items.get()).empty, true);
  await assert.rejects(send({ action: 'load', tripId: trip.tripId }), /denied/);
});

test('transaction failure preserves the active trip, grant and settings or the complete original trash item', async () => {
  const { uid, plans, access, send, create, abort } = await fixture();
  const trip = await create('Recover me');
  const { tripId } = trip;
  const setting = await send({ action: 'putPrivate', key: 'trip-' + tripId, value: { interests: 'Hiking' }, revision: null });
  const { code } = await access.issueInvitation(uid, tripId, { recipientUid: 'guest', role: 'viewer' });
  await access.redeemInvitation('guest', tripId, code);
  await assert.rejects(abort(remove(trip)), /Interrupted/);
  assert.deepEqual((await plans.load(uid, tripId)).trip, trip);
  assert.equal((await plans.load('guest', tripId)).trip.title, trip.title);
  assert.deepEqual((await send({ action: 'private' })).entries, [setting]);
  assert.deepEqual((await send(trash)).entries, []);
  await send(remove(trip));
  const { entries } = await send(trash);
  const [{ trashId }] = entries;
  for (const input of [restore(trashId), purge(trashId)]) {
    await assert.rejects(abort(input), /Interrupted/);
    assert.deepEqual((await send(trash)).entries, entries);
    await assert.rejects(plans.load(uid, tripId), /denied/);
    assert.deepEqual((await send({ action: 'private' })).entries, []);
  }
  await send(restore(trashId));
  assert.deepEqual((await send({ action: 'private' })).entries[0].value, setting.value);
});

test('concurrent deletions cannot take the last slot twice or evict an earlier trip', async () => {
  const { send, create } = await fixture();
  for (let i = 0; i < 9; i++) await send(remove(await create('Keep ' + i)));
  const candidates = [await create('A'), await create('B')];
  const outcomes = await Promise.allSettled(candidates.map(trip => send(remove(trip))));
  assert.equal(outcomes.filter(outcome => outcome.status === 'fulfilled').length, 1);
  const active = candidates[outcomes.findIndex(outcome => outcome.status === 'rejected')];
  assert.deepEqual((await send({ action: 'load', tripId: active.tripId })).trip, active);
  const { entries } = await send(trash);
  assert.equal(entries.length, 10);
  assert.equal(entries.filter(row => row.title.startsWith('Keep')).length, 9);
});

test('corrupt payload and missing revision counter fail closed without consuming a recovery entry', async () => {
  const { send, create, uid, items } = await fixture();
  const trip = await create('Safe copy');
  await send(remove(trip));
  const [{ trashId }] = (await send(trash)).entries;
  const ref = items.doc(trashId);
  const { payload } = (await ref.get()).data();
  await ref.update({ payload: Buffer.from('invalid') });
  await assert.rejects(send(restore(trashId)), /Invalid private recovery/);
  await ref.update({ payload });
  await db.collection('plannerRevisions').doc(digest([uid, trip.tripId])).delete();
  await assert.rejects(send(restore(trashId)), /revision/i);
  assert.equal((await ref.get()).exists, true);
  await assert.rejects(send({ action: 'load', tripId: trip.tripId }), /denied/);
});

test('one cold list repairs a legacy card and sweeps expired Trash after all Firestore reads', async () => {
  const { save, create, send, advance, items, uid, pilot } = await fixture();
  // A migrated pilot may also lack its entire compact summary.
  await db.doc('tripAccess/' + pilot.tripId).update({ summary: FieldValue.delete() });
  const legacy = await save(createTrip({ title: 'Summer', destinations: ['Harbor'] }));
  const registry = db.doc('tripAccess/' + legacy.tripId);
  await registry.update({ 'summary.destinations': FieldValue.delete(), 'summary.openTasks': FieldValue.delete() });
  await send(remove(await create('Expired')));
  advance(day);
  await send(remove(await create('Live')));
  advance(29 * day);
  const list = await send({ action: 'list' });
  assert.equal(list.trips.find(row => row.tripId === pilot.tripId).title, pilot.title);
  assert.deepEqual(list.trips.find(row => row.tripId === legacy.tripId).destinations, ['Harbor']);
  assert.deepEqual((await registry.get()).get('summary.destinations'), ['Harbor']);
  assert.equal((await registry.get()).get('summary.openTasks'), 0);
  const remaining = await items.get();
  assert.deepEqual(remaining.docs.map(doc => doc.get('title')), ['Live']);
  const marker = db.doc('plannerManifests/' + uid);
  assert.equal((await marker.get()).get('trashExpiresAt'), remaining.docs[0].get('deletedAt') + 30 * day);
  advance(day);
  const manifest = { stamp: list.stamp, revisions: list.trips.map(row => [row.tripId, row.revision]) };
  assert.deepEqual((await send({ action: 'list', manifest })).trips, []);
  assert.equal((await items.get()).empty, true);
  assert.equal((await marker.get()).get('trashExpiresAt'), null);
});

test('only an oversized active trip can be removed without recovery, with owner confirmation on the current revision', async () => {
  const { save, send, access, plans, uid, pilot, abort, items } = await fixture();
  const fits = await save(createTrip({ title: 'Long tour', relativeDays: 479 }));
  await assert.rejects(send(permanent(fits)), /fits in Trash/);
  await assert.rejects(send(permanent(pilot)), /denied/);
  const trip = await save(updateTrip(fits, { relativeDays: 480 }));
  const { tripId } = trip;
  await send({ action: 'putPrivate', key: 'trip-' + tripId, value: { interests: 'Coast' }, revision: null });
  const { code } = await access.issueInvitation(uid, tripId, { recipientUid: 'guest', role: 'editor' });
  await access.redeemInvitation('guest', tripId, code);
  await db.doc('tripAccess/' + tripId + '/googleGuests/guest').set({ role: 'editor' });
  const link = db.doc('plannerGuests/guest/trips/' + tripId);
  await link.set({ tripId });
  for (const name of ['assistantGrants', 'ownerOptions', 'privateFiles', 'requests']) {
    await db.doc('trips/' + tripId + '/' + name + '/data').set({ active: true });
  }
  await assert.rejects(send(remove(trip)), { code: 'TRASH_SIZE' });
  for (const confirmedPermanent of [false, 1, 'true', null]) {
    await assert.rejects(send({ ...remove(trip), confirmedPermanent }), TypeError);
  }
  await assert.rejects(send(permanent(fits)), /changed/);
  await assert.rejects(send(permanent(trip), { uid: 'guest', token: 'guest' }), /denied/);
  await assert.rejects(send(permanent(trip), { uid, token: 'guest' }), /denied/);
  await assert.rejects(abort(permanent(trip)), /Interrupted/);
  assert.equal((await plans.load('guest', tripId)).trip.revision, trip.revision);
  assert.equal((await send({ action: 'private' })).entries.length, 1);
  const list = await send({ action: 'list' });
  await send(permanent(trip));
  await assert.rejects(send(permanent(trip)), { code: 'TRASH_GONE' });
  assert.equal((await items.get()).empty, true);
  for (const ref of [link, db.doc('trips/' + tripId), db.doc('tripAccess/' + tripId)]) {
    assert.equal((await ref.get()).exists, false);
    assert.deepEqual(await ref.listCollections(), []);
  }
  await assert.rejects(plans.load('guest', tripId), /denied/);
  assert.deepEqual((await send({ action: 'private' })).entries, []);
  const manifest = { stamp: list.stamp, revisions: list.trips.map(row => [row.tripId, row.revision]) };
  assert.deepEqual((await send({ action: 'list', manifest })).removed, [tripId]);
  const backup = await save(fromBackup(toBackup(fits)));
  assert.equal(backup.revision, trip.revision + 1);
  await assert.rejects(send(permanent(trip)), /changed/);
});

for (const compressed of [true, false]) {
  test('an oversized ' + (compressed ? 'compressed' : 'uncompressed') + ' snapshot requires a second owner decision', async () => {
    const { send, save, items } = await fixture();
    // Each day fits its own document. Editing days separately can grow the
    // full trip beyond a single recovery copy.
    const draft = createTrip({ title: 'Detailed itinerary', relativeDays: compressed ? 3 : 8 });
    for (const day of draft.days) {
      day.visits = Array.from({ length: 250 }, () => createVisit({
        name: 'Station', note: compressed ? randomBytes(1350).toString('base64') : 'a'.repeat(2000),
      }));
    }
    const trip = await save(draft);
    await assert.rejects(send(remove(trip)), { code: 'TRASH_SIZE' });
    assert.equal((await send({ action: 'load', tripId: trip.tripId })).trip.title, trip.title);
    await send(permanent(trip));
    assert.equal((await items.get()).empty, true);
    await assert.rejects(send({ action: 'load', tripId: trip.tripId }), /denied/);
  });
}

test('a malformed or stale deletion still fails without blocking the other Trash request', async () => {
  const { race, send, create } = await fixture();
  const a = await create('Keep');
  const b = await create('Return');
  const [invalid, deleted] = await Promise.allSettled(race({ ...remove(a), extra: true }, remove(b)));
  assert.ok(invalid.reason instanceof TypeError);
  assert.equal(deleted.status, 'fulfilled');
  const [{ trashId }] = (await send(trash)).entries;
  const outdated = { ...remove(a), expectedRevision: a.revision + 1 };
  const [stale, restored] = await Promise.allSettled(race(outdated, restore(trashId)));
  assert.match(stale.reason.message, /Trip changed/);
  assert.deepEqual(restored.value, { tripId: b.tripId });
  assert.deepEqual((await send({ action: 'load', tripId: a.tripId })).trip, a);
  assert.deepEqual((await send(trash)).entries, []);
});

test('restore and delete serialize the last-entry expiry marker and My trips sweeps the surviving copy', async t => {
  const { send, race, create, items, uid, now, advance } = await fixture();
  const a = await create('Back');
  const b = await create('Removed');
  await send(remove(a));
  const [{ trashId }] = (await send(trash)).entries;
  const marker = db.doc('plannerManifests/' + uid);
  const reads = new WeakSet();
  const { get, set } = Transaction.prototype;
  t.mock.method(Transaction.prototype, 'get', function (ref, ...rest) {
    if (ref.path === marker.path) reads.add(this);
    return get.call(this, ref, ...rest);
  });
  t.mock.method(Transaction.prototype, 'set', function (ref, data, ...rest) {
    if (ref.path === marker.path && Object.hasOwn(data, 'trashExpiresAt')) {
      assert.ok(reads.has(this), 'expiry writes require a marker read in the same transaction');
    }
    return set.call(this, ref, data, ...rest);
  });
  assert.deepEqual(await Promise.all(race(restore(trashId), remove(b))), [{ tripId: a.tripId }, {}]);
  assert.equal((await marker.get()).get('trashExpiresAt'), now() + 30 * day);
  const remaining = await items.get();
  assert.equal(remaining.size, 1);
  assert.equal(remaining.docs[0].get('title'), b.title);
  await assert.rejects(send({ action: 'load', tripId: b.tripId }), /denied/);
  assert.deepEqual((await send({ action: 'load', tripId: a.tripId })).trip, { ...a, revision: a.revision + 1 });
  advance(30 * day);
  await send({ action: 'list' });
  assert.ok((await items.get()).empty);
  assert.equal((await marker.get()).get('trashExpiresAt'), null);
});

test('private journal writes require current owner and revisions and stay separate through Trash and sharing', async () => {
  const { journalTrip, reflection } = await import('../../tests/journal-fixture.mjs');
  const { uid, plans, access, send, save, abort } = await fixture();
  const trip = await save(journalTrip());
  const { tripId } = trip;
  const read = { action: 'journal', tripId, tripRevision: trip.revision };
  const entry = reflection(trip);
  const insert = { ...read, revision: null, change: { type: 'add', entry } };
  const { code } = await access.issueInvitation(uid, tripId, { recipientUid: 'reader', role: 'editor' });
  await access.redeemInvitation('reader', tripId, code);
  const guest = { uid: 'reader', token: 'reader' };
  await assert.rejects(send(read, guest), /denied/i);
  await assert.rejects(send(insert, guest), /denied/i);
  await assert.rejects(send(read, { uid, token: 'reader' }), /denied/i);
  await assert.rejects(send({ ...insert, tripRevision: trip.revision + 1 }), /changed/i);
  await assert.rejects(abort(insert), /Interrupted/);
  assert.deepEqual((await send(read)).entries, []);
  const saved = await send(insert);
  assert.equal(saved.entries[0].reflection, entry.reflection);
  await assert.rejects(send(insert), /changed/i);
  await assert.rejects(send({ ...read, revision: saved.revision, change: {
    type: 'edit', entry: { ...entry, visitId: trip.days[1].visits[1].visitId },
  } }));
  const { trip: shared } = await plans.load('reader', tripId);
  const { trip: current } = await send({ action: 'load', tripId });
  assert.deepEqual(current, trip);
  const actor = travelerActions(access, ['client']);
  const extension = input => actor.extension({ token: uid, tripId, input: { ...input, clientId: 'client' } });
  const preview = await extension({ action: 'preview', fields: { dates: true, times: true, costs: true, proposals: false } });
  await extension({ action: 'grant', consentId: preview.consentId });
  const claims = await actor.authorization({ token: uid, tripId, clientId: 'client' });
  const delegated = await access.delegated(async () => ({ ...claims, exp: Math.ceil(Date.now() / 1000) + 600 }))(
    'token', (scope, token) => delegatedCall(scope, token, { name: 'get_trip_context', args: {} }));
  assert.ok(delegated);
  for (const value of [shared, current, preview, delegated, await send({ action: 'private' }), await send({ action: 'list' })]) {
    assert.doesNotMatch(JSON.stringify(value), /Hidden memory|journal/i);
  }
  const { trip: copy } = await send({ action: 'duplicate', tripId, expectedRevision: trip.revision,
    options: { title: 'New trip', startDate: '', tasks: true, estimates: true, locations: true } });
  assert.deepEqual((await send({ ...read, tripId: copy.tripId, tripRevision: copy.revision })).entries, []);
  await send(remove(trip));
  await assert.rejects(send(read));
  const bin = await send(trash);
  assert.doesNotMatch(JSON.stringify(bin), /Hidden memory/);
  await send(restore(bin.entries[0].trashId));
  const { trip: returned } = await send({ action: 'load', tripId });
  const fresh = { ...read, tripRevision: returned.revision };
  const restored = await send(fresh);
  assert.notEqual(restored.revision, saved.revision);
  assert.deepEqual(restored.entries, saved.entries);
  await assert.rejects(send(fresh, guest), /denied/i);
  const deleted = await send({ ...fresh, revision: restored.revision, change: { type: 'delete', entryId: entry.entryId } });
  assert.deepEqual(deleted.entries, []);
  await assert.rejects(send({ ...fresh, revision: restored.revision, change: { type: 'edit', entry } }), /changed/i);
  assert.doesNotMatch(JSON.stringify(await send(fresh)), /Hidden memory/);
});

test('a legacy journal code survives Trash recovery and remains correctable on the same visit', async () => {
  const { journalTrip, reflection } = await import('../../tests/journal-fixture.mjs');
  const { save, send } = await fixture();
  const trip = await save(journalTrip());
  const { tripId } = trip;
  const entry = { ...reflection(trip), country: 'EU', reflection: '  First line\r\nSecond line  ' };
  const book = { tripId, revision: 'previous', entries: [entry] };
  await db.doc('trips/' + tripId + '/ownerOptions/journal').set(book);
  await send(remove(trip));
  const [deleted] = (await send(trash)).entries;
  await send(restore(deleted.trashId));
  const { trip: active } = await send({ action: 'load', tripId });
  const read = { action: 'journal', tripId, tripRevision: active.revision };
  const restored = await send(read);
  assert.notEqual(restored.revision, book.revision);
  assert.deepEqual(restored.entries, book.entries);
  const edit = country => send({ ...read, revision: restored.revision, change: { type: 'edit', entry: { ...entry, country } } });
  await assert.rejects(edit('UN'), /country or region/);
  assert.deepEqual(await send(read), restored);
  assert.deepEqual((await edit('PT')).entries, [{ ...entry, country: 'PT' }]);
});
