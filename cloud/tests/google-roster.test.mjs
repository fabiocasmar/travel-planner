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
  const expected = status => ({ members: [{ email, role: 'viewer', status }] });
  assert.deepEqual(await f.invite('viewer', '  ' + email.toUpperCase() + ' '), expected('pending'));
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
  assert.deepEqual(await f.request({ action: 'list' }), { members: [{ email, role: 'viewer', status: 'pending' }] });
});
