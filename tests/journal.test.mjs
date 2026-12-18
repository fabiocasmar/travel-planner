import assert from 'node:assert/strict';
import test from 'node:test';
import { journalTrip, reflection } from './journal-fixture.mjs';
import { changeJournal, emptyJournal, validateJournal } from '../src/domain/journal.mjs';
import { personalStats, recap, redactedRecap } from '../src/domain/travel-stats.mjs';
import { duplicateTrip, setPlanning } from '../src/domain/ideas.mjs';
import { createTrip, toBackup } from '../src/domain/trips.mjs';
import { placeTemplate } from '../src/domain/wrap-up.mjs';

const add = (trip, entry, book = emptyJournal(trip.tripId)) => changeJournal(trip, book, { type: 'add', entry });

test('private journal keeps entry dates and favorites bound only to confirmed stops', () => {
  const trip = journalTrip();
  const entry = reflection(trip);
  const first = add(trip, entry);
  assert.equal(first.entries.length, 1);
  assert.throws(() => add(trip, { ...entry, date: '2032-02-30' }));
  assert.throws(() => add(trip, { ...entry, date: trip.days[1].date }));
  assert.throws(() => add(trip, { ...entry, visitId: trip.days[1].visits[1].visitId }));
  assert.throws(() => add(trip, { ...entry, country: 'ZZ' }));
  assert.throws(() => add(trip, { ...entry, visitId: null }));
  assert.throws(() => add(trip, { ...entry, reflection: 'x'.repeat(2001) }));
  assert.throws(() => add(trip, entry, first));
  assert.throws(() => validateJournal({ ...first, internal: 'unknown' }));
  assert.throws(() => add(trip, entry, emptyJournal('elsewhere')));
  const free = add(trip, { ...entry, favorite: false, country: '', visitId: null });
  assert.equal(free.entries[0].reflection, 'Hidden memory');
  const second = changeJournal(trip, first, { type: 'edit', entry: { ...entry, reflection: 'New thought' } });
  assert.notEqual(second.revision, first.revision);
  assert.equal(first.entries[0].reflection, 'Hidden memory');
  const removed = changeJournal(trip, second, { type: 'delete', entryId: entry.entryId });
  assert.deepEqual(removed.entries, []);
  assert.throws(() => changeJournal(trip, removed, { type: 'edit', entry }));
  assert.throws(() => changeJournal(trip, removed, { type: 'delete', entryId: entry.entryId }));
  assert.equal(recap(trip, removed).favorites, 0);
});

test('confirmed visits, favorite places and net spending exclude plans, free text and deleted memories', async () => {
  const trip = journalTrip();
  const journal = add(trip, reflection(trip));
  const summary = recap(trip, journal);
  assert.equal(summary.visits.length, 2);
  assert.equal(summary.places, 1);
  assert.equal(summary.favorites, 1);
  assert.equal(summary.spentMinor, 1000);
  assert.deepEqual(summary.countries, ['PT']);
  assert.doesNotMatch(JSON.stringify(summary), /Private|Hidden|Unconfirmed/);
  const publicView = redactedRecap(trip);
  assert.deepEqual(publicView, { confirmedVisits: 2, distinctPlaces: 1, visitDays: 2 });
  assert.doesNotMatch(JSON.stringify(publicView), /Gallery|Bay|Memory|2032|PT|EUR|Private|Hidden|Unconfirmed/);
  const copy = await duplicateTrip(trip, { title: 'New', tasks: true, estimates: true, locations: true, startDate: '' });
  for (const data of [toBackup(trip), placeTemplate(trip), copy]) {
    assert.doesNotMatch(JSON.stringify(data), /Hidden memory|journal|favorite/i);
  }
  assert.throws(() => recap(copy, journal));
});

test('personal history combines only chosen completed trips, with separate currencies and missing countries', () => {
  const first = journalTrip(), second = journalTrip('Hills', 'JPY');
  second.days[0].visits[0].placeId = first.days[0].visits[0].placeId;
  second.days[1].visits[0].placeId = first.days[0].visits[0].placeId;
  const a = { trip: first, journal: add(first, reflection(first)) };
  const b = { trip: second, journal: emptyJournal(second.tripId) };
  const history = personalStats([a, b]);
  assert.equal(history.trips, 2);
  assert.equal(history.visits, 4);
  assert.equal(history.places, 1);
  assert.equal(history.days, 2);
  assert.equal(history.favorites, 1);
  assert.deepEqual(history.countries, ['PT']);
  assert.equal(history.missingCountries, 3);
  assert.deepEqual(history.spending, [{ currency: 'EUR', amountMinor: 1000 }, { currency: 'JPY', amountMinor: 1000 }]);
  assert.doesNotMatch(JSON.stringify(history), /Private|Hidden|Gallery|Unconfirmed|2032/);
  assert.throws(() => personalStats([a, a]));
  assert.throws(() => personalStats([]));
  assert.throws(() => personalStats([{ ...a, trip: setPlanning(first, { stage: 'Planning' }) }]));
});

test('unconfirmed links never become highlights, and repeated entries cannot contradict one visit’s country', () => {
  const trip = journalTrip();
  const entry = reflection(trip);
  const first = add(trip, entry);
  const repeated = add(trip, { ...entry, entryId: crypto.randomUUID() }, first);
  assert.equal(recap(trip, repeated).favorites, 1);
  const unconfirmed = { ...trip, visitFacts: trip.visitFacts.slice(1) };
  const summary = recap(unconfirmed, first);
  assert.deepEqual(summary.countries, []);
  assert.equal(summary.favorites, 0);
  assert.equal(summary.visits.length, 1);
  const removed = changeJournal(unconfirmed, first, { type: 'delete', entryId: entry.entryId });
  assert.deepEqual(removed.entries, []);
  assert.throws(() => add(trip, { ...entry, entryId: crypto.randomUUID(), country: 'DE' }, first), /country/i);
});

test('history counts absent currency separately, enforces limits and never merges places by label', () => {
  const noCurrency = setPlanning(createTrip({ title: 'Empty' }), { stage: 'Completed' });
  const source = trip => ({ trip, journal: emptyJournal(trip.tripId) });
  const result = personalStats([noCurrency, journalTrip(), journalTrip()].map(source));
  assert.equal(result.unknownCurrency, 1);
  assert.equal(result.places, 2);
  assert.equal(result.visits, 4);
  assert.deepEqual(result.spending, [{ currency: 'EUR', amountMinor: 2000 }]);
  assert.throws(() => personalStats(Array.from({ length: 13 }, () => source(journalTrip()))));
  const trip = journalTrip();
  let journal = emptyJournal(trip.tripId);
  for (let i = 0; i < 64; i++) journal = add(trip, reflection(trip), journal);
  assert.throws(() => add(trip, reflection(trip), journal));
});
