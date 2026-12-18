import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizePreferences, selectPreferences } from '../src/domain/preferences.mjs';
import { createPreferenceStorage } from '../src/storage/preferences.mjs';

test('skipping setup or leaving fields blank gives a draft no defaults', () => {
  assert.deepEqual(normalizePreferences({}), {});
  assert.deepEqual(normalizePreferences({ departureCity: ' ', homeCurrency: '', familySuggestions: false }), {});
  assert.deepEqual(selectPreferences({ pace: 'Relaxed', familySuggestions: true }, []), {});
});

test('an explicit selection only copies the displayed fields, including separate family consent', () => {
  const profile = {
    departureCity: 'Harbor', departureAirports: 'AAA, BBB', language: 'Spanish',
    homeCurrency: 'jpy', typicalBudget: 'Midrange', interests: 'Hiking',
    meals: 'Vegetarian', accommodation: 'Hostels', transport: 'Rail', pace: ' Gentle ',
    accessibility: 'Step-free', weatherComfort: 'Warm', packing: 'Carry-on',
    ageRanges: 'Adults', restWindows: '12:00–13:00', cashAvailabilityDates: '2040-02-29, 2040-03-01',
    familySuggestions: true,
  };
  const selected = selectPreferences(profile, ['pace', 'homeCurrency', 'ageRanges']);
  assert.deepEqual(selected, { pace: 'Gentle', homeCurrency: 'JPY', ageRanges: 'Adults' });
  selected.pace = 'Fast';
  assert.equal(profile.pace, ' Gentle ');
  assert.deepEqual(selectPreferences(profile, ['familySuggestions']), { familySuggestions: true });
  assert.deepEqual(normalizePreferences(profile), { ...profile, pace: 'Gentle', homeCurrency: 'JPY' });
});

test('invalid input and fields outside the preview are rejected', () => {
  for (const invalid of [
    null, [], { meals: ['All'] }, { pace: 'x'.repeat(501) },
    { homeCurrency: 'unknown' }, { cashAvailabilityDates: '2039-02-29' },
    { familySuggestions: 'true' }, { profile: {} }, { tripId: 'a' }, { constructor: 'x' },
    JSON.parse('{"__proto__":"x"}'),
  ]) {
    assert.throws(() => normalizePreferences(invalid), TypeError);
  }
  assert.throws(() => selectPreferences({ pace: 'Easy' }, ['accessibility']), TypeError);
  assert.throws(() => selectPreferences({}, ['constructor']), TypeError);
});

// Exercise the adapter across instances sharing the same key-value store.
function keyValueStore() {
  const records = new Map();
  return {
    getItem: key => records.get(key) ?? null,
    setItem: (key, value) => records.set(key, String(value)),
    removeItem: key => records.delete(key),
  };
}

test('profile edits, trip edits and deletion never change the other copies after reopening', () => {
  const records = keyValueStore();
  const local = createPreferenceStorage(records, 'planner');
  assert.deepEqual(local.getProfile(), {});
  local.setProfile({ pace: 'Gentle', interests: 'Outdoors' });
  const selection = selectPreferences(local.getProfile(), ['pace']);
  local.setTrip('one', selection);
  local.setTrip('two', selection);
  selection.pace = 'Later';
  local.setTrip('one', { pace: 'Active' });
  local.setProfile({ pace: 'Fast' });
  const reopened = createPreferenceStorage(records, 'planner');
  assert.deepEqual(reopened.getTrip('one'), { pace: 'Active' });
  assert.deepEqual(reopened.getTrip('two'), { pace: 'Gentle' });
  assert.deepEqual(reopened.getProfile(), { pace: 'Fast' });
  assert.deepEqual(reopened.getTrip('profile'), {});
  assert.deepEqual(createPreferenceStorage(records, 'separate').getProfile(), {});
  reopened.deleteProfile();
  assert.deepEqual(local.getProfile(), {});
  assert.deepEqual(local.getTrip('two'), { pace: 'Gentle' });
  reopened.deleteTrip('two');
  assert.deepEqual(local.getTrip('two'), {});
  assert.deepEqual(local.getTrip('one'), { pace: 'Active' });
});

test('an invalid update leaves valid preferences intact and errors do not expose input', () => {
  const local = createPreferenceStorage(keyValueStore(), 'planner');
  local.setTrip('one', { meals: 'Vegetarian' });
  assert.throws(() => local.setTrip('one', { privateNotes: 'sensitive' }), TypeError);
  assert.throws(() => local.getTrip('../one'), TypeError);
  assert.deepEqual(local.getTrip('one'), { meals: 'Vegetarian' });
  const damaged = createPreferenceStorage({ getItem: () => 'sensitive' }, 'planner');
  assert.throws(() => damaged.getProfile(), error => !error.message.includes('sensitive'));
});

test('cash date formatting cannot turn a valid record into unreadable data on reload', () => {
  const store = createPreferenceStorage(keyValueStore(), 'planner');
  const dates = Array(45).fill('2040-01-03').join(',');
  store.setProfile({ cashAvailabilityDates: dates });
  assert.deepEqual(store.getProfile().cashAvailabilityDates.split(/, */), dates.split(','));
});

test('comparison fields are free text and reject lists, including empty lists', () => {
  for (const key of ['pace', 'accessibility', 'interests', 'meals', 'transport', 'accommodation']) {
    const text = { [key]: 'Train' };
    assert.deepEqual(normalizePreferences(text), text);
    assert.deepEqual(normalizePreferences({ [key]: '   ' }), {});
    for (const value of [[], ['art', 'food']]) {
      assert.throws(() => normalizePreferences({ [key]: value }), TypeError);
    }
  }
});
