// The full planner is available only to the configured owner. Collaborators
// continue to use the projected day view and its typed edit operations.
import { openTaskCount } from '../src/domain/checklist.mjs';
import { invalidate, refresh } from './manifest.mjs';
import { requireFields, validateId } from '../src/domain/validation.mjs';
import { readSharedPlan, tripSummary, writeSharedPlan } from './plans.mjs';
import { checkTrip, digest } from './records.mjs';

function authorize(valid) {
  if (!valid) throw new Error('Trip access denied.');
}

function sameRevision(actual, expected) {
  if (!Number.isSafeInteger(expected) || expected < 1 || actual !== expected) {
    throw new Error('Trip changed. Reopen the latest version.');
  }
}

function references(db, uid, id) {
  const trip = db.collection('trips').doc(validateId(id));
  const registry = db.collection('tripAccess').doc(id);
  const settings = ['trip-', 'weather-', 'operators-'].map(prefix =>
    db.collection('plannerPrivate').doc(uid).collection('entries').doc(prefix + id));
  // A restored backup has the same trip ID. Preserve only a counter so an
  // old tab can never write to a restored trip with a matching revision.
  const counter = db.collection('plannerRevisions').doc(digest([uid, id]));
  const guests = registry.collection('googleGuests');
  const collections = [
    guests, registry.collection('members'), registry.collection('invitations'),
    ...['parts', 'versions', 'requests', 'privateFiles', 'assistantGrants', 'ownerOptions'].map(key => trip.collection(key)),
  ];
  return { trip, registry, settings, counter, guests, collections };
}

// Also used for atomic scenario promotion. The caller must already hold
// the owner's verified transaction. Never adopt orphaned data or access.
export async function insertTrip({ db, tx, uid }, value) {
  const next = structuredClone(checkTrip(value));
  if (next.revision !== 0) throw new TypeError('Expected a new trip.');
  const { trip, registry, counter, settings, collections } = references(db, uid, next.tripId);
  const [marker, acl, last, ...existing] = await tx.getAll(trip, registry, counter, ...settings);
  if (marker.exists || acl.exists || existing.some(doc => doc.exists)) throw new Error('Trip already exists.');
  for (const collection of collections) {
    if (!(await tx.get(collection.limit(1).select())).empty) throw new Error('Trip storage already exists.');
  }
  next.revision = last.exists ? last.get('revision') + 1 : 1;
  writeSharedPlan({ db, tx, trip, uid, role: 'owner' }, next, null, 'create');
  tx.create(registry, { ownerUid: uid, summary: tripSummary(next) });
  tx.create(registry.collection('members').doc(uid), { role: 'owner' });
  if (last.exists) tx.delete(counter);
  return next;
}

async function remove({ db, uid, tx, trip }, expectedRevision) {
  sameRevision((await tx.get(trip)).get('revision'), expectedRevision);
  const { registry, settings, counter, collections, guests } = references(db, uid, trip.id);
  const refs = [trip, registry, ...settings];
  for (const collection of collections) {
    for (const doc of (await tx.get(collection.select())).docs) {
      refs.push(doc.ref);
      if (collection === guests) refs.push(db.collection('plannerGuests').doc(doc.id).collection('trips').doc(trip.id));
    }
  }
  invalidate({ db, tx, uid }, 'trips', 'entries');
  for (const ref of refs) tx.delete(ref);
  tx.set(counter, { revision: expectedRevision });
  return {};
}

