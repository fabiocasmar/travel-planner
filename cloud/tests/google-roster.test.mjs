import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, test } from 'node:test';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { createEmulatorAccess } from '../access.mjs';
import { createGoogleRoster } from '../google-roster.mjs';

const projectId = process.env.GCLOUD_PROJECT;
assert.equal(projectId, 'demo-planner-test');
assert.match(process.env.FIRESTORE_EMULATOR_HOST, /^127\.0\.0\.1:\d+$/);
const app = initializeApp({ projectId }, 'google-roster');
const db = getFirestore(app);
after(() => deleteApp(app));

const address = name => [name, 'example.test'].join('@');
const ownerUid = 'original-owner';
const email = address('guest+trip');
const start = Date.UTC(2031, 1, 5);
const claims = (uid, email) => ({
  uid, email, email_verified: true, auth_time: start / 1000 + 1,
  firebase: { sign_in_provider: 'google.com', identities: { 'google.com': ['verified-id'] } },
});
const admin = code => Object.assign(new Error('Internal Auth detail'), { code });

async function fixture() {
  const tripId = randomUUID();
  const accounts = new Map([
    [address('owner'), { uid: ownerUid, email: address('owner') }],
    [address('pilot'), { uid: 'pilot', email: address('pilot'), providerData: [{ providerId: 'password' }] }],
    [address('disabled'), { uid: 'disabled', email: address('disabled'), disabled: true }],
  ]);
  const tokens = new Map([['owner', claims(ownerUid, address('owner'))]]);
  // Firebase Authentication is external. Use the actual trip adapter and
  // Firestore emulator for ownership, membership, transactions and grants.
  const auth = {
    async verifyIdToken(token) {
      if (!tokens.has(token)) throw admin('auth/invalid-id-token');
      return tokens.get(token);
    },
    async getUserByEmail(mail) {
      if (!accounts.has(mail)) throw admin('auth/user-not-found');
      return accounts.get(mail);
    },
    async createUser(record) {
      if (accounts.has(record.email)) throw admin('auth/email-already-exists');
      accounts.set(record.email, record);
      return record;
    },
  };
  const access = createEmulatorAccess({ app, verifyIdToken: auth.verifyIdToken });
  await access.createTrip('owner', tripId);
  const registry = db.doc('tripAccess/' + tripId);
  let clock = start + 100;
  const settings = { auth, db, access, ownerUid, tripId, now: () => clock };
  const roster = createGoogleRoster(settings);
  const request = (input, token = 'owner') => roster.extension({ token, tripId, input });
  const invite = (role = 'viewer', mail = email) => request({ action: 'invite', email: mail, role });
  const revoke = () => request({ action: 'revoke', email });
  return { ...roster, settings, registry, accounts, tokens, request, invite, revoke,
    advance: () => { clock += 10000; } };
}

test('only a verified Google identity with the pinned owner UID and matching trip can manage access', async () => {
  const f = await fixture();
  const owner = f.tokens.get('owner');
  assert.equal(await f.admit(owner), true);
  assert.equal(await f.isMember(ownerUid), true);
  const attempt = { action: 'invite', email, role: 'editor' };
  for (const firebase of [{ sign_in_provider: 'password' }, {}, { ...owner.firebase, tenant: 'tenant' },
    { ...owner.firebase, identities: {} }, { ...owner.firebase, identities: { 'google.com': [] } }]) {
    const wrong = { ...owner, firebase };
    f.tokens.set('other', wrong);
    assert.equal(await f.admit(wrong), false);
    await assert.rejects(f.request(attempt, 'other'), /access denied/);
  }
  await assert.rejects(f.extension({ input: attempt, token: 'owner', tripId: randomUUID() }));
  assert.equal(await f.admit({ ...owner, email_verified: false }), false);
  assert.equal(await f.admit({ ...owner, uid: 'different' }), false);
  assert.equal(await f.admit({ ...owner, uid: '../' }), false);
  const mismatch = createGoogleRoster({ ...f.settings, ownerUid: 'someone-else' });
  assert.equal(await mismatch.admit(owner), false);
  await assert.rejects(mismatch.extension({ token: 'owner', tripId: f.settings.tripId, input: attempt }));
  await f.registry.collection('members').doc(ownerUid).delete();
  assert.equal(await f.isMember(ownerUid), false);
  await assert.rejects(f.request(attempt));
  assert.ok(!f.accounts.has(email));
});

