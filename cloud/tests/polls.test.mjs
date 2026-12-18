import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { createEmulatorAccess } from '../access.mjs';
import { createCloudTrips } from '../plans.mjs';
import { createWorkspace } from '../workspace.mjs';
import { createTrip, addExpense, addVisit, updateTrip, toBackup } from '../../src/domain/trips.mjs';
import { digest } from '../records.mjs';

const projectId = process.env.GCLOUD_PROJECT;
assert.equal(projectId, 'demo-planner-test');
assert.match(process.env.FIRESTORE_EMULATOR_HOST, /^127\.0\.0\.1:\d+$/);
const app = initializeApp({ projectId }, 'polls-test');
const db = getFirestore(app);
after(() => deleteApp(app));
const access = createEmulatorAccess({ app, verifyIdToken: async uid =>
  ({ uid, email_verified: true, firebase: { sign_in_provider: 'google.com' } }) });
const plans = createCloudTrips(access);
const opening = (trip, kind = 'activity', previous = null) => ({
  op: 'open', kind, previous, key: crypto.randomUUID(), confirmed: true, expectedRevision: trip.revision,
  labels: ['Harbor', 'Gallery', 'Park'],
});

async function fixture() {
  const ownerUid = crypto.randomUUID();
  const { trip: pilot } = await plans.migrate(ownerUid, createTrip({ title: 'Pilot' }));
  const workspace = createWorkspace({ access, db, ownerUid, tripId: pilot.tripId });
  const api = (input, uid = ownerUid, token = uid) => workspace.dispatch({ uid, token }, input);
  const draft = createTrip({ title: 'Outing', currency: 'EUR', startDate: '2034-06-15', endDate: '2034-06-16',
    participants: ['Private person'], planning: { stage: 'Planning', archived: false, timeWindow: '', notes: 'Private notes' } });
  const stop = addVisit(draft, draft.days[0].dayId, { name: 'Station', note: 'Private stop' });
  const source = addExpense(stop, draft.days[0].dayId, { description: 'Private charge', amountMinor: 1254 });
  const { trip } = await api({ action: 'save', trip: source, expectedRevision: null });
  const { tripId } = trip;
  const poll = input => api({ action: 'poll', tripId, input });
  const load = async () => (await api({ action: 'load', tripId })).trip;
  const invite = async (actor, role) => {
    const { code } = await access.issueInvitation(ownerUid, tripId, { recipientUid: actor, role });
    await access.redeemInvitation(actor, tripId, code);
    const scope = await access.withTrip(actor, tripId, 'read', context =>
      digest([actor, tripId, context.membershipVersion]));
    return async input => {
      const { groupPoll } = await import('../polls.mjs');
      return groupPoll(access, { token: actor, tripId, scope }, input);
    };
  };
  return { ownerUid, api, trip, tripId, poll, load, invite };
}

