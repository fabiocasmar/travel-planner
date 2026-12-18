import { changeJournal, emptyJournal, validateJournal } from '../src/domain/journal.mjs';
import { requireFields, validateId } from '../src/domain/validation.mjs';
import { readSharedPlan } from './plans.mjs';

// This document is never part of a trip version, shared snapshot or
// assistant context. Only an authenticated owner can read or mutate it.
export function journalRequest(access, ownerUid, { uid, token }, input) {
  if (uid !== ownerUid) throw new Error('Trip access denied.');
  const editing = Object.hasOwn(input, 'change');
  requireFields(input, ['action', 'tripId', 'tripRevision', ...(editing ? ['revision', 'change'] : [])]);
  const id = validateId(input.tripId);
  return access.withTrip(token, id, 'owner', async scope => {
    if (scope.uid !== ownerUid || scope.role !== 'owner') throw new Error('Trip access denied.');
    const { tx, trip } = scope;
    if (scope.tripRevision !== input.tripRevision) throw new Error('Trip changed.');
    const target = trip.collection('ownerOptions').doc('journal');
    const book = validateJournal((await tx.get(target)).data() ?? emptyJournal(id));
    if (book.tripId !== id) throw new Error('Trip access denied.');
    if (!editing) return book;
    if (book.revision !== input.revision) throw new Error('Journal changed.');
    const { value } = await readSharedPlan(scope);
    const updated = changeJournal(value, book, input.change);
    if (Buffer.byteLength(JSON.stringify(updated)) > 800000) throw new TypeError('Journal too large.');
    tx.set(target, updated);
    return updated;
  });
}
