// The full planner is available only to the configured owner. Collaborators
// continue to use the projected day view and its typed edit operations.
import { compareItinerary, listItineraries } from './itineraries.mjs';
import { historyPage } from './activity.mjs';
import { clearChangedLinks } from './google-roster.mjs';
import { duplicateTrip } from '../src/domain/ideas.mjs';
import { openTaskCount } from '../src/domain/checklist.mjs';
import { archive, listTrash, takeFromTrash } from './trash.mjs';
import { invalidate, marker, refresh } from './manifest.mjs';
import { recordSettlement, reverseSettlement } from '../src/domain/ledger.mjs';
import { requireFields, validateId } from '../src/domain/validation.mjs';
import { readSharedPlan, submitRevision, tripSummary, writeSharedPlan } from './plans.mjs';
import { checkTrip, digest } from './records.mjs';

function authorize(valid) {
  if (!valid) throw new Error('Trip access denied.');
}

function sameRevision(actual, expected, code) {
  if (!Number.isSafeInteger(expected) || expected < 1 || actual !== expected) {
    throw Object.assign(new Error('Trip changed. Reopen the latest version.'), { code });
  }
}

export function removedRevision(db, uid, id) {
  return db.collection('plannerRevisions').doc(digest([uid, id]));
}

// The planner saves a full trip. Recreate a settlement change from the
// stored revision so that the same limits apply as in the shared view.
function checkSettlementEdit(current, next) {
  const before = current.settlements ?? [], after = next.settlements ?? [];
  if (digest(before) === digest(after)) return;
  let expected;
  if (after.length === before.length + 1) {
    const { reversed, ...entry } = after.at(-1);
    if (!reversed) expected = recordSettlement(current, entry);
  } else if (after.length === before.length) {
    const change = after.find((entry, index) => entry.reversed && !before[index].reversed);
    if (change) expected = reverseSettlement(current, change.settlementId);
  }
  if (!expected || digest(expected) !== digest(next)) throw new TypeError('Review one settlement at a time.');
}

function references(db, uid, id) {
  const trip = db.collection('trips').doc(validateId(id));
  const registry = db.collection('tripAccess').doc(id);
  const settings = ['trip-', 'weather-', 'operators-'].map(prefix =>
    db.collection('plannerPrivate').doc(uid).collection('entries').doc(prefix + id));
  // A restored backup has the same trip ID. Preserve only a counter so an
  // old tab can never write to a restored trip with a matching revision.
  const counter = removedRevision(db, uid, id);
  const guests = registry.collection('googleGuests');
  const collections = [
    guests, registry.collection('members'), registry.collection('invitations'),
    ...['parts', 'versions', 'requests', 'privateFiles', 'assistantGrants', 'ownerOptions'].map(key => trip.collection(key)),
  ];
  return { trip, registry, settings, counter, guests, collections };
}

// Also used for atomic scenario promotion. The caller must already hold
// the owner's verified transaction. Never adopt orphaned data or access.
export async function insertTrip({ db, tx, uid, now }, value, { minimumRevision = 0, requireUnused = false } = {}) {
  const next = structuredClone(checkTrip(value));
  if (next.revision !== 0) throw new TypeError('Expected a new trip.');
  const { trip, registry, counter, settings, collections } = references(db, uid, next.tripId);
  const [marker, acl, last, ...existing] = await tx.getAll(trip, registry, counter, ...settings);
  // Replaying a copy after deletion must never reclaim the ID reserved
  // for its restoration. The counter is already part of this transaction.
  if (marker.exists || acl.exists || existing.some(doc => doc.exists) || (requireUnused && last.exists)) {
    throw new Error('Trip already exists.');
  }
  for (const collection of collections) {
    if (!(await tx.get(collection.limit(1).select())).empty) throw new Error('Trip storage already exists.');
  }
  const previous = last.exists ? last.get('revision') : 0;
  if (!Number.isSafeInteger(previous) || previous < minimumRevision || previous === Number.MAX_SAFE_INTEGER) {
    throw new TypeError('Invalid trip revision counter.');
  }
  next.revision = previous + 1;
  const initialRegistry = { ownerUid: uid, summary: tripSummary(next) };
  writeSharedPlan({ db, tx, trip, uid, role: 'owner', now, initialRegistry }, next, null, minimumRevision ? 'restore' : 'create');
  tx.create(registry, initialRegistry);
  tx.create(registry.collection('members').doc(uid), { role: 'owner' });
  if (last.exists) tx.delete(counter);
  return next;
}