test('the owner opens one group poll with explicit public options and no itinerary mutation', async () => {
  const { api, ownerUid, tripId, trip, poll, load } = await fixture();
  assert.deepEqual(await poll({ op: 'load' }), { poll: null, tripRevision: trip.revision });
  const input = opening(trip);
  for (const patch of [
    { confirmed: false }, { kind: 'private' }, { traveler: 'owner' }, { labels: [] }, { labels: ['One'] },
    { labels: ['Bay', '  BAY  '] }, { labels: ['Café', 'Cafe\u0301'] }, { labels: ['Bay', ' '] },
    { labels: ['Bay', 'x'.repeat(81)] }, { labels: Array.from({ length: 9 }, (_, i) => 'Stop ' + i) },
    { labels: ['Safe', ['person', 'example.invalid'].join('@')] }, { labels: ['Safe', 'https://example.invalid'] },
    { labels: ['Safe', { name: 'Hidden', private: true }] }, { labels: ['Safe', 'Booking code: ' + ['AC', '12345'].join('')] },
    { labels: ['Safe', 'A\nB'] }, { labels: ['Safe', 'A\u202eB'] }, { options: { shortlist: 'hidden' } },
  ]) await assert.rejects(poll({ ...input, ...patch }), TypeError);
  await assert.rejects(api({ action: 'poll', tripId, input }, ownerUid, 'wrong'), /denied/);
  await assert.rejects(poll({ ...input, expectedRevision: trip.revision + 1 }), /changed/);
  const [first, second] = await Promise.all([poll(input), poll(input)]);
  assert.deepEqual(first, second);
  assert.equal(first.poll.kind, 'activity');
  assert.deepEqual(first.poll.labels, input.labels);
  assert.deepEqual(first.poll.counts, [0, 0, 0]);
  assert.deepEqual(first.poll.leaders, []);
  await assert.rejects(poll({ ...input, key: crypto.randomUUID() }), /changed/);
  await assert.rejects(poll({ ...input, labels: ['New', 'Other'] }), /changed/);
  assert.deepEqual(await load(), trip);
  assert.doesNotMatch(JSON.stringify(toBackup(await load())), /Gallery|Park|poll/i);
  assert.doesNotMatch(JSON.stringify((await db.doc('trips/' + tripId).get()).data()), /Gallery|Park|poll/i);
});

test('one editable anonymous vote per current member survives replay and ignores revoked or reissued membership', async () => {
  const { trip, tripId, ownerUid, poll, invite } = await fixture();
  const { poll: { id } } = await poll(opening(trip));
  const read = { op: 'load' };
  const viewer = await invite('reader', 'viewer');
  const editor = await invite('writer', 'editor');
  const ballot = { op: 'vote', id, choice: 1, version: 0 };
  for (const forbidden of [opening(trip), { op: 'close', id }, { op: 'preview', id },
    { op: 'apply', id }]) await assert.rejects(viewer(forbidden));
  for (const patch of [{ choice: 9 }, { choice: -1 }, { choice: '1' }, { uid: ownerUid },
    { role: 'owner' }, { version: -1 }, { choice: null }]) await assert.rejects(viewer({ ...ballot, ...patch }));
  const [one, two] = await Promise.all([viewer(ballot), viewer(ballot)]);
  assert.deepEqual(one, two);
  assert.equal(one.poll.mine, 1);
  assert.equal(one.poll.version, 1);
  assert.deepEqual(one.poll.counts, [0, 1, 0]);
  const other = (await editor(read)).poll;
  assert.equal(other.mine, null);
  assert.equal(other.version, 0);
  assert.doesNotMatch(JSON.stringify(other), /writer|reader|Private|1254|account|member|voter|sender|ballot|token|email/i);
  await assert.rejects(viewer({ ...ballot, choice: 0 }), /changed/);
  const edited = await viewer({ ...ballot, choice: 2, version: 1 });
  assert.deepEqual(edited.poll.counts, [0, 0, 1]);
  await assert.rejects(viewer(ballot), /changed/);
  await editor(ballot);
  const tie = await poll(read);
  assert.deepEqual(tie.poll.leaders, [1, 2]);
  const raw = (await db.doc('tripAccess/' + tripId).get()).get('groupPoll');
  assert.ok(!raw.includes(ownerUid));
  assert.doesNotMatch(raw, /reader|writer|Private|@/);
  await access.revoke(ownerUid, tripId, 'reader');
  await assert.rejects(viewer(read), /denied/);
  assert.deepEqual((await poll(read)).poll.counts, [0, 1, 0]);
  const renewed = await invite('reader', 'viewer');
  await assert.rejects(viewer(ballot), /denied/);
  assert.equal((await renewed(read)).poll.mine, null);
  const { poll: closed } = await poll({ op: 'close', id });
  assert.deepEqual(closed.counts, [0, 1, 0]);
  assert.equal(closed.status, 'closed');
  await access.revoke(ownerUid, tripId, 'writer');
  assert.deepEqual((await poll(read)).poll.counts, closed.counts);
  assert.ok(!(await db.doc('tripAccess/' + tripId).get()).get('groupPoll').includes('ballots'));
});