// Repair only owner summaries selected by the verified registry query. Read
// core fields in batches and finish all reads before updating any documents.
async function repairSummaries({ db, tx }, trips) {
  const missing = trips.filter(row => !Array.isArray(row.destinations) || row.openTasks == null);
  const repairs = [];
  let bytes = 0;
  for (let start = 0; start < missing.length; start += 100) {
    const batch = missing.slice(start, start + 100);
    const refs = batch.map(row => db.collection('trips').doc(row.tripId).collection('parts').doc('core'));
    const cores = await tx.getAll(...refs, { fieldMask: ['trip.tripId', 'trip.revision', 'trip.destinations', 'trip.checklist', 'counts.reserved'] });
    for (const [index, row] of batch.entries()) {
      const value = cores[index].get('trip');
      if (value?.tripId !== row.tripId || value.revision !== row.revision || !Array.isArray(value.destinations)
          || !value.destinations.every(place => typeof place === 'string' && place.trim() && place.length <= 150)) continue;
      row.destinations = value.destinations;
      if (row.openTasks == null) {
        let reservations = [];
        const count = cores[index].get('counts.reserved') ?? 0;
        if (count) {
          const query = refs[index].parent.where('kind', '==', 'reserved')
            .select('value.reservationId', 'value.status', 'value.deadline');
          const result = await tx.get(query);
          if (result.size !== count) continue;
          reservations = result.docs.map(doc => doc.get('value'));
        }
        row.openTasks = openTaskCount({ checklist: value.checklist, reservations });
      }
      // Return every valid destination even if a large collection needs
      // another cold visit to persist the rest within Firestore write limits.
      bytes += Buffer.byteLength(JSON.stringify(row.destinations));
      if (repairs.length < 100 && bytes <= 4000000) repairs.push(row);
    }
  }
  for (const { tripId, destinations, openTasks } of repairs) {
    tx.update(db.collection('tripAccess').doc(tripId), { 'summary.destinations': destinations, 'summary.openTasks': openTasks });
  }
}

export function createLibrary({ db, access, ownerUid, pilotTripId }) {
  validateId(pilotTripId);
  return async function library({ uid, token }, input) {
    authorize(uid === ownerUid);
    const owner = (id, work) => access.withTrip(token, validateId(id), 'owner', scope => {
      authorize(scope.uid === ownerUid && scope.role === 'owner');
      return work(scope);
    });
    switch (input?.action) {
      case 'list':
        requireFields(input, Object.hasOwn(input, 'manifest') ? ['action', 'manifest'] : ['action']);
        return owner(pilotTripId, async scope => ({ pilotTripId, ...await refresh(scope, 'trips', input.manifest, async () => {
          const query = db.collection('tripAccess').where('ownerUid', '==', ownerUid).select('summary');
          const { docs } = await scope.tx.get(query);
          const trips = [];
          for (const doc of docs) {
            const summary = doc.get('summary');
            if (summary?.tripId === doc.id) trips.push(summary);
            // The pilot predates summaries. Read it without requiring a migration.
            else if (doc.id === pilotTripId) trips.push(tripSummary((await readSharedPlan(scope)).value));
          }
          await repairSummaries(scope, trips);
          return trips;
        }) }));
      case 'load':
        requireFields(input, ['action', 'tripId']);
        return owner(input.tripId, async scope => ({ trip: (await readSharedPlan(scope)).value }));
      case 'save': {
        requireFields(input, ['action', 'trip', 'expectedRevision']);
        const { trip, expectedRevision } = input;
        if (expectedRevision === null) {
          return owner(pilotTripId, async scope => ({ trip: await insertTrip(scope, trip) }));
        }
        const next = structuredClone(checkTrip(trip));
        sameRevision(next.revision, expectedRevision);
        return owner(next.tripId, async scope => {
          const current = await readSharedPlan(scope);
          sameRevision(current.value.revision, expectedRevision);
          next.revision = expectedRevision + 1;
          writeSharedPlan(scope, next, current, 'planner');
          return { trip: next };
        });
      }
      case 'delete':
        requireFields(input, ['action', 'tripId', 'expectedRevision']);
        authorize(input.tripId !== pilotTripId);
        return owner(input.tripId, scope => remove(scope, input.expectedRevision));
      default: throw new TypeError('Unknown library action.');
    }
  };
}
