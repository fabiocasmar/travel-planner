import { changeJournal, emptyJournal, validateJournal } from '../domain/journal.mjs';
import { journalKey, openDatabase } from './trips.mjs';

async function access({ tripId, revision }, edit) {
  const key = journalKey(tripId);
  const db = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(['trips', 'metadata'], edit ? 'readwrite' : 'readonly');
      const parent = tx.objectStore('trips').get(tripId);
      const metadata = tx.objectStore('metadata');
      const read = metadata.get(key);
      let result;
      read.onsuccess = () => {
        try {
          const book = validateJournal(read.result ?? emptyJournal(tripId));
          if (!parent.result || parent.result.revision !== revision || book.tripId !== tripId
              || (edit && book.revision !== edit.revision)) throw new Error('Journal changed.');
          result = edit ? changeJournal(parent.result, book, edit.change) : book;
          if (edit) metadata.put(result, key);
        } catch (error) {
          tx.abort();
          reject(error);
        }
      };
      tx.onabort = () => reject(new Error('Journal storage unavailable.'));
      tx.oncomplete = () => resolve(result);
    });
  } finally {
    db.close();
  }
}

export const readJournal = trip => access(trip);
export const writeJournal = (trip, revision, change) => access(trip, { revision, change: structuredClone(change) });