test('pending access requires the exact invited Google account and only exposes the owner-facing fields', async () => {
  const f = await fixture();
  const first = await f.invite('viewer', '  ' + email.toUpperCase() + ' ');
  const { version } = first.members[0];
  const permissions = { spending: false, reservations: false };
  const expected = status => ({ members: [{ email, role: 'viewer', status, permissions, version }] });
  assert.deepEqual(first, expected('pending'));
  const { uid } = f.accounts.get(email);
  assert.equal(await f.isMember(uid), false);
  assert.equal(await f.admit(claims('another', email)), false);
  assert.equal(await f.admit(claims(uid, address('guest'))), false);
  assert.equal(await f.admit({ ...claims(uid, email), email_verified: false }), false);
  assert.equal(await f.admit({ ...claims(uid, email), auth_time: start / 1000 }), false);
  assert.deepEqual(await f.request({ action: 'list' }), expected('pending'));
  const member = claims(uid, email);
  f.tokens.set('guest', member);
  assert.deepEqual(await Promise.all([f.admit(member), f.admit(member)]), [true, true]);
  assert.equal(await f.isMember(uid), true);
  assert.deepEqual(await f.invite(), expected('active'));
  assert.equal(await f.admit(claims(uid, address('changed'))), false);
  await assert.rejects(f.settings.access.withTrip('guest', f.settings.tripId, 'edit', () => {}));
  for (const input of [{ action: 'list' }, { action: 'invite', email, role: 'editor' }, { action: 'revoke', email }]) {
    await assert.rejects(f.request(input, 'guest'), /access denied/);
  }
  await f.registry.collection('members').doc(uid).delete();
  assert.equal(await f.admit(member), false);
  assert.equal(await f.isMember(uid), false);
});

test('revocation removes pending and active access, legacy invitations and chat grants only for that guest', async () => {
  const f = await fixture();
  const { tripId, access } = f.settings;
  await f.invite('editor');
  const { uid } = f.accounts.get(email);
  // An email-only provisioned account may report a password provider even
  // though the owner has never supplied or set a password.
  f.accounts.get(email).providerData = [{ providerId: 'password' }];
  const editor = claims(uid, email);
  f.tokens.set('editor', editor);
  assert.deepEqual(await f.revoke(), { members: [] });
  assert.equal(await f.admit(editor), false);
  await f.invite('editor');
  assert.equal(await f.admit(editor), true);
  const edit = () => access.withTrip('editor', tripId, 'edit', scope => scope.membershipVersion);
  const before = await edit();
  const offer = await access.issueInvitation('owner', tripId, { recipientUid: uid, role: 'editor' });
  const grants = db.collection('trips').doc(tripId).collection('assistantGrants');
  await grants.doc('mine').set({ ownerUid: uid });
  await grants.doc('other').set({ ownerUid });
  assert.deepEqual(await f.revoke(), { members: [] });
  assert.equal(await f.isMember(uid), false);
  assert.equal(await f.admit(editor), false);
  await assert.rejects(edit());
  await assert.rejects(access.redeemInvitation('editor', tripId, offer.code));
  assert.deepEqual((await grants.get()).docs.map(doc => doc.id), ['other']);
  assert.equal(await f.isMember(ownerUid), true);
  f.advance();
  await f.invite('editor');
  assert.equal(await f.isMember(uid), false);
  assert.equal(await f.admit(editor), false);
  const fresh = { ...editor, auth_time: editor.auth_time + 10 };
  f.tokens.set('editor', fresh);
  assert.equal(await f.admit(fresh), true);
  assert.equal(await f.admit(editor), false);
  assert.notEqual(await edit(), before);
});

test('the owner cannot accidentally invite a password account, assign ownership or select an arbitrary UID', async () => {
  const f = await fixture();
  for (const value of [null, 'x', 'guest @example', address('a b'), address('owner'), address('disabled'), address('pilot')]) {
    await assert.rejects(f.invite('editor', value));
  }
  await assert.rejects(f.invite('owner'));
  await assert.rejects(f.request({ action: 'invite', email, role: 'viewer', uid: 'fake' }));
  await assert.rejects(f.request({ action: 'revoke', email: address('owner') }));
  assert.deepEqual(await f.request({ action: 'list' }), { members: [] });
  await Promise.all([f.invite(), f.invite()]);
  await assert.rejects(f.invite('editor'));
  const { members } = await f.request({ action: 'list' });
  assert.deepEqual(members, [{ email, role: 'viewer', status: 'pending', version: members[0].version,
    permissions: { spending: false, reservations: false } }]);
});

