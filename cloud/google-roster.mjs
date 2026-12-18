// Authentication records alone never grant access. The owner invites a
// specific email and Firebase UID. Only a fresh Google sign-in activates it.
import { randomUUID } from 'node:crypto';
import { FieldValue } from 'firebase-admin/firestore';
import { recordAccess } from './activity.mjs';
import { guestPermissions, readGuestPermissions } from './access.mjs';
import { digest } from './records.mjs';
import { previewGuest, travelerChoices } from './plans.mjs';
import { requireFields, validateId } from '../src/domain/validation.mjs';

const uidOK = uid => typeof uid === 'string' && /^[\w-]{1,128}$/.test(uid) && !/^__.*__$/.test(uid);
const guestRole = role => role === 'viewer' || role === 'editor';

function samePermissions(a, b) {
  return Boolean(a && b && a.spending === b.spending && a.reservations === b.reservations);
}

function recordPermissions(doc) {
  try { return readGuestPermissions(doc.get('permissions')); }
  catch (error) {
    if (!(error instanceof TypeError)) throw error;
    return null;
  }
}

function matches(member, role, permissions) {
  return member.get('role') === role && samePermissions(permissions, recordPermissions(member));
}

function changedAt(doc) {
  return doc.exists ? doc.updateTime.seconds + ':' + doc.updateTime.nanoseconds : null;
}

function invitationRow(doc, member) {
  const { email, role, status, issuedAt } = doc.data();
  const permissions = recordPermissions(doc);
  const reinvite = !Number.isSafeInteger(issuedAt)
    || (status === 'pending' ? member.exists : !guestRole(member.get('role')));
  const blocked = reinvite || !permissions || (status === 'active' && !matches(member, role, permissions));
  // A stale form must not silently reverse a later operator change. Repair
  // requires the owner to have reviewed this exact pair of stored records.
  const version = blocked ? digest([changedAt(doc), changedAt(member)]) : doc.get('version') ?? changedAt(doc);
  const reviewSpending = !blocked && doc.get('permissions')?.spending === true && !permissions.spending;
  return { email, role, status, permissions, version, ...(reviewSpending && { reviewSpending }),
    ...(blocked && { blocked }), ...(reinvite && { reinvite }) };
}

function check(valid) {
  if (!valid) throw new Error('Trip access denied.');
}

