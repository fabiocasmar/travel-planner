import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, test } from 'node:test';
import { crc32, deflateSync } from 'node:zlib';
import { assertFails, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { setLogLevel } from 'firebase/firestore';
import { createEmulatorAccess } from '../access.mjs';
import { createCloudTrips, baseOf } from '../plans.mjs';
import { createPrivateFiles, createPrivateFileHandler } from '../files.mjs';
import { createTrip, addVisit, fromBackup, toBackup } from '../../src/domain/trips.mjs';
import { saveReservation } from '../../src/domain/reservations.mjs';
import { placeTemplate } from '../../src/domain/wrap-up.mjs';
import { forecastExport } from '../../src/domain/forecast.mjs';
import { createMemoryTripStorage } from '../../src/storage/trips.mjs';

const projectId = process.env.GCLOUD_PROJECT;
assert.equal(projectId, 'demo-planner-test');
assert.match(process.env.FIRESTORE_EMULATOR_HOST, /^127\.0\.0\.1:\d+$/);
const [host, port] = process.env.FIRESTORE_EMULATOR_HOST.split(':');
const app = initializeApp({ projectId }, 'private-files-test');
const db = getFirestore(app);
setLogLevel('silent');
const env = await initializeTestEnvironment({ projectId, firestore: { host, port: Number(port) } });
after(async () => {
  await env.cleanup();
  await deleteApp(app);
});
const ttlMs = 86400000;
const unavailable = /^Error: Private file operation unavailable\.$/;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
function file(bytes = Buffer.from('Synthetic document'), mediaType = 'text/plain') {
  return { base64: bytes.toString('base64'), mediaType, sha256: hash(bytes), ttlMs };
}

function png() {
  function chunk(name, data) {
    const buffer = Buffer.alloc(data.length + 12);
    buffer.writeUInt32BE(data.length);
    buffer.write(name, 4);
    data.copy(buffer, 8);
    buffer.writeUInt32BE(crc32(buffer.subarray(4, -4)), buffer.length - 4);
    return buffer;
  }
  const header = Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.from([0, 80, 60, 40]))), chunk('IEND', Buffer.alloc(0))]);
}

async function fixture() {
  let clock = Date.UTC(2031, 0, 1);
  const access = createEmulatorAccess({ app, now: () => clock, verifyIdToken: async (uid, revoked) => {
    assert.equal(revoked, true);
    if (uid === 'invalid') throw new Error('Private identity detail');
    return { uid, email_verified: true, firebase: { sign_in_provider: uid === 'anonymous' ? 'anonymous' : 'password' } };
  } });
  const files = createPrivateFiles({ enabled: true, access });
  const plans = createCloudTrips(access);
  const seed = createTrip({ title: 'Fictional trip', currency: 'EUR', startDate: '2031-06-01', endDate: '2031-06-03',
    planning: { stage: 'Planning', timeWindow: '', archived: false, notes: 'Personal draft' } });
  const draft = addVisit(seed, seed.days[0].dayId, {
    name: 'Pier', note: 'Private visit', time: '11:00', timeZone: 'UTC', durationMinutes: 60,
  });
  const day = draft.days[0];
  const local = saveReservation(draft, {
    visitId: day.visits[0].visitId, dayId: day.dayId, date: day.date, time: '11:00', timeZone: 'UTC',
    attendeeIds: [draft.participants[0].id], status: 'confirmed', deadline: '2031-05-31T10:00',
    amountMinor: 10000, depositMinor: 4000, penaltyMinor: 1000, feeMinor: 0,
    providerReference: 'Synthetic reference', paymentIds: [],
  });
  const { trip } = await plans.migrate('host', local);
  const id = trip.tripId;
  const share = async (uid, role) => {
    const invitation = await access.issueInvitation('host', id, { recipientUid: uid, role });
    await access.redeemInvitation(uid, id, invitation.code);
  };
  await share('partner', 'editor');
  await share('guest', 'viewer');
  return { access, files, plans, trip, id, local, share, advance: ms => { clock += ms; } };
}

