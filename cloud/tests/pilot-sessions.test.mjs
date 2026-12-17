import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, beforeEach, test } from 'node:test';
import { assertFails, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { setLogLevel } from 'firebase/firestore';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { createPilotSessions } from '../pilot-sessions.mjs';

const projectId = process.env.GCLOUD_PROJECT;
assert.equal(projectId, 'demo-planner-test');
assert.match(process.env.FIRESTORE_EMULATOR_HOST, /^127\.0\.0\.1:\d+$/);
const app = initializeApp({ projectId }, 'pilot-sessions');
const db = getFirestore(app);
const records = db.collection('pilotSessions');
const key = randomBytes(32);
const start = Date.UTC(2031, 0, 1);
const session = {
  token: 'fictional-identity-token', uid: 'fictional-owner', tripId: 'fictional-harbor',
  expiresAt: start + 30 * 60000,
};
const store = (now = () => start) => createPilotSessions({ db, key, now });

beforeEach(async () => {
  const snapshot = await records.select().get();
  await Promise.all(snapshot.docs.map(doc => doc.ref.delete()));
});
after(() => deleteApp(app));

test('another instance restores the session without storing the cookie or identity in plaintext', async () => {
  const sid = await store().create(session);
  assert.match(sid, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(Buffer.from(sid, 'base64url').length, 32);
  const snapshot = await records.get();
  assert.equal(snapshot.size, 1);
  const [doc] = snapshot.docs;
  assert.match(doc.id, /^[0-9a-f]{64}$/);
  const serialized = JSON.stringify(doc.data());
  for (const value of [sid, session.token, session.uid, session.tripId]) {
    assert.equal(serialized.includes(value), false);
    assert.equal(doc.get('sealed').includes(value), false);
  }
  assert.deepEqual(await store().read(sid), session);
  const wrongKey = createPilotSessions({ db, key: randomBytes(32), now: () => start });
  assert.equal(await wrongKey.read(sid), null);
  assert.deepEqual(await store().read(sid), session);
});

test('copying or tampering with a record cannot switch identities or extend a session', async () => {
  const sessions = store();
  const first = await sessions.create(session);
  const [original] = (await records.get()).docs;
  const second = await sessions.create({ ...session, uid: 'other', token: 'second-fictional-token' });
  const other = (await records.get()).docs.find(doc => doc.id !== original.id);
  await other.ref.set(original.data());
  assert.equal(await sessions.read(second), null);
  assert.deepEqual(await sessions.read(first), session);
  await original.ref.update({ purgeAt: new Date(session.expiresAt + 1) });
  assert.equal(await sessions.read(first), null);
  const sealed = original.get('sealed');
  sealed[sealed.length - 1] ^= 1;
  await original.ref.set({ ...original.data(), sealed });
  assert.equal(await sessions.read(first), null);
});

test('rotation deletes the previous session and sign-out works across instances', async () => {
  const first = await store().create(session, null);
  const second = await store().create({ ...session, uid: 'other' }, first);
  assert.notEqual(first, second);
  assert.equal(await store().read(first), null);
  assert.equal((await records.get()).size, 1);
  assert.equal((await store().read(second)).uid, 'other');
  await store().remove(second);
  await store().remove(second);
  assert.equal(await store().read(second), null);
  assert.equal((await records.get()).size, 0);
});

test('explicit logout commits the session deletion and owner cleanup together', async () => {
  const sessions = store();
  const sid = await sessions.create(session);
  const marker = db.doc('plannerPrivate/' + session.uid);
  await marker.delete();
  await assert.rejects(sessions.remove(sid, tx => {
    tx.set(marker, { changed: true });
    throw new Error('Cleanup failed.');
  }), /Cleanup failed/);
  assert.deepEqual(await sessions.read(sid), session);
  assert.equal((await marker.get()).exists, false);
  const end = (tx, uid) => {
    assert.equal(uid, session.uid);
    tx.create(marker, { changed: true });
  };
  await sessions.remove(sid, end);
  await sessions.remove(sid, end);
  assert.equal((await marker.get()).get('changed'), true);
  assert.equal(await sessions.read(sid), null);
});

test('only a genuine record, including a just expired session, can revoke an owner draft on explicit sign-out', async () => {
  let clock = start;
  const sessions = store(() => clock);
  const id = await sessions.create(session);
  const tampered = await sessions.create(session);
  const wrongKey = createPilotSessions({ db, key: randomBytes(32), now: () => clock });
  const denied = () => assert.fail('Only an authentic session can rotate the owner draft key.');
  await wrongKey.remove(tampered, denied);
  clock = session.expiresAt;
  let revoked;
  assert.equal(await sessions.read(id), null);
  await sessions.remove(id, (_tx, uid) => { revoked = uid; });
  assert.equal(revoked, session.uid);
  await sessions.remove(id, denied);
  assert.equal((await records.get()).size, 0);
});

test('expiry is inclusive, does not slide on read and abandoned records are pruned on login', async () => {
  let current = start;
  const sessions = store(() => current);
  const sid = await sessions.create(session);
  await sessions.create(session);
  current = session.expiresAt - 1;
  assert.deepEqual(await sessions.read(sid), session);
  current++;
  assert.equal(await sessions.read(sid), null);
  // Read denies expiry. The next login performs bounded cleanup.
  assert.equal((await records.get()).size, 2);
  const fresh = await sessions.create({ ...session, expiresAt: current + 60000 });
  assert.equal((await records.get()).size, 1);
  assert.equal((await sessions.read(fresh)).uid, session.uid);
});

test('malformed cookies and invalid session inputs never replace a valid session', async () => {
  for (const invalid of [undefined, 'x'.repeat(32), randomBytes(31), randomBytes(33)]) {
    assert.throws(() => createPilotSessions({ db, key: invalid }), TypeError);
  }
  const sessions = store();
  const sid = await sessions.create(session);
  for (const invalid of ['', 42, 'path/segment', sid + '=', sid.slice(0, 42) + 'B']) {
    assert.equal(await sessions.read(invalid), null);
    await sessions.remove(invalid);
    await assert.rejects(sessions.create(session, invalid), TypeError);
  }
  for (const changes of [
    { expiresAt: start }, { expiresAt: start - 1 }, { expiresAt: session.expiresAt + 1 },
    { expiresAt: start + 0.5 }, { expiresAt: NaN }, { expiresAt: String(session.expiresAt) },
    { uid: 'invalid/path' }, { tripId: 'invalid/path' }, { token: '' }, { role: 'owner' },
  ]) {
    await assert.rejects(sessions.create({ ...session, ...changes }, sid),
      error => error instanceof TypeError && !error.message.includes(session.token));
  }
  assert.equal(await sessions.read(randomBytes(32).toString('base64url')), null);
  assert.deepEqual(await sessions.read(sid), session);
  assert.equal((await records.get()).size, 1);
});

test('a malformed clock cannot extend an existing session', async () => {
  const sid = await store().create(session);
  const invalid = store(() => NaN);
  await assert.rejects(invalid.create(session), TypeError);
  assert.equal(await invalid.read(sid), null);
  assert.deepEqual(await store().read(sid), session);
});

test('Firestore rules deny browser access even to the signed-in session owner', async t => {
  const [host, port] = process.env.FIRESTORE_EMULATOR_HOST.split(':');
  setLogLevel('silent');
  const env = await initializeTestEnvironment({ projectId, firestore: { host, port: Number(port) } });
  t.after(() => env.cleanup());
  await store().create(session);
  const [doc] = (await records.get()).docs;
  const client = env.authenticatedContext(session.uid, {
    email_verified: true, firebase: { sign_in_provider: 'password' },
  }).firestore();
  await assertFails(client.doc(doc.ref.path).get({ source: 'server' }));
  await assertFails(client.collection(records.path).get({ source: 'server' }));
  await assertFails(client.doc(doc.ref.path).delete());
});
