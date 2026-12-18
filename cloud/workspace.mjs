import { groupPoll } from './polls.mjs';
import { createHmac, randomUUID } from 'node:crypto';
import { invalidate, refresh } from './manifest.mjs';
import { requireFields, validateId } from '../src/domain/validation.mjs';
import { normalizePreferences } from '../src/domain/preferences.mjs';
import { validateWishlist } from '../src/domain/wishlist.mjs';
import { createGoogleRoster } from './google-roster.mjs';
import { listTrash } from './trash.mjs';
import { createLibrary } from './library.mjs';
import { validateOuting } from './outings.mjs';
import { journalRequest } from './journal.mjs';
import { createOptions } from './options.mjs';

function allow(valid) {
  if (!valid) throw new Error('Trip access denied.');
}

// Neither this index nor a trip ID in a URL grants any privileges. Discover
// only the signed-in user's candidates, including pre-library invitations
// for the original installation. Check every candidate against its own ACL.
export function createWorkspace({ db, auth, access, ownerUid, tripId, now = Date.now, assets, draftSecret }) {
  const roster = id => createGoogleRoster({ db, auth, access, ownerUid, now, tripId: validateId(id) });
  const library = createLibrary({ db, access, ownerUid, pilotTripId: tripId, now });
  const options = createOptions({ db, access, ownerUid, pilotTripId: tripId });
  const entries = db.collection('plannerPrivate').doc(ownerUid).collection('entries');

  async function candidates(uid) {
    if (uid === ownerUid) return [tripId];
    if (typeof uid !== 'string' || !/^[\w-]{1,128}$/.test(uid) || /^__.*__$/.test(uid)) return [];
    const refs = await db.collection('plannerGuests').doc(uid).collection('trips').select().get();
    return [...new Set([...refs.docs.map(row => row.id), tripId])];
  }

  async function initial(claims) {
    for (const id of await candidates(claims.uid)) {
      if (await roster(id).admit(claims)) return id;
    }
    return null;
  }

  async function authorizeSelection({ uid, token }, id) {
    const claims = await auth.verifyIdToken(token, true);
    return claims.uid === uid && roster(id).admit(claims);
  }

  async function invited({ uid, token }) {
    const claims = await auth.verifyIdToken(token, true);
    allow(claims.uid === uid);
    const trips = [];
    for (const id of await candidates(uid)) {
      if (!await roster(id).admit(claims)) continue;
      trips.push(await access.withTrip(token, id, 'read', async scope => {
        allow(scope.uid === uid && ['viewer', 'editor'].includes(scope.role));
        const core = await scope.tx.get(scope.trip.collection('parts').doc('core'));
        return { tripId: id, role: scope.role, title: core.get('trip.title') };
      }));
    }
    return { trips };
  }

  async function personal({ token, draftReset }, input) {
    if (input.action === 'private') {
      requireFields(input, Object.hasOwn(input, 'manifest') ? ['action', 'manifest'] : ['action']);
      return access.withTrip(token, tripId, 'read', async scope => {
        const { uid, role, membershipVersion } = scope;
        allow(uid === ownerUid && role === 'owner');
        const result = await refresh(scope, 'entries', input.manifest, async () =>
          (await scope.tx.get(entries)).docs.map(row => row.data()));
        // Without a validated browser cookie there is no draft key. Keep
        // preferences available and never fall back to a shared owner key.
        if (draftSecret && draftReset) {
          const derive = purpose => createHmac('sha256', draftSecret)
            .update(JSON.stringify([uid, tripId, membershipVersion, purpose])).digest('base64');
          result.draftScope = derive('slot');
          result.draftKey = derive(['key', draftReset]);
        }
        return result;
      });
    }
    requireFields(input, ['action', 'key', 'value', 'revision']);
    const { key, revision } = input;
    const match = typeof key === 'string' && /^(trip|weather|operators)-(.+)$/.exec(key);
    const parent = match ? validateId(match[2]) : null;
    if (!parent && !['profile', 'wishlist'].includes(key)) throw new TypeError('Unknown setting.');
    const value = key === 'wishlist' ? validateWishlist(input.value)
      : parent && match[1] !== 'trip' ? validateOuting(key, input.value) : normalizePreferences(input.value);
    if (Buffer.byteLength(JSON.stringify(value)) > 700000) throw new TypeError('Private record too large.');
    return access.withTrip(token, parent ?? tripId, 'owner', async ({ uid, tx }) => {
      allow(uid === ownerUid);
      const ref = entries.doc(key);
      const saved = await tx.get(ref);
      if ((saved.get('revision') ?? null) !== revision) throw new Error('Preferences changed.');
      const update = { key, value, revision: randomUUID() };
      invalidate({ db, tx, uid }, 'entries');
      tx.set(ref, update);
      return update;
    });
  }

  const extension = context => roster(context.tripId).extension(context);
  async function dispatch(identity, input) {
    if (identity.uid !== ownerUid) {
      allow(input?.action === 'list');
      requireFields(input, ['action']);
      return invited(identity);
    }
    switch (input?.action) {
      case 'poll':
        requireFields(input, ['action', 'tripId', 'input']);
        return groupPoll(access, { token: identity.token, tripId: validateId(input.tripId), ownerUid }, input.input);
      case 'invitations':
        requireFields(input, ['action', 'tripId', 'input']);
        return extension({ token: identity.token, tripId: input.tripId, input: input.input });
      case 'private':
      case 'putPrivate':
        return personal(identity, input);
      case 'journal':
        return journalRequest(access, ownerUid, identity, input);
      case 'options':
        return options(identity, input);
      default:
        return library(identity, input);
    }
  }

  // The scheduled path never takes an owner ID, date or entry from a
  // request. Use the same server clock and transaction as the owner dialog.
  async function expireTrash() {
    await db.runTransaction(async tx => {
      await listTrash({ db, tx, uid: ownerUid }, now());
    });
  }

  return { ...roster(tripId), expireTrash, initial, authorizeSelection, extension, dispatch, draftsEnabled: Boolean(draftSecret),
    isMember: (uid, id = tripId) => roster(id).isMember(uid),
    ownerUid, assets };
}