test('file access is opt-in, scoped to the verified uploader and trip, and blocks direct client requests', async () => {
  const { access, files, id, share } = await fixture();
  assert.equal(createPrivateFiles({ access }), null);
  assert.equal(createPrivateFileHandler({ access }), null);
  const handle = createPrivateFileHandler({ enabled: true, access });
  const call = (token, input) => handle({ token, tripId: id, input });
  const { fileId } = await call('partner', { op: 'upload', file: file() });
  const path = 'trips/' + id + '/privateFiles/' + fileId;
  const copy = await call('partner', { op: 'download', fileId });
  assert.equal(copy.base64, file().base64);
  assert.equal(copy.ownerUid, undefined);
  assert.equal((await call('partner', { op: 'list' })).length, 1);
  assert.deepEqual(await files.list('host', id), []);
  for (const token of ['anonymous', '', 'outsider', 'invalid', 'guest', 'host']) {
    await assert.rejects(files.download(token, id, fileId), unavailable);
    await assert.rejects(files.remove(token, id, fileId), unavailable);
  }
  for (const token of ['anonymous', 'invalid', 'outsider', 'guest']) {
    await assert.rejects(files.upload(token, id, file()), unavailable);
  }
  await assert.rejects(call('partner', { op: 'list', uid: 'host' }), unavailable);
  await assert.rejects(call('host', { op: 'deleteTrip' }), unavailable);
  await access.createTrip('partner', 'other-trip');
  await assert.rejects(files.download('partner', 'other-trip', fileId), unavailable);
  const claims = { email_verified: true, firebase: { sign_in_provider: 'password' } };
  for (const identity of [env.unauthenticatedContext(), env.authenticatedContext('host', claims),
    env.authenticatedContext('partner', claims)]) {
    const client = identity.firestore();
    await assertFails(client.doc(path).get({ source: 'server' }));
    await assertFails(client.collection('trips/' + id + '/privateFiles').get({ source: 'server' }));
    await assertFails(client.doc(path).delete());
  }
  await access.revoke('host', id, 'partner');
  await assert.rejects(files.download('partner', id, fileId), unavailable);
  assert.equal((await db.doc(path).get()).exists, false);
  await share('partner', 'editor');
  assert.deepEqual(await files.list('partner', id), []);
});

test('size, media, canonical encoding, digest, metadata, expiration and deletion fail closed', async () => {
  const { files, id, advance } = await fixture();
  const image = png();
  const damaged = Buffer.from(image);
  damaged[damaged.length - 1] ^= 1;
  const valid = file();
  for (const patch of [
    { ttlMs: 0 }, { ttlMs: 31 * ttlMs }, { ttlMs: -1 }, { mediaType: 'text/html' }, { mediaType: 'application/json' },
    { sha256: '0'.repeat(64) }, { base64: valid.base64 + '=' }, { ownerUid: 'guest' }, { filename: 'Private name' },
    file(Buffer.alloc(0)), file(Buffer.alloc(262145, 65)), file(Buffer.from([0xff])), file(Buffer.from([0x00])),
    file(Buffer.from('Fake image'), 'image/png'), file(damaged, 'image/png'), file(Buffer.concat([image, image]), 'image/png'),
  ]) await assert.rejects(files.upload('host', id, { ...valid, ...patch }), unavailable);
  assert.deepEqual(await files.list('host', id), []);
  const a = await files.upload('host', id, file(image, 'image/png'));
  const b = await files.upload('host', id, valid);
  assert.equal((await files.download('host', id, a.fileId)).sha256, hash(image));
  await files.remove('host', id, a.fileId);
  await assert.rejects(files.download('host', id, a.fileId), unavailable);
  const ref = db.doc('trips/' + id + '/privateFiles/' + b.fileId);
  await ref.update({ data: Buffer.from('Corrupt document') });
  await assert.rejects(files.download('host', id, b.fileId), unavailable);
  await files.remove('host', id, b.fileId);
  const c = await files.upload('host', id, valid);
  advance(ttlMs);
  await assert.rejects(files.download('host', id, c.fileId), unavailable);
  assert.deepEqual(await files.list('host', id), []);
  await assert.rejects(files.purgeExpired('partner', id), unavailable);
  await files.purgeExpired('host', id);
  assert.equal((await db.collection('trips/' + id + '/privateFiles').get()).size, 0);
});

