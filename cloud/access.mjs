// Server-only. Neither the Admin app nor transaction callbacks cross the
// application boundary. A request supplies an ID token, never a claimed role.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { recordAccess } from './activity.mjs';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { requireFields, validateId } from '../src/domain/validation.mjs';

const dayMs = 24 * 60 * 60 * 1000;
const shareable = role => role === 'editor' || role === 'viewer';

function requireAccess(valid) {
  if (!valid) throw new Error('Trip access denied.');
}

// Old role-only invitations retain their itinerary role. Optional visibility
// must be granted explicitly, with a complete pair of boolean choices.
export function guestPermissions(value = { spending: false, reservations: false }) {
  requireFields(value, ['spending', 'reservations', ...(value?.spending === true ? ['spendingVersion'] : [])]);
  const { spending, reservations } = value;
  if (typeof spending !== 'boolean' || typeof reservations !== 'boolean') throw new TypeError('Invalid guest permissions.');
  if (spending && value.spendingVersion !== 2) throw new TypeError('Review spending access.');
  return { spending, reservations, ...(spending && { spendingVersion: 2 }) };
}

// Existing grants covered basic receipts only. They must not silently
// expose other people's allocations, debts or estimates after an upgrade.
export function readGuestPermissions(value) {
  if (value?.spending === true && !Object.hasOwn(value, 'spendingVersion')) {
    requireFields(value, ['spending', 'reservations']);
    return guestPermissions({ spending: false, reservations: value.reservations });
  }
  return guestPermissions(value);
}

// A malformed stored membership is an authorization failure. Keep input
// validation errors distinct for owners entering new invitation choices.
function storedPermissions(value) {
  try { return readGuestPermissions(value); }
  catch (error) {
    if (!(error instanceof TypeError)) throw error;
    requireAccess(false);
  }
}

// Replacing a live invitation with the same rights still rotates the
// code. An expired or invalid offer must be treated as a new invitation.
function sameInvitation(offer, role, permissions, issuedAt) {
  if (offer?.role !== role || !Number.isSafeInteger(offer.expiresAt) || offer.expiresAt <= issuedAt
      || typeof offer.digest !== 'string' || !/^[0-9a-f]{64}$/.test(offer.digest)) return false;
  try {
    const previous = guestPermissions(offer.permissions);
    return previous.spending === permissions.spending && previous.reservations === permissions.reservations;
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    return false;
  }
}

function validUid(uid) {
  return typeof uid === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(uid) && !/^__.*__$/.test(uid);
}

function digest(tripId, recipientUid, code) {
  return createHash('sha256').update([tripId, recipientUid, code].join('\0')).digest();
}

// Disabled or deleted accounts cannot return with a fresh token. Token
// revocation alone (e.g. a password reset) does not cancel membership.
export function accountRevoked(error) {
  return ['auth/user-disabled', 'auth/user-not-found'].includes(error?.code);
}