test('empty and tied results need a new poll and a late vote cannot change the frozen outcome', async () => {
  const { poll, trip, invite, load } = await fixture();
  const { poll: empty } = await poll(opening(trip));
  const preview = id => poll({ op: 'preview', id, expectedRevision: trip.revision, dayId: trip.days[0].dayId });
  await assert.rejects(preview(empty.id));
  const finish = id => poll({ op: 'close', id });
  const closed = await finish(empty.id);
  assert.deepEqual(await finish(empty.id), closed);
  assert.deepEqual(closed.poll.leaders, []);
  await assert.rejects(preview(empty.id));
  const { poll: { id } } = await poll(opening(trip, 'activity', empty.id));
  const member = await invite('voter', 'editor');
  const ballot = { op: 'vote', id, choice: 0, version: 0 };
  await member(ballot);
  await poll({ ...ballot, choice: 1 });
  const tied = await finish(id);
  assert.deepEqual(tied.poll.leaders, [0, 1]);
  await assert.rejects(preview(id));
  await assert.rejects(member({ ...ballot, choice: 1, version: 1 }), /changed/);
  const { poll: next } = await poll(opening(trip, 'activity', id));
  await assert.rejects(member(ballot), /changed/);
  await assert.rejects(finish(id), /changed/);
  const race = await Promise.allSettled([member({ ...ballot, id: next.id }), finish(next.id)]);
  assert.equal(race[1].status, 'fulfilled');
  assert.deepEqual(race[1].value.poll.counts, [race[0].status === 'fulfilled' ? 1 : 0, 0, 0]);
  assert.deepEqual((await poll({ op: 'load' })).poll, race[1].value.poll);
  assert.deepEqual(await load(), trip);
});

for (const kind of ['destination', 'accommodation', 'activity']) {
  test('applying a group poll for ' + kind + ' requires an exact current owner review and preserves records after replay', async () => {
    const { poll, api, trip, tripId, load, invite } = await fixture();
    const { poll: { id } } = await poll(opening(trip, kind));
    const editor = await invite('writer', 'editor');
    await editor({ op: 'vote', id, choice: 1, version: 0 });
    await poll({ op: 'close', id });
    const target = { id, dayId: kind === 'destination' ? null : trip.days[1].dayId, expectedRevision: trip.revision };
    const review = await poll({ op: 'preview', ...target });
    assert.equal(review.label, 'Gallery');
    assert.equal(review.kind, kind);
    assert.deepEqual(await load(), trip);
    await assert.rejects(editor({ op: 'preview', ...target }), /denied/);
    const input = { op: 'apply', ...target, review: review.review, key: crypto.randomUUID(), confirmed: true };
    await assert.rejects(editor(input), /denied/);
    for (const patch of [{ confirmed: false }, { review: 'forged' }, { dayId: trip.days[0].dayId }, { id: 'stale' }, { labels: [] }]) {
      await assert.rejects(poll({ ...input, ...patch }));
    }
    const next = (await api({ action: 'save', trip: updateTrip(trip, { title: 'Changed' }), expectedRevision: trip.revision })).trip;
    await assert.rejects(poll(input), /changed/);
    await assert.rejects(poll({ ...input, expectedRevision: next.revision }), /changed/);
    const fresh = await poll({ op: 'preview', ...target, expectedRevision: next.revision });
    const approved = { ...input, review: fresh.review, expectedRevision: next.revision };
    const outcomes = await Promise.all([poll(approved), poll(approved)]);
    assert.deepEqual(outcomes.map(row => row.replayed).sort(), [false, true]);
    const saved = await load();
    assert.equal(saved.revision, next.revision + 1);
    assert.deepEqual(saved.expenses, next.expenses);
    assert.deepEqual(saved.days[0], next.days[0]);
    assert.deepEqual(saved.participants, next.participants);
    assert.deepEqual(saved.planning, next.planning);
    if (kind === 'destination') assert.deepEqual(saved.destinations, ['Gallery']);
    else {
      assert.deepEqual(saved.days[1].visits.map(row => row.name), ['Gallery']);
      assert.equal(saved.days[1].visits[0].estimateMinor, null);
      assert.ok(!saved.reservations);
      const versions = await api({ action: 'itineraries', tripId });
      assert.deepEqual(versions.versions.map(entry => entry.revision), [next.revision]);
    }
    const history = await api({ action: 'history', tripId, input: { topic: 'itinerary', before: null } });
    assert.deepEqual(history.entries.map(entry => entry.revision), [saved.revision, next.revision, trip.revision]);
    assert.doesNotMatch(JSON.stringify(history), /Gallery|Harbor|Park|writer|ballot/);
    if (kind === 'destination') {
      const all = await api({ action: 'history', tripId, input: { topic: 'all', before: null } });
      assert.deepEqual(all.entries[0].changes, [{ item: 'trip', operation: 'edited' }]);
    }
    assert.equal((await poll({ op: 'load' })).poll.status, 'applied');
    await assert.rejects(poll({ ...approved, key: crypto.randomUUID() }), /changed/);
    await assert.rejects(poll({ ...approved, review: 'forged' }), /changed/);
    await poll(opening(saved, 'destination', id));
    assert.equal((await poll(approved)).replayed, true);
    assert.deepEqual(await load(), saved);
  });
}

