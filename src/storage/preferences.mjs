import { normalizePreferences } from '../domain/preferences.mjs';
import { validateId } from '../domain/validation.mjs';

// Resolve localStorage only on use. A browser that blocks it can still open the planner.
export function createPreferenceStorage(store, scope = location.protocol === 'file:' ? location.pathname : location.origin) {
  const prefix = 'travel-planner:preferences:v1:' + scope + ':';
  const profile = prefix + 'profile';
  const trip = id => prefix + 'trip:' + validateId(id);
  const storage = () => store ?? localStorage;

  function read(key) {
    try {
      const raw = storage().getItem(key);
      return raw === null ? {} : normalizePreferences(JSON.parse(raw));
    } catch {
      throw new Error('Could not read local preferences.');
    }
  }

  function write(key, value) {
    const fields = normalizePreferences(value);
    if (Object.keys(fields).length) storage().setItem(key, JSON.stringify(fields));
    else storage().removeItem(key);
  }

  return {
    getProfile: () => read(profile),
    setProfile: value => write(profile, value),
    deleteProfile: () => storage().removeItem(profile),
    getTrip: id => read(trip(id)),
    setTrip: (id, value) => write(trip(id), value),
    deleteTrip: id => storage().removeItem(trip(id)),
  };
}
