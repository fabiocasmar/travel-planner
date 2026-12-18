// Only the loopback rehearsal uses this in-memory collection of ordinary owner
// backups. The separate ticket detects accidental damage, not a hostile signer.
import { createHash } from 'node:crypto';
import { fromBackup, toBackup } from '../../src/domain/trips.mjs';
import { requireFields } from '../../src/domain/validation.mjs';
import { checkTrip } from '../records.mjs';

const sha256 = text => createHash('sha256').update(text, 'utf8').digest('hex');
const kind = 'rehearsal-library';
const limit = 1_000_000;

function check(condition) {
  if (!condition) throw new Error('Invalid recovery archive.');
}

export function capture(trips) {
  const bytes = JSON.stringify({ kind, schemaVersion: 1, trips: trips.map(toBackup) });
  const records = trips.map(({ tripId, revision }) => ({ tripId, revision }));
  const ticket = { sha256: sha256(bytes), records };
  unpack(bytes, ticket);
  return { bytes, ticket };
}

// Check the entire batch, including the last entry, before a single insert.
// No archive field specifies a user, a role, a collection or a destination.
export function unpack(bytes, ticket) {
  check(typeof bytes === 'string' && Buffer.byteLength(bytes) <= limit && sha256(bytes) === ticket.sha256);
  const data = JSON.parse(bytes);
  requireFields(data, ['kind', 'schemaVersion', 'trips']);
  check(data.kind === kind && data.schemaVersion === 1 && JSON.stringify(data) === bytes);
  check(Array.isArray(data.trips) && data.trips.length > 0 && data.trips.length === ticket.records.length);
  const used = new Set();
  return data.trips.map((entry, index) => {
    const trip = checkTrip(fromBackup(entry));
    const { tripId, revision } = ticket.records[index];
    check(trip.tripId === tripId && !used.has(tripId));
    check(Number.isSafeInteger(revision) && revision > 0 && revision < Number.MAX_SAFE_INTEGER
      && entry.trip.revision === revision);
    check(JSON.stringify(toBackup(entry.trip)) === JSON.stringify(entry));
    used.add(tripId);
    return trip;
  });
}