test('legacy and new invitations default to the itinerary and update rights without changing identity', async () => {
  const f = await fixture();
  const { members: [pending] } = await f.invite('editor');
  const route = { spending: false, reservations: false };
  assert.deepEqual(pending.permissions, route);
  assert.equal(typeof pending.version, 'string');
  const { uid } = f.accounts.get(email);
  const account = claims(uid, email);
  f.tokens.set('guest', account);
  assert.ok(await f.admit(account));
  const read = () => f.settings.access.withTrip('guest', f.settings.tripId, 'read', s => ({
    role: s.role, version: s.membershipVersion, permissions: s.permissions,
  }));
  const first = await read();
  assert.deepEqual(first.permissions, route);
  const grants = f.registry.firestore.collection('trips').doc(f.settings.tripId).collection('assistantGrants');
  await grants.doc('active').set({ ownerUid: uid });
  const change = { action: 'update', email, role: 'editor', expectedVersion: pending.version,
    permissions: { spending: true, reservations: false, spendingVersion: 2 } };
  await assert.rejects(f.request(change, 'guest'), /denied/);
  for (const permissions of [{}, null, 'editor', { ...route, spending: 'true' }, { ...route, notes: true }]) {
    await assert.rejects(f.request({ ...change, permissions }));
  }
  const { members: [updated] } = await f.request(change);
  assert.notEqual(updated.version, pending.version);
  assert.ok(!(await grants.doc('active').get()).exists);
  assert.notEqual((await read()).version, first.version);
  assert.deepEqual((await read()).permissions, change.permissions);
  await assert.rejects(f.request(change), /changed/);
  await assert.rejects(f.invite('editor'), /changed/);
  const { members: [viewer] } = await f.request({ ...change, role: 'viewer', permissions: route, expectedVersion: updated.version });
  assert.equal(viewer.role, 'viewer');
  await assert.rejects(f.settings.access.withTrip('guest', f.settings.tripId, 'edit', () => {}), /denied/);
  assert.deepEqual((await read()).permissions, route);
  assert.ok(await f.isMember(uid));
  await f.revoke();
  await assert.rejects(f.request({ ...change, expectedVersion: viewer.version }), /changed/);
  assert.equal(await f.isMember(uid), false);
});

test('an old Google membership starts restricted and cannot acquire forged or inconsistent flags', async () => {
  const f = await fixture();
  const uid = randomUUID();
  const roster = f.registry.collection('googleGuests').doc(uid);
  const member = f.registry.collection('members').doc(uid);
  await roster.set({ email, role: 'editor', status: 'active', issuedAt: start });
  await member.set({ role: 'editor' });
  const account = claims(uid, email);
  assert.equal(await f.admit(account), true);
  const [legacy] = (await f.request({ action: 'list' })).members;
  assert.deepEqual(legacy.permissions, { spending: false, reservations: false });
  const permissions = { spending: false, reservations: true };
  const edit = { action: 'update', email, role: 'editor', expectedVersion: legacy.version, permissions };
  await f.request(edit);
  assert.equal(await f.isMember(uid), true);
  await member.update({ permissions: { spending: true, reservations: true, spendingVersion: 2 } });
  assert.equal(await f.isMember(uid), false);
  await member.update({ permissions: { spending: 1, reservations: true } });
  assert.equal(await f.admit(account), false);
});

test('pending permission changes survive acceptance and an unchanged update leaves the guest session active', async () => {
  const f = await fixture();
  const { members: [pending] } = await f.invite();
  const permissions = { spending: true, reservations: false, spendingVersion: 2 };
  const input = { action: 'update', email, role: 'viewer', expectedVersion: pending.version, permissions };
  const { members: [latest] } = await f.request(input);
  assert.notEqual(latest.version, pending.version);
  const { uid } = f.accounts.get(email);
  assert.ok(await f.admit(claims(uid, email)));
  const member = f.registry.collection('members').doc(uid);
  const before = await member.get();
  assert.deepEqual(before.get('permissions'), permissions);
  const { members: [same] } = await f.request({ ...input, expectedVersion: latest.version });
  assert.equal(same.version, latest.version);
  assert.ok(before.updateTime.isEqual((await member.get()).updateTime));
});

test('a malformed grant is unusable and the owner can still revoke it', async () => {
  const f = await fixture();
  await f.invite();
  const { uid } = f.accounts.get(email);
  await f.registry.collection('googleGuests').doc(uid).update({ permissions: { spending: 1 } });
  assert.equal(await f.admit(claims(uid, email)), false);
  assert.deepEqual(await f.revoke(), { members: [] });
});

