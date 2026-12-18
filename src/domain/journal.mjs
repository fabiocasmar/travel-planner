import { endDateFor } from './trips.mjs';
import { requireFields, requiredText, validateId } from './validation.mjs';

export const maxEntries = 64;
export const maxReflection = 2000;
const regions = new Intl.DisplayNames('en', { type: 'region', fallback: 'none' });

export function emptyJournal(tripId) {
  return { tripId: validateId(tripId), revision: null, entries: [] };
}

function check(value) {
  if (!value) throw new TypeError('Check the journal entry and try again.');
}

function validateEntry(entry) {
  requireFields(entry, ['entryId', 'date', 'reflection', 'favorite', 'country', 'visitId']);
  validateId(entry.entryId);
  endDateFor(entry.date, 1);
  check(typeof entry.favorite === 'boolean' && typeof entry.country === 'string');
  if (entry.country && (!/^[A-Z]{2}$/.test(entry.country) || entry.country === 'ZZ' || !regions.of(entry.country))) {
    throw new TypeError('Use a recognized two-letter country or region code, or leave it blank.');
  }
  if (entry.visitId !== null) validateId(entry.visitId);
  else check(!entry.favorite && !entry.country);
  if (!entry.favorite || entry.reflection !== '') requiredText(entry.reflection, maxReflection);
}

// Journal storage is separate from trip parts and backup validation.
// A removed visit must not make the owner's other entries unreadable.
export function validateJournal(journal) {
  requireFields(journal, ['tripId', 'revision', 'entries']);
  validateId(journal.tripId);
  if (journal.revision !== null) validateId(journal.revision);
  check(Array.isArray(journal.entries) && journal.entries.length <= maxEntries);
  check(journal.revision !== null || journal.entries.length === 0);
  const seen = new Set();
  for (const entry of journal.entries) {
    validateEntry(entry);
    check(!seen.has(entry.entryId));
    seen.add(entry.entryId);
  }
  return journal;
}

export function changeJournal(trip, current, change) {
  check(validateJournal(current).tripId === trip.tripId);
  const remove = change.type === 'delete';
  requireFields(change, ['type', remove ? 'entryId' : 'entry']);
  check(['add', 'edit', 'unlink', 'delete'].includes(change.type));
  const entries = [...current.entries];
  const id = validateId(remove ? change.entryId : change.entry.entryId);
  const index = entries.findIndex(entry => entry.entryId === id);
  check((index < 0) === (change.type === 'add'));
  if (remove) entries.splice(index, 1);
  else {
    const entry = structuredClone(change.entry);
    validateEntry(entry);
    const previous = entries[index];
    // Older forms could send an implicit unlink when a visit moved.
    // Only an explicit unlink may convert a linked entry to a reflection.
    check((change.type === 'unlink') === Boolean(previous?.visitId && entry.visitId === null));
    const retained = previous?.visitId === entry.visitId && previous.date === entry.date;
    if (entry.visitId && !retained && !trip.visitFacts?.some(fact =>
      fact.visitId === entry.visitId && fact.actualDate === entry.date)) {
      throw new TypeError('Choose a confirmed visit and its actual date.');
    }
    if (entry.country && entries.some(other => other.entryId !== entry.entryId &&
      other.visitId === entry.visitId && other.date === entry.date && other.country && other.country !== entry.country)) {
      throw new TypeError('Another entry lists a different country or region for this visit. Check the entries first.');
    }
    if (index >= 0) entries[index] = entry;
    else entries.push(entry);
  }
  // Keep a fresh revision even for an empty book. An old editor cannot
  // recreate a deleted entry or insert an obsolete first entry.
  return validateJournal({ tripId: trip.tripId, revision: crypto.randomUUID(), entries });
}
