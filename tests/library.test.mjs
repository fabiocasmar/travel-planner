import assert from 'node:assert/strict';
import test from 'node:test';
import { openTaskCount } from '../src/domain/checklist.mjs';
import { departures, visibleTrips } from '../src/domain/library.mjs';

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

test('the final day remains upcoming and past unfinished trips stay separate from completed trips', () => {
  const source = [
    { ...trips[1], endDate: '2032-02-28' },
    { ...trips[1], tripId: 'active', endDate: '2032-02-29', planning: { stage: 'Preparing' } },
    { ...trips[1], tripId: 'continuing', endDate: '2032-03-01' },
    { ...trips[1], tripId: 'done', endDate: '2032-02-28', planning: { stage: 'Completed' } },
    { ...trips[1], tripId: 'hidden', endDate: '2032-02-28', planning: { archived: true } },
    trips[4],
  ];
  assert.deepEqual(ids({ filter: 'upcoming', sort: 'title' }, source), ['active', 'continuing']);
  assert.deepEqual(ids({ filter: 'past' }, source), ['past']);
  assert.deepEqual(ids({ filter: 'completed' }, source), ['done']);
  assert.deepEqual(ids({ filter: 'archived' }, source), ['hidden']);
  assert.deepEqual(ids({ filter: 'undated' }, source), ['idea']);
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

test('upcoming departures ignore trips already underway, resolve ties and use calendar dates', () => {
  const today = '2032-02-29';
  const rows = [{ ...trips[1], endDate: '2032-04-01' }, { ...trips[2], tripId: 'aaa' }, ...trips];
  const dates = list => departures(list, today).map(({ trip, days }) => [trip.tripId, days]);
  assert.deepEqual(dates(rows), [['aaa', 0], ['today', 0], ['future', 1]]);
  assert.deepEqual(dates(rows.reverse()), dates([...rows].reverse()));
  assert.deepEqual(dates([trips[4]]), []);
  assert.equal(departures([{ ...trips[3], startDate: '2031-03-10' }], '2031-03-08')[0].days, 2);
});

test('count open tasks and confirmed cancellation deadlines once without leaking labels', () => {
  const bookings = ['A', 'B', 'C'].map(reservationId => ({ reservationId, status: 'confirmed', deadline: '2031-01-01T09:00' }));
  const checklist = [{ status: 'open' }, { status: 'done' }, { status: 'waived', reservationId: 'A' },
    { status: 'open', reservationId: 'B' }];
  assert.equal(openTaskCount({ reservations: bookings, checklist }), 3);
  assert.equal(openTaskCount({}), 0);
});
