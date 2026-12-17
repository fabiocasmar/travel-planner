import assert from 'node:assert/strict';
import test from 'node:test';
import { visibleTrips } from '../src/domain/library.mjs';

const trips = [
  { tripId: 'archived', title: 'Hill', startDate: '2032-04-01', planning: { stage: 'Completed', archived: true } },
  { tripId: 'past', title: 'Delta', startDate: '2032-02-28' },
  { tripId: 'today', title: 'Lake', startDate: '2032-02-29', destinations: ['Bay', 'Île Verte'] },
  { tripId: 'future', title: 'Bay', startDate: '2032-03-01', planning: { stage: 'Preparing' } },
  { tripId: 'idea', title: 'Lake', startDate: '', destinations: [] },
  { tripId: 'done', title: 'Arch', startDate: '2032-03-01', planning: { stage: 'Completed' } },
];
const ids = (options, source = trips) =>
  visibleTrips(source, { today: '2032-02-29', ...options }).map(trip => trip.tripId);

test('upcoming includes local departures today and respects explicit completion and archiving', () => {
  assert.deepEqual(ids({ filter: 'upcoming' }), ['today', 'future']);
  assert.deepEqual(ids({ filter: 'completed' }), ['done']);
  assert.deepEqual(ids({ filter: 'archived' }), ['archived']);
  assert.deepEqual(ids({ filter: 'undated' }), ['idea']);
  assert.deepEqual(ids({}), ['idea', 'past', 'today', 'future', 'done', 'archived']);
});

test('search matches names and all destinations across accents, duplicates and legacy summaries', () => {
  assert.deepEqual(ids({ query: '  LAke ' }), ['idea', 'today']);
  assert.deepEqual(ids({ query: 'ILE VER' }), ['today']);
  assert.deepEqual(ids({ query: 'bay', filter: 'undated' }), []);
  assert.deepEqual(ids({ query: 'bay', filter: 'upcoming' }), ['today', 'future']);
  assert.deepEqual(ids({ query: 'hill' }), ['archived']);
  assert.deepEqual(ids({ query: '  ' }, []), []);
});

test('date and title sorting keep undated trips and break exact ties by identity without reordering input', () => {
  const initial = structuredClone(trips);
  assert.deepEqual(ids({ sort: 'departure' }), ['past', 'today', 'done', 'future', 'archived', 'idea']);
  assert.deepEqual(ids({ sort: 'title' }), ['done', 'future', 'past', 'archived', 'today', 'idea']);
  const copy = { ...trips[2], tripId: 'another' };
  assert.deepEqual(ids({ sort: 'departure' }, [trips[2], copy]), ['another', 'today']);
  assert.deepEqual(ids({ sort: 'title' }, [copy, trips[2]]), ['another', 'today']);
  assert.deepEqual(trips, initial);
});