test('poll IDs cannot cross trips or return through deleted trips, restored backups or Trash', async () => {
  const { api, poll, trip, tripId, load } = await fixture();
  const other = (await api({ action: 'save', trip: createTrip({ title: 'Other' }), expectedRevision: null })).trip;
  const otherPoll = input => api({ action: 'poll', tripId: other.tripId, input });
  const first = opening(trip), { poll: { id } } = await poll(first);
  await otherPoll(opening(other));
  const vote = { op: 'vote', id, version: 0, choice: 0 };
  await assert.rejects(otherPoll(vote), /changed/);
  await assert.rejects(otherPoll({ op: 'close', id }), /changed/);
  await poll(vote);
  await api({ action: 'delete', tripId, expectedRevision: trip.revision });
  assert.equal((await db.doc('tripAccess/' + tripId).get()).exists, false);
  await assert.rejects(poll({ op: 'load' }), /denied/);
  const { entries: [row] } = await api({ action: 'trash' });
  await api({ action: 'restoreTrash', trashId: row.trashId });
  assert.deepEqual(await poll({ op: 'load' }), { poll: null, tripRevision: (await load()).revision });
  await assert.rejects(poll(first), /changed/);
  await assert.rejects(poll(vote), /changed/);
  assert.ok((await load()).revision > trip.revision);
  assert.deepEqual((await otherPoll({ op: 'load' })).poll.counts, [0, 0, 0]);
});

test('a winning activity on a dayless idea adds one flexible day and a duplicate destination cannot be applied', async () => {
  const { api } = await fixture();
  const draft = createTrip({ title: 'Idea', destinations: ['Harbor'] });
  const { trip } = await api({ action: 'save', trip: draft, expectedRevision: null });
  const send = input => api({ action: 'poll', tripId: trip.tripId, input });
  const choose = async (kind, previous) => {
    const { poll: { id } } = await send(opening(trip, kind, previous));
    await send({ op: 'vote', id, version: 0, choice: 0 });
    await send({ op: 'close', id });
    return { id, dayId: null, expectedRevision: trip.revision };
  };
  const existing = await choose('destination');
  assert.deepEqual(await send({ op: 'preview', ...existing }), { label: 'Harbor', kind: 'destination', existing: true });
  await assert.rejects(send({ op: 'apply', ...existing, confirmed: true, review: 'invented', key: 'once' }), /changed/);
  const target = await choose('activity', existing.id);
  const preview = await send({ op: 'preview', ...target });
  assert.equal(preview.day, 1);
  await send({ op: 'apply', ...target, review: preview.review, key: 'once', confirmed: true });
  const { trip: saved } = await api({ action: 'load', tripId: trip.tripId });
  assert.equal(saved.days.length, 1);
  assert.equal(saved.days[0].visits[0].name, 'Harbor');
  assert.equal(saved.startDate, '');
});

