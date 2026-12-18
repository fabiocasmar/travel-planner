// Server only. Each deletion has its own ID, even when a backup later reuses
// the same trip ID. Keep the payload in one document so cleanup has no orphans.
import { randomUUID } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import { normalizePreferences } from '../src/domain/preferences.mjs';
import { validateJournal } from '../src/domain/journal.mjs';
import { validateScenarios } from '../src/domain/scenarios.mjs';
import { validateShortlist } from '../src/domain/shortlist.mjs';
import { requireFields } from '../src/domain/validation.mjs';
import { invalidate, marker } from './manifest.mjs';
import { validateOuting } from './outings.mjs';
import { checkTrip, digest } from './records.mjs';

const limit = 10;
const retentionDays = 30;
const lifetime = retentionDays * 86400000;
const maxBytes = 4000000;
const maxStored = 800000;
const validators = { journal: validateJournal, shortlist: validateShortlist, scenarios: validateScenarios };

function check(valid) {
  if (!valid) throw new TypeError('Invalid private recovery data.');
}

function size(valid) {
  if (!valid) throw Object.assign(new Error('Trip too large for Trash.'), { code: 'TRASH_SIZE' });
}

// Only the typed owner records can make the round trip. Never follow a stored
// reference, accept a replacement from the client or copy member files.
function validate({ trip, settings, options }) {
  const { tripId } = checkTrip(trip);
  const keys = ['trip-', 'weather-', 'operators-'].map(prefix => prefix + tripId);
  for (const [key, value] of Object.entries(settings)) {
    check(keys.includes(key));
    if (key === keys[0]) normalizePreferences(value);
    else validateOuting(key, value);
  }
  for (const [key, value] of Object.entries(options)) {
    check(Object.hasOwn(validators, key) && validators[key](value).tripId === tripId);
  }
}

export function packTrash(uid, trashId, deletedAt, snapshot) {
  requireFields(snapshot, ['trip', 'settings', 'options']);
  validate(snapshot);
  const data = Buffer.from(JSON.stringify(snapshot));
  size(data.length <= maxBytes);
  const payload = gzipSync(data);
  size(payload.length <= maxStored);
  return { title: snapshot.trip.title, deletedAt, payload, binding: digest([uid, trashId, deletedAt, snapshot]) };
}

export function unpackTrash(uid, trashId, record) {
  const { payload, title, deletedAt, binding } = record;
  check(Buffer.isBuffer(payload) && payload.length <= maxStored);
  let snapshot;
  try {
    snapshot = JSON.parse(gunzipSync(payload, { maxOutputLength: maxBytes }).toString('utf8'));
  } catch {
    check(false);
  }
  requireFields(snapshot, ['trip', 'settings', 'options']);
  check(binding === digest([uid, trashId, deletedAt, snapshot]) && snapshot.trip.title === title);
  validate(snapshot);
  return snapshot;
}

// The owner marker serializes capacity checks, including concurrent inserts
// into an empty collection. The library already reads it on warm visits.
async function open({ db, tx, uid }, now, state) {
  if (!state) await tx.get(marker(db, uid));
  const items = db.collection('plannerTrash').doc(uid).collection('items');
  const { docs } = await tx.get(items.select('title', 'deletedAt'));
  const entries = [], expired = [];
  for (const doc of docs) {
    const { title, deletedAt } = doc.data();
    check(Number.isSafeInteger(deletedAt));
    const expiresAt = deletedAt + lifetime;
    if (expiresAt <= now) expired.push(doc.ref);
    else entries.push({ trashId: doc.id, title, deletedAt, expiresAt });
  }
  entries.sort((a, b) => b.deletedAt - a.deletedAt);

  // Firestore requires all reads, including restore collision checks, first.
  function commit() {
    for (const ref of expired) tx.delete(ref);
    tx.set(marker(db, uid), { trashExpiresAt: entries.at(-1)?.expiresAt ?? null }, { merge: true });
  }
  return { items, entries, expired, commit };
}

export async function listTrash(scope, now, state) {
  const bin = await open(scope, now, state);
  if (bin.expired.length) bin.commit();
  return { entries: bin.entries, limit, retentionDays };
}

export async function archive(scope, now, { trip, partCount, settings, options, confirmedPermanent }) {
  const { db, tx, uid } = scope;
  const snapshot = {
    trip,
    settings: Object.fromEntries(settings.filter(doc => doc.get('value') !== undefined).map(doc => [doc.id, doc.get('value')])),
    options: Object.fromEntries(options.filter(doc => Object.hasOwn(validators, doc.id)).map(doc => [doc.id, doc.data()])),
  };
  const trashId = randomUUID();
  // Recheck the actual snapshot under the same transaction as revocation.
  // A full bin, validation error or stale client cannot bypass recovery.
  let data;
  try {
    size(partCount <= 480);
    data = packTrash(uid, trashId, now, snapshot);
  } catch (error) {
    if (error.code !== 'TRASH_SIZE' || confirmedPermanent !== true) throw error;
    await listTrash(scope, now);
    return;
  }
  if (confirmedPermanent) throw new TypeError('This trip fits in Trash. Use normal deletion.');
  const bin = await open(scope, now);
  if (bin.entries.length >= limit) throw Object.assign(new Error('Trash is full.'), { code: 'TRASH_FULL' });
  tx.create(bin.items.doc(trashId), data);
  bin.entries.unshift({ expiresAt: now + lifetime });
  bin.commit();
}

export async function takeFromTrash(scope, now, trashId, insert) {
  const { db, tx, uid } = scope;
  const bin = await open(scope, now);
  const index = bin.entries.findIndex(row => row.trashId === trashId);
  if (index < 0) {
    // Return the failure after commit so even a direct expired restore sweeps.
    if (bin.expired.length) bin.commit();
    return null;
  }
  const ref = bin.items.doc(trashId);
  const result = {};
  if (insert) {
    const { trip, settings, options } = unpackTrash(uid, trashId, (await tx.get(ref)).data());
    const { tripId } = await insert(trip);
    const entries = db.collection('plannerPrivate').doc(uid).collection('entries');
    for (const [key, value] of Object.entries(settings)) {
      tx.create(entries.doc(key), { key, value, revision: randomUUID() });
    }
    const comparisons = db.collection('trips').doc(tripId).collection('ownerOptions');
    for (const [key, value] of Object.entries(options)) {
      tx.create(comparisons.doc(key), { ...value, revision: randomUUID() });
    }
    invalidate(scope, 'entries');
    result.tripId = tripId;
  }
  tx.delete(ref);
  bin.entries.splice(index, 1);
  bin.commit();
  return result;
}
