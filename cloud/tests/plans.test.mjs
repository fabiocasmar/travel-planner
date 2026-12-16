import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { createEmulatorAccess } from '../access.mjs';
import { createCloudTrips, baseOf } from '../plans.mjs';
import { addVisit, createTrip } from '../../src/domain/trips.mjs';
import { makeProposal, previewProposal } from '../../src/domain/proposals.mjs';
import { createMemoryTripStorage } from '../../src/storage/trips.mjs';
import { runRecoveryContract } from '../../tests/shared-recovery.mjs';

const projectId = process.env.GCLOUD_PROJECT;
assert.equal(projectId, 'demo-planner-test');
assert.match(process.env.FIRESTORE_EMULATOR_HOST, /^127\.0\.0\.1:\d+$/);
const app = initializeApp({ projectId }, 'storage-test');
const db = getFirestore(app);
after(() => deleteApp(app));
const access = createEmulatorAccess({ app, verifyIdToken: async uid =>
  ({ uid, email_verified: true, firebase: { sign_in_provider: 'password' } }) });
const plans = createCloudTrips(access);

function outline() {
  const draft = createTrip({ title: 'Planner', startDate: '2034-06-01', endDate: '2034-06-30', currency: 'JPY' });
  return addVisit(draft, draft.days[0].dayId, { name: 'Walk', estimateMinor: 200 });
}

test('the owner can safely repeat a thirty-day migration and another account cannot claim it', async () => {
  const local = outline();
  const { tripId } = local;
  const { trip } = await plans.migrate('owner', local);
  const ref = db.collection('trips').doc(tripId);
  const parts = await ref.collection('parts').get();
  assert.equal(parts.docs.filter(d => d.id.startsWith('day-')).length, 30);
  assert.equal((await ref.get()).get('days'), undefined);
  assert.deepEqual((await plans.migrate('owner', local)).trip, trip);
  assert.equal((await ref.collection('parts').get()).size, parts.size);
  assert.equal((await ref.collection('versions').get()).size, 1);
  await assert.rejects(plans.migrate('stranger', local));
  await assert.rejects(plans.migrate('owner', { ...local, title: 'Changed' }));
  await assert.rejects(plans.load('stranger', tripId));
  const wrong = outline();
  wrong.days[0].visits[0].visitId = wrong.tripId;
  await assert.rejects(plans.migrate('owner', wrong));
  assert.equal((await db.collection('trips').doc(wrong.tripId).get()).exists, false);
});

test('two days, request receipt and active marker commit together, preserving unrelated days', async () => {
  const { trip } = await plans.migrate('owner', outline());
  const { tripId, days: [a,b,c] } = trip;
  const ref = db.collection('trips').doc(tripId);
  const day = d => ref.collection('parts').doc('day-' + d.dayId).get();
  const before = await day(c);
  const command = { key: 'move', base: baseOf(trip), operation: {
    type: 'move', visitId: a.visits[0].visitId, dayId: b.dayId, index: 0,
  } };
  const send = (input, service = plans, actor = 'owner') => service.apply(actor, tripId, input);
  const viewer = await access.issueInvitation('owner', tripId, { recipientUid: 'guest', role: 'viewer' });
  await access.redeemInvitation('guest', tripId, viewer.code);
  await assert.rejects(send(command, plans, 'guest'));
  await assert.rejects(send({ ...command, operation: { ...command.operation, dayId: 'other' } }));
  await assert.rejects(send({ ...command, operation: { ...command.operation, index: '0' } }));
  for (const change of [{ currentVersionId: 'old' }, { factsRevision: 9 }, { routeRevision: 0 }, { revision: 0 }]) {
    await assert.rejects(send({ ...command, base: { ...command.base, ...change } }));
  }
  const interrupted = createCloudTrips({
    withTrip: (token, id, role, work) => access.withTrip(token, id, role, async context => {
      await work(context);
      throw new Error('interrupted');
    }),
  });
  await assert.rejects(send(command, interrupted), /interrupted/);
  assert.deepEqual((await plans.load('guest', tripId)).trip, trip);
  assert.equal((await ref.collection('requests').get()).size, 0);
  const [first, retry] = await Promise.all([send(command), send(command)]);
  assert.deepEqual(first.trip, retry.trip);
  assert.equal(first.trip.routeRevision, trip.routeRevision + 1);
  assert.equal(first.trip.revision, trip.revision + 1);
  assert.equal((await day(a)).data().value.visits.length, 0);
  assert.equal((await day(b)).data().value.visits[0].visitId, a.visits[0].visitId);
  assert.ok(before.updateTime.isEqual((await day(c)).updateTime));
  assert.equal((await ref.get()).data().currentVersionId, first.trip.currentVersionId);
  assert.equal((await ref.collection('versions').get()).size, 2);
  assert.equal((await ref.collection('requests').get()).size, 1);
  await assert.rejects(send({ ...command, operation: { type: 'undo' } }));
  await assert.rejects(send({ ...command, key: 'second' }));
  await access.revoke('owner', tripId, 'guest');
  await assert.rejects(plans.load('guest', tripId));
});

test('the same recovery contract works in local storage and the emulator', async () => {
  const local = createMemoryTripStorage();
  await runRecoveryContract(async trip => local.saveTrip(trip, trip.revision || null));
  await runRecoveryContract(async (trip, previous, operation) => {
    if (!previous) return (await plans.migrate('owner', trip)).trip;
    return (await plans.apply('owner', trip.tripId, {
      key: crypto.randomUUID(), base: baseOf(previous), operation,
    })).trip;
  });
});

test('an obsolete proposal cannot replace a new confirmed fact', async () => {
  const { trip } = await plans.migrate('owner', outline());
  const { tripId, days: [a,b] } = trip;
  const visitId = a.visits[0].visitId;
  const proposal = makeProposal(trip, [{ type: 'moveVisit', visitId, dayId: b.dayId }], 'old');
  const preview = await previewProposal(trip, proposal, { canEdit: true, now: Date.now() });
  const { trip: latest } = await plans.apply('owner', tripId, {
    key: 'done', base: baseOf(trip), operation: { type: 'complete', visitId, actualDate: a.date },
  });
  await assert.rejects(plans.apply('owner', tripId, {
    key: 'approve', base: baseOf(latest), operation: { type: 'approve', preview },
  }));
  assert.deepEqual((await plans.load('owner', tripId)).trip, latest);
});
