import { normalizePreferences } from '../domain/preferences.mjs';
import { validateId } from '../domain/validation.mjs';
import { readPrivate, savePrivate } from './cloud-private.mjs';

export function createPreferenceStorage() {
  const key = id => 'trip-' + validateId(id);
  return {
    hosted: true,
    getProfile: () => readPrivate('profile', {}),
    getTrip: id => readPrivate(key(id), {}),
    setProfile: value => savePrivate('profile', normalizePreferences(value)),
    setTrip: (id, value) => savePrivate(key(id), normalizePreferences(value)),
    deleteProfile: () => savePrivate('profile', {}),
    // Whole-trip deletion already removed this document atomically.
    deleteTrip: id => Object.keys(readPrivate(key(id), {})).length ? savePrivate(key(id), {}) : undefined,
  };
}
