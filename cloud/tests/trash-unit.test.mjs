import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { createTrip } from '../../src/domain/trips.mjs';
import { packTrash, unpackTrash } from '../trash.mjs';

const trip = { ...createTrip({ title: 'Seaside' }), revision: 1 };
const snapshot = { trip, settings: { ['trip-' + trip.tripId]: { interests: 'Walking' } }, options: {} };

test('private snapshots bind one trip to this owner, deletion ID, title and deletion time', () => {
  const record = packTrash('owner', 'one', 5, snapshot);
  assert.deepEqual(unpackTrash('owner', 'one', record), snapshot);
  for (const [uid, id, changes] of [['other', 'one', {}], ['owner', 'two', {}],
    ['owner', 'one', { deletedAt: 6 }], ['owner', 'one', { title: 'Swapped' }]]) {
    assert.throws(() => unpackTrash(uid, id, { ...record, ...changes }), /Invalid private recovery/);
  }
});

test('other-trip settings, invalid owner options and access records cannot enter a snapshot', () => {
  for (const patch of [{ settings: { 'trip-another': {} } }, { settings: { profile: {} } },
    { options: { scenarios: { tripId: 'another', revision: null, selected: null, scenarios: [] } } },
    { options: { assistantGrants: {} } }, { members: {} }, { invitations: {} }, { privateFiles: [] }]) {
    assert.throws(() => packTrash('owner', 'one', 5, { ...snapshot, ...patch }));
  }
});

test('archive limits cover both expanded and compressed data, even with multibyte input', () => {
  for (const destinations of [Array(9000).fill('山'.repeat(150)),
    Array.from({ length: 9000 }, () => randomBytes(105).toString('base64url'))]) {
    assert.throws(() => packTrash('owner', 'one', 5, { ...snapshot, trip: { ...trip, destinations } }),
      { code: 'TRASH_SIZE' });
  }
});

test('Trash preserves a previously accepted journal code and the exact original entry', () => {
  const entry = { entryId: 'first', date: '2032-06-07', reflection: '  Old text\r\n', favorite: true,
    country: 'XA', visitId: 'former' };
  const options = { journal: { tripId: trip.tripId, revision: 'prior', entries: [entry] } };
  const prior = { ...snapshot, options };
  const packed = packTrash('owner', 'one', 5, prior);
  assert.deepEqual(unpackTrash('owner', 'one', packed), prior);
  for (const country of ['ZZ', 'XX', 'AAA', ' ', 'PT\n']) {
    assert.throws(() => packTrash('owner', 'one', 5, {
      ...snapshot, options: { journal: { ...options.journal, entries: [{ ...entry, country }] } },
    }));
  }
});
