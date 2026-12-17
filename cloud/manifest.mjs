import { randomUUID } from 'node:crypto';
import { digest } from './records.mjs';

// One document per owner. A change in either collection advances its own
// generation in the same transaction as the data, including guest writes.
export function marker(db, uid) {
  return db.collection('plannerManifests').doc(uid);
}

export function invalidate({ tx, db, ownerUid, uid }, ...collections) {
  const changes = Object.fromEntries(collections.map(key => [key, randomUUID()]));
  tx.set(marker(db, ownerUid ?? uid), changes, { merge: true });
}

function stamp(uid, collection, generation, pairs) {
  const sorted = [...pairs].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  // A summary without preparation counts can have the same revision as the upgraded
  // card. Invalidate old library snapshots without evicting private entries.
  const version = collection === 'trips' ? 3 : 1;
  return generation + '.' + digest([version, uid, collection, generation, sorted]);
}

function previous(uid, collection, manifest) {
  const { revisions, stamp: old } = manifest ?? {};
  if (!Array.isArray(revisions) || revisions.length > 4000 || typeof old !== 'string'
      || old.length > 128 || !revisions.every(pair => Array.isArray(pair) && pair.length === 2
        && typeof pair[0] === 'string' && pair[0].length <= 128
        && (typeof pair[1] === 'string' || Number.isSafeInteger(pair[1])))) return null;
  const generation = old.split('.')[0];
  if (old !== stamp(uid, collection, generation, revisions)) return null;
  const known = new Map(revisions);
  return known.size === revisions.length ? { known, generation } : null;
}

// A stamp only validates cache coherence. The caller must first authenticate
// the owner inside this transaction. Never accept document paths from a cache.
export async function refresh({ tx, uid, db }, collection, manifest, load, saved) {
  const known = previous(uid, collection, manifest);
  const generation = (saved ?? await tx.get(marker(db, uid))).get(collection) ?? 'initial';
  if (generation === known?.generation) {
    return { [collection]: [], stamp: manifest.stamp, removed: [], replace: false };
  }
  const rows = await load();
  const pairs = rows.map(row => [row.tripId ?? row.key, row.revision]);
  const changed = rows.filter((row, i) => known?.known.get(pairs[i][0]) !== row.revision);
  for (const [key] of pairs) known?.known.delete(key);
  return { [collection]: changed, removed: known ? [...known.known.keys()] : [], replace: !known,
    stamp: stamp(uid, collection, generation, pairs) };
}