// Normalize case and surrounding whitespace only. Never conflate aliases.
function normalize(value) {
  if (typeof value !== 'string' || value.length > 254) return null;
  const email = value.trim().toLowerCase();
  const [local, domain, extra] = email.split('@');
  if (!local || local.length > 64 || !domain?.includes('.') || extra !== undefined
      || !local.split('.').every(part => /^[\w!#$%&'*+/=?^`{|}~-]+$/.test(part))
      || !domain.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return null;
  return email;
}

function verified(claims) {
  const provider = claims?.firebase;
  const ids = provider?.identities?.['google.com'];
  return uidOK(claims?.uid) && claims.email_verified === true && normalize(claims.email)
    && provider?.sign_in_provider === 'google.com' && !Object.hasOwn(provider, 'tenant')
    && Array.isArray(ids) && ids.length === 1 && typeof ids[0] === 'string' && ids[0].length > 0;
}

async function provision(auth, email) {
  try {
    return await auth.getUserByEmail(email);
  } catch (error) {
    if (error.code !== 'auth/user-not-found') throw error;
  }
  try {
    return await auth.createUser({ uid: 'google-' + randomUUID(), email });
  } catch (error) {
    // Concurrent invitations can race to provision the same address.
    if (error.code !== 'auth/email-already-exists') throw error;
    return auth.getUserByEmail(email);
  }
}

// The editor can reuse IDs by position. If one of two identical entries
// disappears, even a surviving ID at the same position may now represent
// a different person. Use labels only to invalidate ambiguous links, never
// to select or reassign the account. Payment identities remain untouched.
export function changedLinkTargets(before, after) {
  const label = person => person.name.trim().normalize().toLowerCase();
  const changed = new Set();
  for (let i = 0; i < Math.max(before.length, after.length); i++) {
    const old = before[i], next = after[i];
    if (old && next && old.id === next.id && old.name === next.name) continue;
    if (old) changed.add(label(old));
    if (next) changed.add(label(next));
  }
  return new Set(before.filter(person => changed.has(label(person))).map(person => person.id));
}

export async function clearChangedLinks({ tx, db, trip }, before, after) {
  const removed = changedLinkTargets(before, after);
  if (!removed.size) return 0;
  const entries = await tx.get(db.collection('tripAccess').doc(trip.id).collection('googleGuests'));
  const linked = entries.docs.filter(row => removed.has(row.get('participantId')));
  for (const row of linked) tx.update(row.ref, { participantId: null, version: randomUUID() });
  return linked.length;
}

export function createGoogleRoster({ auth, db, access, ownerUid, tripId, now = Date.now }) {
  validateId(tripId);
  check(uidOK(ownerUid));
  const marker = db.collection('trips').doc(tripId);
  const registry = db.collection('tripAccess').doc(tripId);
  const roster = registry.collection('googleGuests');
  const members = registry.collection('members');
  const invitations = registry.collection('invitations');
  // This private lookup is a hint for discovery. Authorization still reads
  // the trip, the owner's registry and this user's membership on each use.
  const discovery = uid => db.collection('plannerGuests').doc(uid).collection('trips').doc(tripId);

  async function authorize(uid, claims) {
    if (!uidOK(uid)) return false;
    return db.runTransaction(async tx => {
      const [trip, root, member, entry] = await tx.getAll(marker, registry, members.doc(uid), roster.doc(uid));
      if (trip.get('tripId') !== tripId || root.get('ownerUid') !== ownerUid) return false;
      if (uid === ownerUid) return member.get('role') === 'owner';
      const guest = entry.data();
      if (!guestRole(guest?.role) || !Number.isSafeInteger(guest.issuedAt)) return false;
      if (claims && (guest.email !== normalize(claims.email) || !Number.isSafeInteger(claims.auth_time)
          || claims.auth_time * 1000 < guest.issuedAt)) return false;
      const permissions = recordPermissions(entry);
      if (!permissions) return false;
      if (guest.status === 'active') return matches(member, guest.role, permissions);
      if (!claims || guest.status !== 'pending' || member.exists) return false;
      tx.create(member.ref, { role: guest.role, permissions });
      // Acceptance alone does not invalidate rights the owner has just
      // reviewed. Preserve the same version even on legacy invitations.
      tx.update(entry.ref, { status: 'active', version: guest.version ?? changedAt(entry) });
      recordAccess({ db, tx, trip: marker, role: guest.role, now, activity: root.get('activity') }, 'joined');
      return true;
    }, { readOnly: !claims });
  }

  async function extension({ token, tripId: requested, input }) {
    check(requested === tripId);
    let claims;
    try { claims = await auth.verifyIdToken(token, true); } catch { check(false); }
    check(verified(claims) && claims.uid === ownerUid);
    const owner = work => access.withTrip(token, tripId, 'owner', scope => {
      check(scope.uid === ownerUid);
      return work(scope);
    });
    const { action, role } = input ?? {};
    check(['invite', 'revoke', 'list', 'preview', 'update', 'link'].includes(action));
    const fields = {
      list: [], revoke: ['email'],
      preview: ['role', 'permissions', ...(Object.hasOwn(input, 'email') ? ['email', 'expectedVersion'] : [])],
      invite: ['email', 'role', ...(Object.hasOwn(input, 'permissions') ? ['permissions'] : [])],
      update: ['email', 'role', 'permissions', 'expectedVersion'],
      link: ['email', 'participantId', 'expectedVersion', 'expectedRosterVersion'],
    };
    requireFields(input, ['action', ...fields[action]]);
    const permissions = guestPermissions(input.permissions);
    if (fields[action].includes('role') && !guestRole(role)) throw new TypeError('Invalid role.');
    if (action === 'preview' && !Object.hasOwn(input, 'email')) return owner(scope => previewGuest(scope, role, permissions));
    const email = normalize(input.email);
    if (action !== 'list' && (!email || email === normalize(claims.email))) throw new TypeError('Invalid invitation.');
    let uid;
    if (action === 'invite') {
      // Auth provisioning is an external operation. Check ownership first,
      // keep it outside Firestore retries, then recheck before committing.
      await owner(() => true);
      const account = await provision(auth, email);
      uid = account.uid;
      check(uidOK(uid) && uid !== ownerUid && !account.disabled && !account.tenantId
        && normalize(account.email) === email);
      // Our own email-only placeholder can have the password provider in
      // the Auth directory. A password token still cannot pass admit().
      const provisioned = /^google-[\da-f-]{36}$/.test(uid);
      check((account.providerData ?? []).every(({ providerId }) =>
        providerId === 'google.com' || (provisioned && providerId === 'password')));
    }
    return owner(async scope => {
      const { tx, trip } = scope;
      const entries = (await tx.get(roster)).docs;
      if (action === 'preview') {
        const entry = entries.find(row => row.get('email') === email);
        if (!entry) throw new Error('Invitation changed.');
        const member = await tx.get(members.doc(entry.id));
        if (invitationRow(entry, member).version !== input.expectedVersion) throw new Error('Invitation changed.');
        return previewGuest(scope, role, permissions, entry.get('participantId'));
      }
      // The access-only pilot can have a membership before plan migration.
      const plan = (await tx.get(trip.collection('parts').doc('core'))).get('trip');
      const core = plan?.tripId === tripId && Array.isArray(plan.participants) ? plan : null;
      const travelers = core ? travelerChoices(core.participants) : [];
      // Check the ordered choices, independently of itinerary and budget
      // changes. Use the stored names before hiding contact-like labels.
      const rosterVersion = core && digest([tripId, core.participants.map(({ id, name }) => [id, name])]);
      const participant = id => travelers.some(person => person.id === id) ? id : null;
      const result = () => ({ members: rows.sort((a, b) => a.email.localeCompare(b.email)),
        ...(core && { travelers, rosterVersion }) });
      // The invitation and the live membership can change independently.
      // Read only the invited accounts, before enqueuing any writes.
      const memberships = entries.length ? await tx.getAll(...entries.map(doc => members.doc(doc.id)),
        { fieldMask: ['role', 'permissions', 'offlineOrigin'] }) : [];
      const rows = entries.map((doc, index) => {
        const { email, role, status } = doc.data();
        check(doc.id !== ownerUid && uidOK(doc.id) && guestRole(role)
          && normalize(email) && (status === 'pending' || status === 'active'));
        return { ...invitationRow(doc, memberships[index]),
          ...(core && { participantId: participant(doc.get('participantId')) }) };
      });
      const index = rows.findIndex(row => row.email === email);
      if (action === 'invite') {
        if (index >= 0) {
          if (rows[index].blocked || entries[index].id !== uid || rows[index].role !== role
              || !samePermissions(rows[index].permissions, permissions)) throw new Error('Invitation changed.');
        } else {
          check(!entries.some(doc => doc.id === uid) && !(await tx.get(members.doc(uid))).exists);
          const invitation = { email, role, permissions, status: 'pending', version: randomUUID() };
          tx.create(roster.doc(uid), { ...invitation, issuedAt: now() });
          tx.set(discovery(uid), { tripId });
          tx.delete(invitations.doc(uid));
          recordAccess(scope, 'invited');
          rows.push({ ...invitation, ...(core && { participantId: null }) });
        }
      }
      if (action === 'link') {
        if (index < 0 || rows[index].version !== input.expectedVersion) throw new Error('Invitation changed.');
        if (!core || rosterVersion !== input.expectedRosterVersion) throw new Error('Traveler list changed.');
        const { participantId } = input;
        if (participantId !== null && !participant(participantId)) throw new TypeError('Choose a traveler on this trip.');
        const guest = entries[index], row = rows[index];
        if (row.blocked) throw new Error('Invitation changed.');
        if (row.participantId !== participantId) {
          // A link confers no access. Preserve the membership and its session.
          const change = { participantId, version: randomUUID() };
          tx.update(guest.ref, change);
          recordAccess(scope, participantId === null ? 'unlinked' : 'linked');
          Object.assign(row, change);
        }
      }
      if (action === 'update') {
        if (index < 0 || rows[index].version !== input.expectedVersion) throw new Error('Invitation changed.');
        const guest = entries[index], member = memberships[index], row = rows[index];
        if (row.reinvite) throw new Error('Invitation changed.');
        if (!row.blocked && !row.reviewSpending && row.role === role && samePermissions(row.permissions, permissions)) {
          return result();
        }
        const grants = await tx.get(trip.collection('assistantGrants').where('ownerUid', '==', guest.id).select());
        for (const grant of grants.docs) tx.delete(grant.ref);
        tx.delete(invitations.doc(guest.id));
        const change = { role, permissions, version: randomUUID() };
        tx.update(guest.ref, change);
        // A changed membership timestamp invalidates old watches, sessions,
        // approval receipts and delegated tokens even if the role is unchanged.
        if (member.exists) {
          // Preserve only the original guest epoch across permission-only
          // updates. A role change, repair or reinvitation breaks continuity.
          const previous = member.get('offlineOrigin');
          const sameRole = !row.blocked && row.role === role;
          const offlineOrigin = sameRole ? previous ?? changedAt(member)
            : previous ? FieldValue.delete() : null;
          tx.update(member.ref, { ...change, ...(offlineOrigin && { offlineOrigin }) });
        }
        Object.assign(row, change);
        recordAccess(scope, 'edited');
        delete row.blocked;
        delete row.reviewSpending;
      }
      if (action === 'revoke' && index >= 0) {
        const guest = entries[index];
        const grants = await tx.get(trip.collection('assistantGrants').where('ownerUid', '==', guest.id).select());
        for (const grant of grants.docs) tx.delete(grant.ref);
        tx.delete(invitations.doc(guest.id));
        tx.delete(members.doc(guest.id));
        tx.delete(discovery(guest.id));
        tx.delete(guest.ref);
        recordAccess(scope, 'revoked');
        rows.splice(index, 1);
      }
      return result();
    });
  }

  return Object.freeze({
    extension,
    admit: async claims => verified(claims) ? authorize(claims.uid, claims) : false,
    isMember: uid => authorize(uid),
  });
}