test('only an owner can recover the committed plan, and deletion removes documents, access and private files', async () => {
  const { access, files, plans, id, trip, local } = await fixture();
  await files.upload('partner', id, file());
  await files.upload('host', id, file());
  await assert.rejects(files.saveRecovery('partner', id, ttlMs), unavailable);
  const recovery = await files.saveRecovery('host', id, ttlMs);
  await assert.rejects(files.download('partner', id, recovery.fileId), unavailable);
  const saved = await files.download('host', id, recovery.fileId);
  const bytes = Buffer.from(saved.base64, 'base64');
  assert.equal(hash(bytes), saved.sha256);
  const envelope = JSON.parse(bytes.toString('utf8'));
  const shared = await plans.load('partner', id);
  assert.throws(() => toBackup(shared.trip));
  for (const output of [shared, envelope, forecastExport(local), placeTemplate(local)]) {
    assert.doesNotMatch(JSON.stringify(output), /Synthetic document|Synthetic reference|Personal draft|Private visit|privateFiles/);
  }
  for (const key of ['profile', 'wishlist', 'drafts', 'attachments']) {
    await assert.rejects(plans.migrate('host', { ...local, [key]: ['Private data'] }));
    assert.throws(() => fromBackup({ ...envelope, trip: { ...envelope.trip, [key]: {} } }));
  }
  const memory = createMemoryTripStorage();
  const restored = await memory.saveTrip(fromBackup(envelope));
  assert.equal(restored.reservations[0].status, 'confirmed');
  assert.equal(restored.reservations[0].providerReference, '');
  assert.equal(restored.days[0].visits[0].visitId, local.days[0].visits[0].visitId);
  await memory.deleteTrip(id, restored.revision);
  assert.equal(await memory.loadTrip(id), undefined);
  const request = { base: baseOf(trip), confirmed: true };
  await assert.rejects(files.deleteTrip('partner', id, request), unavailable);
  await assert.rejects(files.deleteTrip('host', id, { ...request, confirmed: false }), unavailable);
  await assert.rejects(files.deleteTrip('host', id, { ...request, base: { ...request.base, revision: 0 } }), unavailable);
  const pending = await access.issueInvitation('host', id, { recipientUid: 'pending', role: 'editor' });
  await files.deleteTrip('host', id, request);
  for (const path of ['trips/' + id, 'tripAccess/' + id]) {
    const ref = db.doc(path);
    assert.equal((await ref.get()).exists, false);
    assert.deepEqual(await ref.listCollections(), []);
  }
  await assert.rejects(files.download('host', id, recovery.fileId), unavailable);
  const fresh = await plans.migrate('host', fromBackup(envelope));
  assert.equal(fresh.trip.tripId, id);
  await assert.rejects(plans.load('partner', id));
  await assert.rejects(access.redeemInvitation('pending', id, pending.code));
  assert.deepEqual(await files.list('host', id), []);
});

test('orphaned bytes block a new claim and tampered metadata cannot extend a lifetime or transfer ownership', async () => {
  const { access, files, id } = await fixture();
  await db.doc('trips/orphaned/privateFiles/fake').create({ ownerUid: 'partner' });
  await assert.rejects(access.createTrip('guest', 'orphaned'));
  const original = await files.upload('partner', id, file());
  const path = db.doc('trips/' + id + '/privateFiles/' + original.fileId);
  await path.update({ 'info.expiresAt': original.expiresAt + 1000 });
  await assert.rejects(files.download('partner', id, original.fileId), unavailable);
  await path.update({ 'info.expiresAt': original.expiresAt, ownerUid: 'host' });
  await assert.rejects(files.download('host', id, original.fileId), unavailable);
  await assert.rejects(files.download('partner', id, original.fileId), unavailable);
});

test('failed owner deletion leaves the file and the trip accessible to the same accounts', async () => {
  const { access, files, id, plans, trip } = await fixture();
  const info = await files.upload('partner', id, file());
  const interrupted = createPrivateFiles({ enabled: true, access: {
    withTrip: (token, tripId, role, work) => access.withTrip(token, tripId, role, async scope => {
      await work(scope);
      throw new Error('Injected transaction failure');
    }),
  } });
  await assert.rejects(interrupted.deleteTrip('host', id, { confirmed: true, base: baseOf(trip) }), unavailable);
  assert.equal((await files.download('partner', id, info.fileId)).sha256, info.sha256);
  assert.deepEqual((await plans.load('host', id)).trip, trip);
  assert.equal((await plans.load('guest', id)).trip.title, trip.title);
});