async function remove(scope, { expectedRevision, confirmedPermanent }, now) {
  const { db, uid, tx, trip } = scope;
  const { value, parts } = await readSharedPlan(scope);
  sameRevision(value.revision, expectedRevision);
  const { registry, settings, counter, collections, guests } = references(db, uid, trip.id);
  const refs = [trip, registry, ...settings];
  const privateRows = await tx.getAll(...settings);
  const options = [];
  for (const collection of collections) {
    if (collection.id === 'parts') {
      for (const key of parts.keys()) refs.push(collection.doc(key));
      continue;
    }
    const research = collection.id === 'ownerOptions';
    for (const doc of (await tx.get(research ? collection : collection.select())).docs) {
      if (research) options.push(doc);
      refs.push(doc.ref);
      if (collection === guests) refs.push(db.collection('plannerGuests').doc(doc.id).collection('trips').doc(trip.id));
    }
  }
  await archive(scope, now(), {
    trip: value, partCount: parts.size, settings: privateRows, options, confirmedPermanent,
  });
  invalidate(scope, 'trips', 'entries');
  for (const ref of refs) tx.delete(ref);
  tx.set(counter, { revision: expectedRevision });
  return {};
}

// Repair only owner summaries selected by the verified registry query. Read
// core fields in batches and finish all reads before updating any documents.
async function prepareSummaryRepairs({ db, tx }, trips, cursor) {
  const incomplete = row => !Array.isArray(row.destinations) || row.openTasks == null;
  const missing = trips.filter(incomplete).sort((a, b) => a.tripId.localeCompare(b.tripId));
  // A damaged record should not starve later trips. Rotate the next bounded
  // batch without changing any trip revision or the collection generation.
  const first = cursor ? missing.findIndex(row => row.tripId.localeCompare(cursor) > 0) : 0;
  const ordered = first > 0 ? [...missing.slice(first), ...missing.slice(0, first)] : missing;
  const page = ordered.slice(0, 20);
  const repairs = [];
  let retry = missing.length > page.length;
  let bytes = 0;
  for (let start = 0; start < page.length; start += 5) {
    const batch = page.slice(start, start + 5);
    const refs = batch.map(row => db.collection('trips').doc(row.tripId).collection('parts').doc('core'));
    const cores = await tx.getAll(...refs, { fieldMask: ['trip.tripId', 'trip.revision', 'trip.destinations', 'trip.checklist', 'counts.reserved'] });
    const verified = await Promise.all(batch.map(async (row, index) => {
      const value = cores[index].get('trip');
      // Never copy from an unrelated core. Remember a terminal mismatch
      // only for this summary revision, outside the client-visible data.
      if (!Number.isSafeInteger(row.revision)) return;
      if (value?.tripId !== row.tripId || value.revision !== row.revision) {
        return { tripId: row.tripId, changes: { summaryRepairRevision: row.revision } };
      }
      const changes = {};
      if (!Array.isArray(row.destinations) && Array.isArray(value.destinations)
          && value.destinations.every(place => typeof place === 'string' && place.trim() && place.length <= 150)) {
        row.destinations = value.destinations;
        changes['summary.destinations'] = row.destinations;
      }
      if (row.openTasks == null) {
        const count = cores[index].get('counts.reserved');
        // Trips without a reservations array have no reserved partition.
        // For an explicit count, even zero, verify the projected records.
        let reservations = [];
        if (count !== undefined) {
          const query = refs[index].parent.where('kind', '==', 'reserved')
            .select('value.reservationId', 'value.status', 'value.deadline');
          const { docs } = await tx.get(query);
          reservations = docs.map(doc => doc.get('value'));
        }
        if (count === undefined || reservations.length === count) {
          row.openTasks = openTaskCount({ checklist: value.checklist, reservations });
          changes['summary.openTasks'] = row.openTasks;
        }
      }
      // Counts and parts share a transaction snapshot. Repeating the
      // query at this revision cannot repair a mismatch. Persist verified
      // fields and leave the other facts unknown until the next trip edit.
      if (incomplete(row)) changes.summaryRepairRevision = row.revision;
      if (Object.keys(changes).length) return { tripId: row.tripId, changes };
    }));
    for (const repair of verified.filter(Boolean)) {
      const size = Buffer.byteLength(JSON.stringify(repair.changes));
      if (bytes + size > 4000000) {
        retry = true;
        continue;
      }
      bytes += size;
      repairs.push(repair);
    }
  }
  return { repairs, retry,
    next: missing.length > page.length ? page.at(-1).tripId : null };
}

