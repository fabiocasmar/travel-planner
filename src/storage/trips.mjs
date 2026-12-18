import { duplicateTrip } from '../domain/ideas.mjs';
import { forecast } from '../domain/forecast.mjs';
import { tripLegs } from '../domain/routes.mjs';
import { validateTrip } from '../domain/trips.mjs';
import { validateId } from '../domain/validation.mjs';

// A null guard means insert only, including during restore.
function guard(current, expectedRevision) {
  if (expectedRevision === null && current) {
    throw new Error('This trip already exists. Restore canceled to protect the saved trip.');
  }
  if ((current?.revision ?? null) !== expectedRevision) {
    throw Object.assign(new Error('This trip changed elsewhere. Reopen the trip and try again.'), { code: 'TRIP_CHANGED' });
  }
}

function guardCopy(current) {
  if (current) throw new Error('This copy already exists. Check My trips or choose another name.');
}

export function prepareTrip(trip, expectedRevision) {
  const copy = structuredClone(validateTrip(trip));
  guard(copy, expectedRevision ?? 0);
  // A valid set of individual amounts can still overflow when combined.
  // Never commit a trip that cannot be reopened in the spending view.
  if (copy.currency) forecast(copy, { legs: tripLegs(copy) });
  return copy;
}

export function createMemoryTripStorage() {
  const trips = new Map();
  let sequence = 0;
  return {
    async listTrips() {
      return structuredClone([...trips.values()]);
    },
    async loadTrip(id) {
      return structuredClone(trips.get(validateId(id)));
    },
    async duplicateTrip(source, options) {
      const copy = prepareTrip(await duplicateTrip(source, options), null);
      guard(trips.get(source.tripId), source.revision);
      guardCopy(trips.get(copy.tripId));
      copy.revision = ++sequence;
      trips.set(copy.tripId, copy);
      return structuredClone(copy);
    },
    async saveTrip(trip, expectedRevision = null) {
      const copy = prepareTrip(trip, expectedRevision);
      guard(trips.get(copy.tripId), expectedRevision);
      copy.revision = ++sequence;
      trips.set(copy.tripId, copy);
      return structuredClone(copy);
    },
    async deleteTrip(id, expectedRevision) {
      const current = trips.get(validateId(id));
      guard(current, expectedRevision);
      trips.delete(id);
    },
  };
}

export const journalKey = id => 'journal:v1:' + validateId(id);
export const scenariosKey = id => 'scenarios:v1:' + validateId(id);
export const shortlistKey = id => 'shortlist:v1:' + validateId(id);

export function openDatabase() {
  const scope = location.protocol === 'file:' ? location.pathname : location.origin;
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('travel-planner:trips:' + scope, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('trips', { keyPath: 'tripId' });
      request.result.createObjectStore('metadata');
    };
    request.onerror = () => reject(new Error('Could not open local trip storage.'));
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
  });
}

export function createTripStorage() {
  let connection;
  async function transact(id, change, source) {
    connection ??= openDatabase();
    const db = await connection;
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['trips', 'metadata'], change ? 'readwrite' : 'readonly');
      const store = tx.objectStore('trips');
      // A single monotonic counter prevents a restored trip from reusing a stale
      // revision. It retains no deleted trip IDs. Requests run in queue order.
      const meta = tx.objectStore('metadata');
      const sequence = change && meta.get('revision');
      const original = source && store.get(source.tripId);
      const read = id === undefined ? store.getAll() : store.get(id);
      let result;
      // Read and compare inside the same write transaction, including across tabs.
      read.onsuccess = () => {
        try {
          if (change) {
            if (original) guard(original.result, source.revision);
            const revision = (sequence.result ?? 0) + 1;
            result = change(store, read.result, revision);
            meta.put(revision, 'revision');
          } else {
            result = read.result;
          }
        } catch (error) {
          // An interrupted IDB write may already have aborted the transaction.
          // Its onabort handler reports the storage error in that case.
          try { tx.abort(); } catch { return; }
          reject(error);
        }
      };
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(Object.assign(new Error('Could not save changes to local trip storage.'), {
        code: 'TRIP_STORAGE_ABORT',
      }));
    });
  }

  return {
    listTrips: () => transact(),
    loadTrip: async id => transact(validateId(id)),
    async duplicateTrip(source, options) {
      const copy = prepareTrip(await duplicateTrip(source, options), null);
      return transact(copy.tripId, (store, current, revision) => {
        guardCopy(current);
        copy.revision = revision;
        store.add(copy);
        return copy;
      }, source);
    },
    async saveTrip(trip, expectedRevision = null) {
      const copy = prepareTrip(trip, expectedRevision);
      return transact(copy.tripId, (store, current, revision) => {
        guard(current, expectedRevision);
        copy.revision = revision;
        store.put(copy);
        return copy;
      });
    },
    async deleteTrip(id, expectedRevision) {
      return transact(validateId(id), (store, current) => {
        guard(current, expectedRevision);
        store.delete(id);
        const metadata = store.transaction.objectStore('metadata');
        metadata.delete(journalKey(id));
        metadata.delete(shortlistKey(id));
        metadata.delete(scenariosKey(id));
      });
    },
  };
}