test('poll storage rejects tampering and fails closed without exposing option details or blocking deletion', async () => {
  const { poll, trip, tripId, api } = await fixture();
  const { poll: { id } } = await poll(opening(trip));
  const privateRow = db.doc('tripAccess/' + tripId);
  const raw = JSON.parse((await privateRow.get()).get('groupPoll'));
  for (const encoded of ['not json', 'x'.repeat(12289), JSON.stringify({ ...raw, voter: 'unlisted' }),
    JSON.stringify({ ...raw, labels: ['Good', { note: 'Hidden' }] }),
    JSON.stringify({ ...raw, ballots: { secret: [0, 1] } })]) {
    await privateRow.update({ groupPoll: encoded });
    await assert.rejects(poll({ op: 'load' }));
    await assert.rejects(poll({ op: 'close', id }));
  }
  await api({ action: 'delete', tripId, expectedRevision: trip.revision });
  assert.equal((await privateRow.get()).exists, false);
});

test('an owner close waits for an earlier shared vote through the same wrapped access adapter', async () => {
  const { ownerUid, tripId, trip, poll, invite } = await fixture();
  const { poll: { id } } = await poll(opening(trip));
  await invite('reader', 'viewer');
  const scope = await access.withTrip('reader', tripId, 'read', context =>
    digest(['reader', tripId, context.membershipVersion]));
  const { groupPoll } = await import('../polls.mjs');
  const entered = Promise.withResolvers(), resume = Promise.withResolvers();
  const calls = [];
  const owner = { ...access, async withTrip(...args) {
    calls.push(args[2]);
    if (args[2] === 'vote') {
      entered.resolve();
      await resume.promise;
    }
    return access.withTrip(...args);
  } };
  const shared = { ...owner, delegated: null };
  const vote = groupPoll(shared, { token: 'reader', tripId, scope }, { op: 'vote', id, version: 0, choice: 2 });
  await entered.promise;
  const close = groupPoll(owner, { token: ownerUid, tripId, ownerUid }, { op: 'close', id });
  await new Promise(resolve => setImmediate(resolve));
  const early = calls.slice();
  resume.resolve();
  const results = await Promise.allSettled([vote, close]);
  assert.deepEqual(early, ['vote']);
  assert.deepEqual(calls, ['vote', 'owner']);
  assert.deepEqual(results.map(item => item.status), ['fulfilled', 'fulfilled']);
  assert.deepEqual(results[1].value.poll.counts, [0, 0, 1]);
});

test('downgrading an editor keeps one vote, invalidates the old scope and never grants legacy spending access', async () => {
  const { tripId, trip, poll, invite } = await fixture();
  const { poll: { id } } = await poll(opening(trip));
  const { groupPoll } = await import('../polls.mjs');
  const member = db.doc('tripAccess/' + tripId + '/members/writer');
  const user = async () => {
    const scope = await access.withTrip('writer', tripId, 'read', context =>
      digest(['writer', tripId, context.membershipVersion]));
    return input => groupPoll(access, { token: 'writer', tripId, scope }, input);
  };
  const read = { op: 'load' };
  await invite('writer', 'editor');
  const spending = { spending: true, reservations: false };
  await member.update({ permissions: { ...spending, spendingVersion: 2 } });
  const editor = await user();
  assert.equal((await plans.load('writer', tripId)).trip.expenses.length, 1);
  await editor({ op: 'vote', id, choice: 0, version: 0 });
  await member.update({ role: 'viewer', permissions: spending });
  await assert.rejects(editor(read), /denied/);
  await assert.rejects(editor({ op: 'vote', id, choice: 1, version: 1 }), /denied/);
  const viewer = await user();
  const limited = await plans.load('writer', tripId);
  assert.equal(limited.role, 'viewer');
  assert.equal(limited.trip.expenses, undefined);
  const visible = (await viewer(read)).poll;
  assert.equal(visible.mine, 0);
  assert.equal(visible.version, 1);
  assert.deepEqual(visible.counts, [1, 0, 0]);
  assert.doesNotMatch(JSON.stringify(visible), /writer|1254|Private/);
  await assert.rejects(viewer({ op: 'close', id }), /denied/);
  await viewer({ op: 'vote', id, choice: 1, version: 1 });
  await member.update({ permissions: { spending: false, reservations: false } });
  await assert.rejects(viewer(read), /denied/);
  assert.equal((await (await user())(read)).poll.mine, 1);
  assert.deepEqual((await poll({ op: 'close', id })).poll.counts, [0, 1, 0]);
});