function adapter(app, verifyIdToken, now) {
  const db = getFirestore(app);
  async function identify(token) {
    try {
      requireAccess(typeof token === 'string' && token.trim());
      const claims = await verifyIdToken(token, true);
      const provider = claims?.firebase?.sign_in_provider;
      requireAccess(validUid(claims?.uid) && claims.email_verified === true
        && typeof provider === 'string' && provider && provider !== 'anonymous'
        && !Object.hasOwn(claims.firebase, 'tenant')
        && (claims.aud === undefined || claims.aud === app.options.projectId));
      return claims.uid;
    } catch (error) {
      const code = accountRevoked(error) ? 'IDENTITY_REVOKED' : 'IDENTITY_UNVERIFIED';
      throw Object.assign(new Error('Trip access denied.'), { code });
    }
  }

  function refs(tripId, uid) {
    validateId(tripId);
    requireAccess(validUid(uid));
    const registry = db.collection('tripAccess').doc(tripId);
    return {
      trip: db.collection('trips').doc(tripId), registry,
      member: registry.collection('members').doc(uid),
      invitation: registry.collection('invitations').doc(uid),
    };
  }

  // Start the copy and its ACL together. A failed or repeated migration must
  // never claim ownership of an existing itinerary or orphaned marker.
  async function createTrip(token, tripId, work, workExisting) {
    const uid = await identify(token);
    const { trip, registry, member } = refs(tripId, uid);
    return db.runTransaction(async tx => {
      const [marker, access, membership] = await tx.getAll(trip, registry, member);
      const initialRegistry = { ownerUid: uid };
      const scope = { db, tx, trip, uid, role: 'owner', now, initialRegistry };
      if (marker.exists || access.exists || membership.exists) {
        requireAccess(marker.get('tripId') === tripId && access.get('ownerUid') === uid && membership.get('role') === 'owner'
          && typeof workExisting === 'function');
        return workExisting(scope);
      }
      // Removing a Firestore parent does not remove subcollection documents.
      // Never reactivate orphaned shares or codes by reusing a trip ID.
      for (const name of ['members', 'invitations']) {
        requireAccess((await tx.get(registry.collection(name).limit(1))).empty);
      }
      requireAccess((await tx.get(trip.collection('assistantGrants').limit(1).select())).empty);
      requireAccess((await tx.get(trip.collection('privateFiles').limit(1).select())).empty);
      let result;
      if (work) result = await work(scope);
      else tx.create(trip, { tripId });
      tx.create(registry, initialRegistry);
      tx.create(member, { role: 'owner' });
      return result;
    });
  }

  // Firebase Admin bypasses client rules. Read the current membership *inside*
  // the transaction protecting the business operation, including every retry.
  async function transact(uid, tripId, permission, work) {
    const { trip, registry, member } = refs(tripId, uid);
    return db.runTransaction(async tx => {
      const [marker, access, membership] = await tx.getAll(trip, registry, member);
      requireAccess(marker.get('tripId') === tripId);
      const owner = access.get('ownerUid');
      const role = membership.get('role');
      requireAccess(validUid(owner) && (owner === uid ? role === 'owner' : shareable(role)));
      requireAccess(permission === 'read' || permission === 'vote' || permission === 'consent' || (permission === 'edit' && role !== 'viewer')
        || (permission === 'owner' && role === 'owner'));
      // A new invitation or a role change must invalidate older assistant grants.
      const version = membership.updateTime;
      const membershipVersion = version.seconds + ':' + version.nanoseconds;
      const permissions = role === 'owner' ? { spending: true, reservations: true }
        : storedPermissions(membership.get('permissions'));
      const epoch = membership.get('offlineOrigin');
      const offlineOrigin = shareable(role) && typeof epoch === 'string' && /^\d+:\d+$/.test(epoch) ? epoch : null;
      return work({ db, tx, trip, uid, role, ownerUid: owner, now, membershipVersion, permissions,
        groupPoll: access.get('groupPoll'), activity: access.get('activity'), itineraries: access.get('itineraries'),
        offlineOrigin, tripRevision: marker.get('revision'), guestUndoRevision: access.get('guestUndoRevision') });
    }, { readOnly: permission === 'read' });
  }

  async function withTrip(token, tripId, permission, work) {
    return transact(await identify(token), tripId, permission, work);
  }

  // Bind the trusted resource server's verifier once, never a UID or verifier
  // supplied by an HTTP request. Delegation cannot call the planner's edit API.
  function delegated(verify) {
    return async (token, work) => {
      const claims = await verify(token);
      return transact(claims.sub, claims.trip_id, 'consent', scope => work(scope, claims));
    };
  }

  async function issueInvitation(token, tripId, input) {
    requireFields(input, ['recipientUid', 'role', ...['ttlMs', 'permissions'].filter(key => Object.hasOwn(input, key))]);
    const permissions = guestPermissions(input.permissions);
    const optional = input.permissions === undefined ? {} : { permissions };
    const { recipientUid, role, ttlMs = dayMs } = input;
    requireAccess(shareable(role) && Number.isSafeInteger(ttlMs) && ttlMs > 0 && ttlMs <= 7 * dayMs);
    return withTrip(token, tripId, 'owner', async scope => {
      const { tx, uid } = scope;
      requireAccess(uid !== recipientUid);
      const { invitation } = refs(tripId, recipientUid);
      const previous = (await tx.get(invitation)).data();
      const code = randomBytes(32).toString('base64url');
      const issuedAt = now();
      const expiresAt = issuedAt + ttlMs;
      // One slot per recipient. Replacing it invalidates every older code.
      tx.set(invitation, { role, ...optional, expiresAt, digest: digest(tripId, recipientUid, code).toString('hex') });
      if (!sameInvitation(previous, role, permissions, issuedAt)) recordAccess(scope, 'invited');
      return { code, expiresAt };
    });
  }

  async function redeemInvitation(token, tripId, code) {
    const uid = await identify(token);
    requireAccess(typeof code === 'string' && /^[A-Za-z0-9_-]{43}$/.test(code));
    const { trip, registry, member, invitation } = refs(tripId, uid);
    return db.runTransaction(async tx => {
      const [marker, access, pending] = await tx.getAll(trip, registry, invitation);
      requireAccess(marker.get('tripId') === tripId);
      const owner = access.get('ownerUid');
      const offer = pending.data();
      requireAccess(validUid(owner) && owner !== uid && shareable(offer?.role)
        && Number.isSafeInteger(offer.expiresAt) && offer.expiresAt > now()
        && /^[0-9a-f]{64}$/.test(offer.digest)
        && timingSafeEqual(digest(tripId, uid, code), Buffer.from(offer.digest, 'hex')));
      const optional = offer.permissions === undefined ? {} : { permissions: readGuestPermissions(offer.permissions) };
      tx.set(member, { role: offer.role, ...optional });
      tx.delete(invitation);
      recordAccess({ db, tx, trip, role: offer.role, now, activity: access.get('activity') }, 'joined');
      return offer.role;
    });
  }

  async function revoke(token, tripId, recipientUid) {
    return withTrip(token, tripId, 'owner', async scope => {
      const { tx, trip, uid } = scope;
      requireAccess(recipientUid !== uid);
      const { member, invitation } = refs(tripId, recipientUid);
      // A later invitation must never reactivate a revoked member's files.
      const files = await tx.get(trip.collection('privateFiles').where('ownerUid', '==', recipientUid).select());
      const grants = await tx.get(trip.collection('assistantGrants').where('ownerUid', '==', recipientUid).select());
      const active = (await tx.getAll(member, invitation)).some(row => row.exists);
      if (active) recordAccess(scope, 'revoked');
      for (const file of files.docs) tx.delete(file.ref);
      for (const grant of grants.docs) tx.delete(grant.ref);
      tx.delete(member);
      tx.delete(invitation);
    });
  }

  return Object.freeze({ createTrip, withTrip, delegated, issueInvitation, redeemInvitation, revoke });
}

export function createTripAccess({ enabled = false, app, projectId } = {}) {
  if (enabled !== true) return null;
  requireAccess(typeof projectId === 'string' && projectId.trim() && app?.options.projectId === projectId
    && !process.env.FIRESTORE_EMULATOR_HOST && !process.env.FIREBASE_AUTH_EMULATOR_HOST);
  const auth = getAuth(app);
  return adapter(app, (token, checkRevoked) => auth.verifyIdToken(token, checkRevoked), Date.now);
}

// A fake verifier is available only for disposable loopback emulator tests.
// The production factory does not accept a verifier, clock or database override.
export function createEmulatorAccess({ app, verifyIdToken, now = Date.now }) {
  requireAccess(/^127\.0\.0\.1:\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST)
    && process.env.GCLOUD_PROJECT === 'demo-planner-test' && app?.options.projectId === process.env.GCLOUD_PROJECT
    && typeof verifyIdToken === 'function' && typeof now === 'function');
  return adapter(app, verifyIdToken, now);
}
