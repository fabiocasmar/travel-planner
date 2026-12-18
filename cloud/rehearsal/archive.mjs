// Only the loopback rehearsal uses this in-memory collection of ordinary owner
// backups. The separate ticket detects accidental damage, not a hostile signer.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

const sha256 = text => createHash('sha256').update(text, 'utf8').digest('hex');
const kind = 'rehearsal-library';
const limit = 1_000_000;

function check(condition) {
  if (!condition) throw new Error('Invalid recovery archive.');
}

// Bind all trip operations to the phase's checkout. The harness itself runs
// from the candidate, even when the previous release opens the archive.
export async function archiveFor(local) {
  const { fromBackup, toBackup } = await import(local('src/domain/trips.mjs'));
  const { requireFields } = await import(local('src/domain/validation.mjs'));
  const { checkTrip } = await import(local('cloud/records.mjs'));

  function capture(trips) {
    const bytes = JSON.stringify({ kind, schemaVersion: 1, trips: trips.map(toBackup) });
    const records = trips.map(({ tripId, revision }) => ({ tripId, revision }));
    const ticket = { sha256: sha256(bytes), records };
    unpack(bytes, ticket);
    return { bytes, ticket };
  }

  // Check the entire batch, including the last entry, before a single insert.
  // No archive field specifies a user, a role, a collection or a destination.
  function unpack(bytes, ticket) {
    check(typeof bytes === 'string' && Buffer.byteLength(bytes) <= limit && sha256(bytes) === ticket.sha256);
    const data = JSON.parse(bytes);
    requireFields(data, ['kind', 'schemaVersion', 'trips']);
    check(data.kind === kind && data.schemaVersion === 1 && JSON.stringify(data) === bytes);
    check(Array.isArray(data.trips) && data.trips.length > 0 && data.trips.length === ticket.records.length);
    const used = new Set();
    const copies = data.trips.map((entry, index) => {
      const trip = checkTrip(fromBackup(entry));
      const { tripId, revision } = ticket.records[index];
      check(trip.tripId === tripId && !used.has(tripId));
      check(Number.isSafeInteger(revision) && revision > 0 && revision < Number.MAX_SAFE_INTEGER
        && entry.trip.revision === revision);
      check(JSON.stringify(toBackup(entry.trip)) === JSON.stringify(entry));
      used.add(tripId);
      return trip;
    });
    assert.deepEqual(data.trips.map(fromBackup), copies);
    return copies;
  }

  function verifyReader(bytes, ticket) {
    assert.throws(() => unpack(bytes.slice(0, -1), ticket), /archive/);
    for (const [problem, alter, expected] of [
      ['schema', entry => { entry.schemaVersion++; }, /Unsupported trip backup/],
      ['corruption', entry => { entry.trip.title = ''; }, /Invalid text field/],
    ]) {
      const data = JSON.parse(bytes);
      const last = data.trips.at(-1);
      alter(last);
      const changed = JSON.stringify(data);
      // Neither an outer checksum nor a later round trip may disguise a
      // reader that silently accepts an incompatible or damaged trip.
      assert.throws(() => fromBackup(last), expected, 'Backup reader accepted ' + problem);
      assert.throws(() => unpack(changed, { ...ticket, sha256: sha256(changed) }), expected);
    }
  }

  return { capture, unpack, verifyReader };
}