test('only a confirmed owner can replace an unreadable poll without overwriting a concurrent decision', async () => {
  const { poll, trip, tripId, invite, load } = await fixture();
  const guest = await invite('guest', 'editor');
  const row = db.doc('tripAccess/' + tripId);
  const original = opening(trip);
  const replace = { ...original, replaceInvalid: true };
  await assert.rejects(poll(replace));
  const { poll: { id } } = await poll(original);
  const raw = JSON.parse((await row.get()).get('groupPoll'));
  for (const damaged of ['not json', JSON.stringify({ ...raw, kind: 'unsupported' }),
    JSON.stringify({ ...raw, labels: ['First', ['person', 'example.invalid'].join('@')] })]) {
    await row.update({ groupPoll: damaged });
    const repair = { ...replace, key: crypto.randomUUID() };
    await assert.rejects(guest(repair), /denied/);
    for (const input of [original, { op: 'load' }, { op: 'close', id }, { op: 'vote', id, choice: 0, version: 0 },
      { ...repair, confirmed: false }, { ...repair, expectedRevision: trip.revision + 1 },
      { ...repair, previous: id }, { ...repair, labels: ['Same', 'same'] }, { ...repair, replaceInvalid: 'yes' }]) {
      await assert.rejects(poll(input));
    }
    assert.equal((await row.get()).get('groupPoll'), damaged);
    const opened = await poll(repair);
    assert.deepEqual(opened.poll.counts, [0, 0, 0]);
    assert.deepEqual(opened.poll.labels, original.labels);
    await poll({ op: 'vote', id: opened.poll.id, choice: 2, version: 0 });
    const retry = await poll(repair);
    assert.equal(retry.poll.id, opened.poll.id);
    assert.deepEqual(retry.poll.counts, [0, 0, 1]);
    await assert.rejects(poll({ ...repair, key: crypto.randomUUID() }), /changed/);
    await poll({ op: 'close', id: opened.poll.id });
    await assert.rejects(poll({ ...repair, key: crypto.randomUUID(), previous: opened.poll.id }), /changed/);
    assert.equal((await poll({ op: 'load' })).poll.status, 'closed');
    assert.deepEqual(await load(), trip);
  }
});

test('an accommodation vote retains a public hotel prefix through review and replay', async () => {
  const { poll, trip, load, invite } = await fixture();
  const labels = ['Hotel: Marina', 'Hostel: Garden'];
  const { poll: { id } } = await poll({ ...opening(trip, 'accommodation'), labels });
  const guest = await invite('writer', 'editor');
  assert.deepEqual((await guest({ op: 'load' })).poll.labels, labels);
  await guest({ op: 'vote', id, choice: 1, version: 0 });
  await poll({ op: 'close', id });
  const target = { id, dayId: trip.days[1].dayId, expectedRevision: trip.revision };
  const review = await poll({ op: 'preview', ...target });
  assert.equal(review.label, labels[1]);
  const input = { op: 'apply', ...target, review: review.review, key: crypto.randomUUID(), confirmed: true };
  await poll(input);
  await poll(input);
  assert.deepEqual((await load()).days[1].visits.map(stop => stop.name), [labels[1]]);
});
