// Authentication records alone never grant access. The owner invites a
// specific email and Firebase UID. Only a fresh Google sign-in activates it.
import { randomUUID } from 'node:crypto';
import { requireFields, validateId } from '../src/domain/validation.mjs';

const uidOK = uid => typeof uid === 'string' && /^[\w-]{1,128}$/.test(uid) && !/^__.*__$/.test(uid);
const guestRole = role => role === 'viewer' || role === 'editor';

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
      if (guest.status === 'active') return member.get('role') === guest.role;
      if (!claims || guest.status !== 'pending' || member.exists) return false;
      tx.create(member.ref, { role: guest.role });
      tx.update(entry.ref, { status: 'active' });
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
    check(['invite', 'revoke', 'list'].includes(action));
    requireFields(input, action === 'list' ? ['action'] : action === 'invite' ? ['action', 'email', 'role'] : ['action', 'email']);
    const email = normalize(input.email);
    if (action !== 'list' && (!email || email === normalize(claims.email))) throw new TypeError('Invalid invitation.');
    let uid;
    if (action === 'invite') {
      if (!guestRole(role)) throw new TypeError('Invalid role.');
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
    return owner(async ({ tx, trip }) => {
      const entries = (await tx.get(roster)).docs;
      const rows = entries.map(doc => {
        const { email, role, status } = doc.data();
        check(doc.id !== ownerUid && uidOK(doc.id) && guestRole(role)
          && normalize(email) && (status === 'pending' || status === 'active'));
        return { email, role, status };
      });
      const index = rows.findIndex(row => row.email === email);
      if (action === 'invite') {
        if (index >= 0) {
          if (entries[index].id !== uid || rows[index].role !== role) throw new Error('Invitation changed.');
        } else {
          check(!entries.some(doc => doc.id === uid) && !(await tx.get(members.doc(uid))).exists);
          const invitation = { email, role, status: 'pending' };
          tx.create(roster.doc(uid), { ...invitation, issuedAt: now() });
          tx.set(discovery(uid), { tripId });
          tx.delete(invitations.doc(uid));
          rows.push(invitation);
        }
      }
      if (action === 'revoke' && index >= 0) {
        const guest = entries[index];
        const grants = await tx.get(trip.collection('assistantGrants').where('ownerUid', '==', guest.id).select());
        for (const grant of grants.docs) tx.delete(grant.ref);
        tx.delete(invitations.doc(guest.id));
        tx.delete(members.doc(guest.id));
        tx.delete(discovery(guest.id));
        tx.delete(guest.ref);
        rows.splice(index, 1);
      }
      return { members: rows.sort((a, b) => a.email.localeCompare(b.email)) };
    });
  }

  return Object.freeze({
    extension,
    admit: async claims => verified(claims) ? authorize(claims.uid, claims) : false,
    isMember: uid => authorize(uid),
  });
}
