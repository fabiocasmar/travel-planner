import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, beforeEach, test } from 'node:test';
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { setLogLevel } from 'firebase/firestore';
import { createCloudTrips } from '../plans.mjs';
import { createTrip } from '../../src/domain/trips.mjs';
import { createTripAccess, createEmulatorAccess } from '../access.mjs';

const projectId = process.env.GCLOUD_PROJECT;
const endpoint = process.env.FIRESTORE_EMULATOR_HOST;
assert.equal(projectId, 'demo-planner-test');
assert.match(endpoint, /^127\.0\.0\.1:\d+$/);
const [host, port] = endpoint.split(':');
const app = initializeApp({ projectId }, 'trip-access');
const db = getFirestore(app);
let env;
setLogLevel('silent');

before(async () => {
  env = await initializeTestEnvironment({
    projectId, firestore: { host, port: Number(port), rules: readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8') },
  });
});
beforeEach(async () => env.clearFirestore());
after(async () => {
  await env?.cleanup();
  await deleteApp(app);
});

function identity(uid, extra = {}) {
  return { uid, email_verified: true, firebase: { sign_in_provider: 'password' }, ...extra };
}

function client(uid, extra) {
  const { uid: name, ...claims } = identity(uid, extra);
  return env.authenticatedContext(name, claims).firestore();
}

const read = (store, path) => store.doc(path).get({ source: 'server' });
const list = (store, path) => store.collection(path).get({ source: 'server' });

test('rules allow verified trip members to get only their shared marker, never lists, private fields or writes', async () => {
  const marker = { tripId: 'spring', revision: 1, currentVersionId: 'initial', routeRevision: 0, factsRevision: 0 };
  const batch = db.batch();
  batch.create(db.doc('trips/spring'), marker);
  batch.create(db.doc('trips/autumn'), { tripId: 'autumn' });
  batch.create(db.doc('tripAccess/spring'), { ownerUid: 'host', itineraries: 'private route history', groupPoll: 'private vote slots' });
  for (const [uid, role] of [['host', 'owner'], ['guest', 'viewer'], ['partner', 'editor']]) {
    batch.create(db.doc('tripAccess/spring/members/' + uid), { role });
  }
  batch.create(db.doc('trips/spring/days/first'), { dayId: 'first' });
  batch.create(db.doc('profiles/guest'), { private: true });
  batch.create(db.doc('plannerTrash/host/items/deleted'), { title: 'Private' });
  await batch.commit();
  const viewer = client('guest');
  for (const store of [viewer, client('partner'), client('host')]) {
    assert.deepEqual((await assertSucceeds(read(store, 'trips/spring'))).data(), marker);
    await assertFails(list(store, 'trips'));
    await assertFails(list(store, 'trips/spring/days'));
    await assertFails(read(store, 'trips/spring/days/first'));
    await assertFails(read(store, 'tripAccess/spring'));
    await assertFails(read(store, 'tripAccess/spring/members/guest'));
    await assertFails(read(store, 'profiles/guest'));
    await assertFails(list(store, 'plannerTrash/host/items'));
    await assertFails(read(store, 'plannerTrash/host/items/deleted'));
    await assertFails(store.doc('plannerTrash/host/items/deleted').delete());
    await assertFails(read(store, 'trips/autumn'));
    await assertFails(store.doc('trips/spring').update({ revision: 2 }));
    await assertFails(store.doc('trips/autumn').delete());
    await assertFails(store.doc('tripAccess/spring/members/guest').set({ role: 'editor' }));
  }
  for (const store of [
    env.unauthenticatedContext().firestore(), client('guest', { email_verified: false }),
    client('guest', { firebase: { sign_in_provider: 'anonymous' } }), client('outsider', { role: 'owner' }),
  ]) await assertFails(read(store, 'trips/spring'));
  await db.doc('trips/spring').update({ private: true });
  await assertFails(read(viewer, 'trips/spring'));
});

const denied = /access denied/i;
const guest = { recipientUid: 'guest', role: 'viewer' };
function fixture() {
  const revoked = new Set();
  const checks = [];
  let current = Date.UTC(2031, 0, 1);
  const verifyIdToken = async (token, checkRevoked) => {
    checks.push(checkRevoked);
    if (revoked.has(token) || token === 'invalid') throw new Error('Untrusted authentication detail');
    const overrides = {
      anonymous: { firebase: { sign_in_provider: 'anonymous' } },
      unverified: { email_verified: false },
      wrong: { aud: 'another-project' },
      tenant: { firebase: { sign_in_provider: 'password', tenant: 'other' } },
      guest: { role: 'owner' },
    };
    return identity(token, { aud: projectId, ...overrides[token] });
  };
  const access = createEmulatorAccess({ app, verifyIdToken, now: () => current });
  return { access, checks, revoked, tick: ms => { current += ms; } };
}

const currentRole = ({ role }) => role;
const readMarker = async ({ tx, trip }) => (await tx.get(trip)).data();

test('a clone has no cloud access and a server request requires a verified, non-anonymous, unrevoked identity', async () => {
  assert.equal(createTripAccess(), null);
  assert.equal(createTripAccess({ app, projectId }), null);
  assert.throws(() => createTripAccess({ enabled: true, app, projectId }));
  assert.throws(() => createEmulatorAccess({ app }));
  const { access, checks, revoked } = fixture();
  for (const token of ['', 'anonymous', 'unverified', 'invalid', 'wrong', 'tenant', 'path/segment']) {
    await assert.rejects(access.createTrip(token, 'spring'), denied);
  }
  await access.createTrip('host', 'spring');
  assert.deepEqual(await access.withTrip('host', 'spring', 'read', readMarker), { tripId: 'spring' });
  revoked.add('host');
  await assert.rejects(access.withTrip('host', 'spring', 'read', readMarker), denied);
  assert.ok(checks.length >= 8 && checks.every(check => check === true));
});

test('the owner, marker and first server records are committed once or rolled back together', async () => {
  const { access } = fixture();
  const writeFirst = ({ tx, trip }) => {
    tx.create(trip, { tripId: trip.id, revision: 1 });
    tx.create(trip.collection('days').doc('first'), { revision: 1 });
  };
  await assert.rejects(access.createTrip('host', 'spring', scope => {
    writeFirst(scope);
    throw new Error('Interrupted copy');
  }), /Interrupted copy/);
  for (const path of ['trips/spring', 'trips/spring/days/first', 'tripAccess/spring', 'tripAccess/spring/members/host']) {
    assert.equal((await db.doc(path).get()).exists, false);
  }
  const result = await access.createTrip('host', 'spring', scope => {
    writeFirst(scope);
    return [scope.uid, scope.role, scope.trip.path];
  });
  assert.deepEqual(result, ['host', 'owner', 'trips/spring']);
  await assert.rejects(access.createTrip('guest', 'spring'), denied);
  await assert.rejects(access.createTrip('guest', 'another/trip'));
  await db.doc('trips/autumn').create({ tripId: 'autumn' });
  await assert.rejects(access.createTrip('guest', 'autumn'), denied);
  await assert.rejects(access.withTrip('guest', 'spring', 'read', currentRole), denied);
});

test('an invitation is secret, bound to the recipient and trip, single-use and independent of other grants', async () => {
  const { access } = fixture();
  await access.createTrip('host', 'spring');
  await access.createTrip('other', 'autumn');
  for (const input of [{ ...guest, role: 'owner' }, { ...guest, recipientUid: 'host' },
    { ...guest, recipientUid: 'empty/segment' }, { ...guest, assistant: true }, { ...guest, ttlMs: -1 }]) {
    await assert.rejects(access.issueInvitation('host', 'spring', input));
  }
  const { code, expiresAt } = await access.issueInvitation('host', 'spring', guest);
  assert.match(code, /^[A-Za-z0-9_-]{43}$/);
  const invitation = db.doc('tripAccess/spring/invitations/guest');
  const stored = (await invitation.get()).data();
  assert.deepEqual(Object.keys(stored).sort(), ['digest', 'expiresAt', 'role']);
  assert.equal(stored.expiresAt, expiresAt);
  assert.match(stored.digest, /^[0-9a-f]{64}$/);
  assert.ok(!JSON.stringify(stored).includes(code));
  await assertFails(read(client('guest'), invitation.path));
  await assert.rejects(access.withTrip('guest', 'spring', 'read', currentRole), denied);
  await assert.rejects(access.redeemInvitation('other', 'spring', code), denied);
  await assert.rejects(access.redeemInvitation('guest', 'autumn', code), denied);
  await assert.rejects(access.redeemInvitation('guest', 'spring', 'invalid'), denied);
  assert.equal(await access.redeemInvitation('guest', 'spring', code), 'viewer');
  await assert.rejects(access.redeemInvitation('guest', 'spring', code), denied);
  assert.equal((await invitation.get()).exists, false);
  assert.deepEqual((await db.doc('tripAccess/spring/members/guest').get()).data(), { role: 'viewer' });
  assert.equal(await access.withTrip('guest', 'spring', 'read', currentRole), 'viewer');
  for (const path of ['profiles', 'assistantGrants', 'wishlists', 'backups']) {
    assert.equal((await db.collection(path).get()).size, 0);
  }
  for (const permission of ['read', 'edit', 'owner']) {
    await assert.rejects(access.withTrip('guest', 'autumn', permission, currentRole), denied);
  }
});

test('expiration, replacement, cancellation and member removal invalidate all earlier invitations', async () => {
  const { access, tick } = fixture();
  await access.createTrip('host', 'spring');
  const invite = role => access.issueInvitation('host', 'spring', { ...guest, role, ttlMs: 1000 });
  const redeem = ({ code }) => access.redeemInvitation('guest', 'spring', code);
  const expired = await invite('editor');
  tick(1000);
  await assert.rejects(redeem(expired), denied);
  const canceled = await invite('editor');
  await access.revoke('host', 'spring', 'guest');
  await assert.rejects(redeem(canceled), denied);
  const first = await invite('editor');
  const newest = await invite('viewer');
  await assert.rejects(redeem(first), denied);
  assert.equal(await redeem(newest), 'viewer');
  const outdated = await invite('editor');
  await access.revoke('host', 'spring', 'guest');
  await assert.rejects(redeem(outdated), denied);
  await assert.rejects(access.withTrip('guest', 'spring', 'read', currentRole), denied);
});

test('viewers cannot grant rights or write, editors cannot administer, and the next server and client read honor removal', async () => {
  const { access } = fixture();
  await access.createTrip('host', 'spring');
  const { code } = await access.issueInvitation('host', 'spring', guest);
  await access.redeemInvitation('guest', 'spring', code);
  const viewer = client('guest');
  await assertSucceeds(read(viewer, 'trips/spring'));
  const update = ({ trip, tx }) => { tx.update(trip, { revision: 2 }); };
  await assert.rejects(access.withTrip('guest', 'spring', 'edit', update), denied);
  await assert.rejects(access.withTrip('guest', 'spring', 'read', update), /read.only/i);
  await assert.rejects(access.withTrip('guest', 'spring', 'unknown', currentRole));
  await assert.rejects(access.issueInvitation('guest', 'spring', { ...guest, role: 'editor' }), denied);
  await assert.rejects(access.revoke('guest', 'spring', 'host'), denied);
  await assert.rejects(access.revoke('host', 'spring', 'host'), denied);
  const upgrade = await access.issueInvitation('host', 'spring', { ...guest, role: 'editor' });
  assert.equal(await access.redeemInvitation('guest', 'spring', upgrade.code), 'editor');
  assert.equal(await access.withTrip('guest', 'spring', 'edit', currentRole), 'editor');
  await access.withTrip('guest', 'spring', 'edit', update);
  assert.equal((await access.withTrip('host', 'spring', 'owner', readMarker)).revision, 2);
  await assert.rejects(access.withTrip('guest', 'spring', 'owner', currentRole), denied);
  await assert.rejects(access.issueInvitation('guest', 'spring', { ...guest, recipientUid: 'other' }), denied);
  await access.revoke('host', 'spring', 'guest');
  await assertFails(read(viewer, 'trips/spring'));
  await assert.rejects(access.withTrip('guest', 'spring', 'read', readMarker), denied);
  await assert.rejects(access.withTrip('guest', 'spring', 'edit', update), denied);
});

test('only an existing owner can retry migration with an explicit callback in the same transaction', async () => {
  const { access } = fixture();
  const create = ({ tx, trip }) => {
    tx.create(trip, { tripId: trip.id, revision: 1 });
    tx.create(trip.collection('days').doc('first'), { day: 1 });
    return 'created';
  };
  const existing = async scope => {
    const marker = await readMarker(scope);
    const first = await scope.tx.get(scope.trip.collection('days').doc('first'));
    return [scope.uid, scope.role, marker.revision, first.data().day];
  };
  assert.equal(await access.createTrip('host', 'spring', create, existing), 'created');
  await assert.rejects(access.createTrip('host', 'spring', create), denied);
  const { code } = await access.issueInvitation('host', 'spring', { ...guest, role: 'editor' });
  await access.redeemInvitation('guest', 'spring', code);
  for (const user of ['guest', 'outsider']) {
    await assert.rejects(access.createTrip(user, 'spring', create, existing), denied);
  }
  assert.deepEqual(await access.createTrip('host', 'spring', create, existing), ['host', 'owner', 1, 1]);
  assert.equal((await db.collection('trips/spring/days').get()).size, 1);
  await db.doc('tripAccess/spring/members/host').delete();
  await assert.rejects(access.createTrip('host', 'spring', create, existing), denied);
});

test('a new owner cannot inherit an orphaned membership or an outstanding invitation at the same path', async () => {
  const { access } = fixture();
  for (const [tripId, orphan] of [['spring', 'members'], ['autumn', 'invitations']]) {
    await db.doc('tripAccess/' + tripId + '/' + orphan + '/guest').create({ role: 'editor' });
    await assert.rejects(access.createTrip('new-owner', tripId), denied);
    assert.equal((await db.doc('trips/' + tripId).get()).exists, false);
  }
});

test('concurrent redemption consumes a single invitation once', async () => {
  const { access } = fixture();
  await access.createTrip('host', 'spring');
  const { code } = await access.issueInvitation('host', 'spring', guest);
  const redeem = () => access.redeemInvitation('guest', 'spring', code);
  const results = await Promise.allSettled([redeem(), redeem()]);
  assert.deepEqual(results.filter(r => r.status === 'fulfilled').map(r => r.value), ['viewer']);
  assert.equal(results.filter(r => r.status === 'rejected').length, 1);
  assert.equal(await access.withTrip('guest', 'spring', 'read', currentRole), 'viewer');
});

test('a missing trip marker or inconsistent owner record disables further access and redemption', async () => {
  const { access } = fixture();
  await access.createTrip('host', 'spring');
  const { code } = await access.issueInvitation('host', 'spring', guest);
  await db.doc('tripAccess/spring/members/outsider').create({ role: 'owner' });
  await assertFails(read(client('outsider'), 'trips/spring'));
  await assert.rejects(access.withTrip('outsider', 'spring', 'owner', currentRole), denied);
  await db.doc('trips/spring').delete();
  await assert.rejects(access.withTrip('host', 'spring', 'read', currentRole), denied);
  await assert.rejects(access.redeemInvitation('guest', 'spring', code), denied);
  await assert.rejects(access.createTrip('host', 'spring', undefined, currentRole), denied);
});

test('the direct marker rejects malformed permissions and accepts old and valid memberships', async () => {
  await db.doc('trips/port').set({ tripId: 'port' });
  await db.doc('tripAccess/port').set({ ownerUid: 'host' });
  const guest = client('guest');
  const member = db.doc('tripAccess/port/members/guest');
  for (const role of ['viewer', 'editor']) {
    await member.set({ role });
    await assertSucceeds(read(guest, 'trips/port'));
    await member.set({ role, permissions: { spending: false, reservations: true } });
    await assertSucceeds(read(guest, 'trips/port'));
    for (const permissions of [null, { spending: false }, { reservations: true }, { spending: 1, reservations: true },
      { spending: true, reservations: false, extra: true }]) {
      await member.set({ role, permissions });
      await assertFails(read(guest, 'trips/port'));
    }
  }
});

test('scenario identifiers on existing markers require spending while plain revisions stay readable', async () => {
  const { access } = fixture();
  const plans = createCloudTrips(access);
  const local = createTrip({ title: 'April', relativeDays: 1 });
  local.selectedScenario = { scenarioId: 'scenario-private', revisionId: 'edition-private' };
  const { trip } = await plans.migrate('host', local);
  const { tripId } = trip;
  const path = 'trips/' + tripId;
  const marker = (await db.doc(path).get()).data();
  assert.equal(marker.activeScenarioId, local.selectedScenario.scenarioId);
  assert.equal(marker.activeScenarioRevisionId, local.selectedScenario.revisionId);
  assert.deepEqual((await assertSucceeds(read(client('host'), path))).data(), marker);
  const guest = client('route');
  const grant = db.doc('tripAccess/' + tripId + '/members/route');
  for (const role of ['editor', 'viewer']) {
    for (const patch of [{}, { permissions: { spending: false, reservations: true } },
      { permissions: { spending: true, reservations: false } }]) {
      await grant.set({ role, ...patch });
      await assertFails(read(guest, path));
      await assertFails(read(guest, path + '/parts/core'));
      const shared = (await plans.load('route', tripId)).trip;
      assert.equal(shared.revision, trip.revision);
      assert.doesNotMatch(JSON.stringify(shared), /scenario-private|edition-private|selectedScenario|allocations|travelers|spending/);
    }
    await grant.set({ role, permissions: { spending: true, reservations: false, spendingVersion: 2 } });
    assert.deepEqual((await assertSucceeds(read(guest, path))).data(), marker);
    assert.deepEqual((await plans.load('route', tripId)).trip.selectedScenario, local.selectedScenario);
  }
  await grant.set({ role: 'editor', permissions: { spending: true } });
  await assertFails(read(guest, path));
  await grant.set({ role: 'viewer' });
  const { activeScenarioId, activeScenarioRevisionId, ...plain } = marker;
  for (const extra of [{ activeScenarioId }, { activeScenarioRevisionId }]) {
    await db.doc(path).set({ ...plain, ...extra });
    await assertFails(read(guest, path));
  }
  await db.doc(path).set(plain);
  assert.deepEqual((await assertSucceeds(read(guest, path))).data(), plain);
  await db.doc(path).set(marker);
  assert.deepEqual((await plans.load('host', tripId)).trip, trip);
  await grant.delete();
  await assertFails(read(guest, path));
});

test('activity history preserves every guest page through owner-only invitation, join and revocation events', async () => {
  const { access } = fixture();
  await access.createTrip('host', 'spring');
  const invitation = await access.issueInvitation('host', 'spring', guest);
  await access.redeemInvitation('guest', 'spring', invitation.code);
  const registry = db.doc('tripAccess/spring');
  const rows = Array.from({ length: 50 }, (_, index) => ({
    key: crypto.randomUUID(), revision: 50 - index, at: Date.UTC(2030, 2, 1), author: 'editor',
    changes: [{ item: 'visit', operation: 'edited', day: 1, number: 3 }],
  }));
  await registry.update({ activity: JSON.stringify(rows) });
  const plans = createCloudTrips(access);
  const readPages = async () => {
    const pages = [];
    let before = null;
    do {
      const batch = await plans.history('guest', 'spring', { topic: 'all', before });
      pages.push(batch);
      before = batch.next;
    } while (before);
    return pages;
  };
  const original = await readPages();
  assert.equal(original.flatMap(page => page.entries).length, 50);
  for (const role of ['editor', 'viewer']) {
    const { code } = await access.issueInvitation('host', 'spring', { recipientUid: 'another', role });
    await access.redeemInvitation('another', 'spring', code);
    await access.revoke('host', 'spring', 'another');
  }
  assert.deepEqual(await readPages(), original);
  const history = await plans.history('host', 'spring', { topic: 'private', before: null });
  assert.deepEqual(history.entries.map(row => row.changes[0].operation),
    ['revoked', 'joined', 'invited', 'revoked', 'joined', 'invited']);
  const stored = (await registry.get()).get('activity');
  assert.ok(Buffer.byteLength(stored) <= 32768);
  assert.doesNotMatch(stored, /another|guest|spring/);
});

test('activity history skips identical active code invitations but rotates the code and records changed or expired offers', async () => {
  const { access, tick } = fixture();
  await access.createTrip('host', 'spring');
  const offer = input => access.issueInvitation('host', 'spring', { ...guest, ttlMs: 1000, ...input });
  const history = async () => (await db.doc('tripAccess/spring').get()).get('activity');
  const first = await offer();
  const initial = await history();
  tick(500);
  const renewed = await offer({ permissions: { spending: false, reservations: false } });
  assert.equal(await history(), initial);
  assert.notEqual(renewed.code, first.code);
  assert.ok(renewed.expiresAt > first.expiresAt);
  await assert.rejects(access.redeemInvitation('guest', 'spring', first.code), denied);
  const permissions = { spending: true, spendingVersion: 2, reservations: false };
  await offer({ permissions });
  await offer({ role: 'editor', permissions });
  const changed = await history();
  assert.equal(JSON.parse(changed).length, 3);
  await offer({ role: 'editor', permissions });
  assert.equal(await history(), changed);
  tick(1000);
  const latest = await offer({ role: 'editor', permissions });
  assert.equal(JSON.parse(await history()).length, 4);
  assert.equal(await access.redeemInvitation('guest', 'spring', latest.code), 'editor');
  assert.ok(!(await history()).includes(latest.code));
  await offer({ role: 'editor', permissions });
  assert.equal(JSON.parse(await history()).length, 6);
  const ref = db.doc('tripAccess/spring/invitations/guest');
  await ref.update({ permissions: { spending: true, reservations: false } });
  await offer({ role: 'editor', permissions });
  assert.equal(JSON.parse(await history()).length, 7);
  await ref.update({ digest: 'invalid' });
  const replaced = await offer({ role: 'editor', permissions });
  assert.equal(JSON.parse(await history()).length, 8);
  assert.equal(await access.redeemInvitation('guest', 'spring', replaced.code), 'editor');
});