async function restoreItinerary(scope, input, contention) {
  const { tx, trip, uid, membershipVersion } = scope;
  const receipt = trip.collection('requests').doc(digest([uid, validateId(input.key)]));
  const hash = digest([membershipVersion, input]);
  const previous = await tx.get(receipt);
  if (previous.exists) {
    if (previous.get('hash') !== hash) throw new Error('Request changed. Compare again.');
    return { revision: previous.get('revision'), replayed: true };
  }
  if (contention) throw contention;
  const current = await readSharedPlan(scope);
  sameRevision(current.value.revision, input.expectedRevision);
  const { preview, restored } = compareItinerary(scope, current.value, validateId(input.id));
  if (!restored || input.review !== preview.review) throw new Error('Itinerary changed. Compare again.');
  writeSharedPlan(scope, restored, current, 'restoreItinerary');
  tx.create(receipt, { hash, revision: restored.revision, versionId: restored.currentVersionId });
  return { revision: restored.revision, replayed: false };
}

export function createLibrary({ db, access, ownerUid, pilotTripId, now = Date.now }) {
  validateId(pilotTripId);
  return async function library({ uid, token }, input) {
    authorize(uid === ownerUid);
    const owner = (id, work, permission = 'owner') => access.withTrip(token, validateId(id), permission, scope => {
      authorize(scope.uid === ownerUid && scope.role === 'owner');
      return work(scope);
    });
    const existing = async work => {
      try {
        return await owner(input.tripId, work);
      } catch (error) {
        if (error.message !== 'Trip access denied.') throw error;
        // Authenticate against the pilot before checking an owner-specific
        // tombstone. Never reveal whether another owner's trip exists.
        return owner(pilotTripId, async ({ tx }) => {
          const { registry, counter } = references(db, uid, input.tripId);
          const [active, removed] = await tx.getAll(registry, counter);
          if (active.exists || !removed.exists) throw error;
          throw Object.assign(new Error('Trip already removed.'), { code: 'TRASH_GONE' });
        });
      }
    };
    switch (input?.action) {
      case 'list':
        requireFields(input, Object.hasOwn(input, 'manifest') ? ['action', 'manifest'] : ['action']);
        return owner(pilotTripId, async scope => {
          const state = await scope.tx.get(marker(db, ownerUid));
          let pending;
          const result = await refresh(scope, 'trips', input.manifest, async () => {
            const query = db.collection('tripAccess').where('ownerUid', '==', ownerUid).select('summary', 'summaryRepairRevision');
            const { docs } = await scope.tx.get(query);
            const trips = [], candidates = [];
            for (const doc of docs) {
              const summary = doc.get('summary');
              if (summary?.tripId === doc.id) {
                trips.push(summary);
                if (doc.get('summaryRepairRevision') !== summary.revision) candidates.push(summary);
              }
              // The pilot predates summaries. Read it without requiring a migration.
              else if (doc.id === pilotTripId) trips.push(tripSummary((await readSharedPlan(scope)).value));
            }
            pending = await prepareSummaryRepairs(scope, candidates, state.get('summaryCursor'));
            return trips;
          }, state);
          const expiry = state.get('trashExpiresAt');
          if (expiry != null && expiry <= now()) await listTrash(scope, now(), state);
          // The expiry sweep reads the bin before queuing its deletes.
          // All library writes must wait until those reads have finished.
          for (const { tripId, changes } of pending?.repairs ?? []) {
            scope.tx.update(db.collection('tripAccess').doc(tripId), changes);
          }
          // Repairs do not advance trip revisions. A partial snapshot must
          // force a cold read next time, even if no other trip was edited.
          if (pending && pending.next !== (state.get('summaryCursor') ?? null)) {
            scope.tx.set(marker(db, ownerUid), { summaryCursor: pending.next }, { merge: true });
          }
          if (pending?.retry) result.stamp = null;
          return { pilotTripId, ...result };
        });
      case 'itineraries':
        requireFields(input, ['action', 'tripId']);
        return owner(input.tripId, scope => ({ versions: listItineraries(scope) }));
      case 'previewItinerary':
        requireFields(input, ['action', 'tripId', 'id', 'expectedRevision']);
        return owner(input.tripId, async scope => {
          const { value } = await readSharedPlan(scope);
          sameRevision(value.revision, input.expectedRevision);
          return compareItinerary(scope, value, validateId(input.id)).preview;
        });
      case 'restoreItinerary': {
        requireFields(input, ['action', 'tripId', 'id', 'expectedRevision', 'review', 'key']);
        const request = structuredClone(input);
        const submit = contention => owner(request.tripId, scope => restoreItinerary(scope, request, contention),
          contention ? 'read' : 'owner');
        return submitRevision(access, validateId(request.tripId), request.expectedRevision, submit, { verifyReceipt: true });
      }
      case 'history':
        requireFields(input, ['action', 'tripId', 'input']);
        return owner(input.tripId, scope => historyPage(scope, input.input));
      case 'templateAccess':
        requireFields(input, ['action', 'tripId', 'expectedRevision']);
        // Membership and the marker are read in the same transaction. The
        // browser keeps all public labels and review choices on the device.
        return owner(input.tripId, scope => {
          sameRevision(scope.tripRevision, input.expectedRevision);
          return { allowed: true, tripId: scope.trip.id, revision: scope.tripRevision };
        });
      case 'load':
        requireFields(input, ['action', 'tripId']);
        return owner(input.tripId, async scope => ({ role: scope.role, trip: (await readSharedPlan(scope)).value }));
      case 'duplicate':
        requireFields(input, ['action', 'tripId', 'expectedRevision', 'options']);
        return existing(async scope => {
          const { value } = await readSharedPlan(scope);
          sameRevision(value.revision, input.expectedRevision, 'COPY_STALE');
          const copy = await duplicateTrip(value, input.options);
          return { role: scope.role, trip: await insertTrip(scope, copy, { requireUnused: true }) };
        });
      case 'save': {
        requireFields(input, ['action', 'trip', 'expectedRevision']);
        const { trip, expectedRevision } = input;
        if (expectedRevision === null) {
          return owner(pilotTripId, async scope => ({ role: scope.role, trip: await insertTrip(scope, trip) }));
        }
        const next = structuredClone(checkTrip(trip));
        sameRevision(next.revision, expectedRevision);
        const submit = () => owner(next.tripId, async scope => {
          const current = await readSharedPlan(scope);
          sameRevision(current.value.revision, expectedRevision);
          checkSettlementEdit(current.value, next);
          next.revision = expectedRevision + 1;
          const clearedLinks = await clearChangedLinks(scope, current.value.participants, next.participants);
          writeSharedPlan({ ...scope, clearedLinks }, next, current, 'planner');
          return { role: scope.role, trip: next };
        });
        return submitRevision(access, next.tripId, expectedRevision, submit);
      }
      case 'delete':
        requireFields(input, ['action', 'tripId', 'expectedRevision',
          ...(input.confirmedPermanent === true ? ['confirmedPermanent'] : [])]);
        authorize(input.tripId !== pilotTripId);
        return existing(scope => remove(scope, input, now));
      case 'trash':
        requireFields(input, ['action']);
        return owner(pilotTripId, scope => listTrash(scope, now()));
      case 'restoreTrash':
      case 'purgeTrash': {
        const purge = input.action === 'purgeTrash';
        requireFields(input, ['action', 'trashId', ...(purge ? ['confirmed'] : [])]);
        if (purge && input.confirmed !== true) throw new TypeError('Confirm permanent deletion.');
        const trashId = validateId(input.trashId);
        const result = await owner(pilotTripId, scope => takeFromTrash(scope, now(), trashId, purge ? null : trip => {
          authorize(trip.tripId !== pilotTripId);
          return insertTrip(scope, { ...trip, revision: 0 }, { minimumRevision: trip.revision });
        }));
        if (!result) throw Object.assign(new Error('Trash changed.'), { code: 'TRASH_GONE' });
        return result;
      }
      default: throw new TypeError('Unknown library action.');
    }
  };
}