test('the owner can repair divergent active memberships by reviewing and saving the same rights', async () => {
  const f = await fixture();
  const { access, tripId } = f.settings;
  const permissions = { spending: true, reservations: false, spendingVersion: 2 };
  const rights = { email, role: 'editor', permissions };
  const initial = await f.request({ action: 'invite', ...rights });
  const { uid } = f.accounts.get(email);
  const guest = claims(uid, email);
  f.tokens.set('editor', guest);
  assert.ok(await f.admit(guest));
  const member = f.registry.collection('members').doc(uid);
  const grant = db.collection('trips').doc(tripId).collection('assistantGrants').doc('existing');
  const save = row => f.request({ action: 'update', ...rights, expectedVersion: row.version });
  const offer = await access.issueInvitation('owner', tripId, { recipientUid: uid, role: 'viewer' });
  await access.redeemInvitation('editor', tripId, offer.code);
  let prior = initial.members[0];
  for (const change of [null, { permissions: { spending: true, reservations: true, spendingVersion: 2 } }, { permissions: null }]) {
    if (change) await member.update(change);
    await grant.set({ ownerUid: uid });
    assert.equal(await f.isMember(uid), false);
    const [row] = (await f.request({ action: 'list' })).members;
    assert.equal(row.blocked, true);
    assert.equal(row.role, 'editor');
    assert.deepEqual(row.permissions, permissions);
    await assert.rejects(save(prior), /changed/);
    assert.ok((await grant.get()).exists);
    const { members: [fixed] } = await save(row);
    assert.notEqual(fixed.version, row.version);
    assert.ok(!fixed.blocked);
    assert.equal(fixed.status, 'active');
    assert.deepEqual((await member.get()).data(), { role: 'editor', permissions, version: fixed.version });
    assert.ok(await f.isMember(uid));
    assert.equal((await grant.get()).exists, false);
    const healthy = await member.get();
    assert.deepEqual((await save(fixed)).members[0], fixed);
    assert.ok(healthy.updateTime.isEqual((await member.get()).updateTime));
    prior = fixed;
  }
});

test('a broken guest without an active membership must be removed and invited again', async () => {
  const f = await fixture();
  await f.invite();
  const { uid } = f.accounts.get(email);
  const member = f.registry.collection('members').doc(uid);
  const ensureBlocked = async () => {
    const [row] = (await f.request({ action: 'list' })).members;
    assert.equal(row.blocked, true);
    assert.equal(row.reinvite, true);
    await assert.rejects(f.request({ action: 'update', email, role: row.role,
      permissions: row.permissions, expectedVersion: row.version }), /changed/);
  };
  await member.set({ role: 'viewer' });
  await ensureBlocked();
  await member.delete();
  assert.ok(await f.admit(claims(uid, email)));
  await member.delete();
  await ensureBlocked();
  assert.equal((await member.get()).exists, false);
  assert.deepEqual(await f.revoke(), { members: [] });
});

test('first acceptance keeps a pending legacy invitation version while a real permission change invalidates it', async () => {
  const f = await fixture();
  const uid = randomUUID();
  await f.registry.collection('googleGuests').doc(uid).set({ email, role: 'editor', status: 'pending', issuedAt: start });
  const { members: [pending] } = await f.request({ action: 'list' });
  assert.equal(await f.admit(claims(uid, email)), true);
  const { members: [active] } = await f.request({ action: 'list' });
  assert.equal(active.status, 'active');
  assert.equal(active.version, pending.version);
  const edit = { action: 'update', email, role: 'editor', expectedVersion: pending.version,
    permissions: { spending: true, reservations: false, spendingVersion: 2 } };
  const { members: [changed] } = await f.request(edit);
  assert.notEqual(changed.version, pending.version);
  assert.deepEqual(changed.permissions, edit.permissions);
  await assert.rejects(f.request(edit), /changed/);
});

for (const status of ['pending', 'active']) {
  test('a previous spending grant needs owner review before sharing splits · ' + status, async () => {
    const f = await fixture();
    await f.invite('editor');
    const { uid } = f.accounts.get(email);
    const account = claims(uid, email);
    f.tokens.set('guest', account);
    const permissions = { spending: true, reservations: true };
    const entry = f.registry.collection('googleGuests').doc(uid);
    const member = f.registry.collection('members').doc(uid);
    await entry.update({ status, permissions });
    if (status === 'active') await member.set({ role: 'editor', permissions });
    const read = () => f.settings.access.withTrip('guest', f.settings.tripId, 'read', scope => scope.permissions);
    assert.ok(await f.admit(account));
    assert.deepEqual(await read(), { spending: false, reservations: true });
    const { members: [row] } = await f.request({ action: 'list' });
    assert.equal(row.reviewSpending, true);
    assert.equal(row.permissions.spending, false);
    const edit = { action: 'update', role: 'editor', email, expectedVersion: row.version };
    await assert.rejects(f.request({ ...edit, permissions }));
    const approved = { ...permissions, spendingVersion: 2 };
    const { members: [after] } = await f.request({ ...edit, permissions: approved });
    assert.equal(after.reviewSpending, undefined);
    assert.deepEqual(await read(), approved);
    await assert.rejects(f.request({ ...edit, permissions: approved }), /changed/);
  });
}
