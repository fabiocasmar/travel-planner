import { emptyShortlist, validateShortlist } from '../domain/shortlist.mjs';
import { openDatabase, shortlistKey } from './trips.mjs';

// Keep the parent existence check and both revision checks in the write transaction.
// The separate metadata key stays outside the trip and its backups.
async function transact(tripId, tripRevision, next) {
  const key = shortlistKey(tripId);
  const db = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(['trips', 'metadata'], next ? 'readwrite' : 'readonly');
      const metadata = tx.objectStore('metadata');
      const parent = tx.objectStore('trips').get(tripId);
      const read = metadata.get(key);
      let result;
      read.onsuccess = () => {
        try {
          if (!parent.result || (tripRevision !== undefined && tripRevision !== parent.result.revision)) {
            throw new Error('The trip changed or was removed. Reopen the trip and try again.');
          }
          const current = validateShortlist(read.result ?? emptyShortlist(tripId));
          if (current.tripId !== tripId) throw new Error('Could not match this shortlist to the trip.');
          if (next && current.revision !== next.revision) {
            throw new Error('This shortlist changed elsewhere. Close it and reopen the comparison.');
          }
          result = next ? { ...next, revision: crypto.randomUUID() } : current;
          if (next) metadata.put(result, key);
        } catch (error) {
          tx.abort();
          reject(error);
        }
      };
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(new Error('Could not access the local shortlist. Check browser storage.'));
    });
  } finally {
    db.close();
  }
}

export function loadShortlist(tripId, tripRevision) {
  return transact(tripId, tripRevision);
}

export function saveShortlist(list, tripRevision) {
  if (!Number.isSafeInteger(tripRevision)) throw new Error('Reopen the trip first.');
  return transact(list.tripId, tripRevision, structuredClone(validateShortlist(list)));
}
