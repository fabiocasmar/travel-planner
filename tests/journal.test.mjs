import assert from 'node:assert/strict';
import test from 'node:test';
import { journalTrip, largeJournalTrip, reflection } from './journal-fixture.mjs';
import { changeJournal, emptyJournal, validateJournal } from '../src/domain/journal.mjs';
import { personalStats, recap, redactedRecap, StatisticsSelectionError } from '../src/domain/travel-stats.mjs';
import { duplicateTrip, setPlanning } from '../src/domain/ideas.mjs';
import { addExpense, createTrip, toBackup } from '../src/domain/trips.mjs';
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
  assert.throws(() => personalStats([a, a]), StatisticsSelectionError);
  assert.throws(() => personalStats([]));
  assert.throws(() => personalStats([{ ...a, trip: setPlanning(first, { stage: 'Planning' }) }]));
});

test('journal statistics check the exact net limit per currency after refunds', () => {
  const source = trip => ({ trip, journal: emptyJournal(trip.tripId) });
  const large = source(largeJournalTrip());
  const small = source(journalTrip());
  const separate = source(journalTrip('Hills', 'JPY'));
  assert.deepEqual(personalStats([large, separate]).spending, [
    { currency: 'EUR', amountMinor: Number.MAX_SAFE_INTEGER - 200 },
    { currency: 'JPY', amountMinor: 1000 },
  ]);
  const exact = createTrip({ title: 'Remainder', currency: 'EUR', startDate: '2032-06-07', endDate: '2032-06-07' });
  const remainder = addExpense(exact, exact.days[0].dayId, { description: 'Fare', amountMinor: 200 });
  const limit = personalStats([large, source(setPlanning(remainder, { stage: 'Completed' }))]);
  assert.deepEqual(limit.spending, [{ currency: 'EUR', amountMinor: Number.MAX_SAFE_INTEGER }]);
  assert.throws(() => personalStats([large, small]), StatisticsSelectionError);
  assert.deepEqual(personalStats([small]).spending, [{ currency: 'EUR', amountMinor: 1000 }]);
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

for (const state of ['removal', 'a date change']) test('an unmatched journal link survives a reflection edit after ' + state, () => {
  const trip = journalTrip();
  const entry = reflection(trip);
  const book = add(trip, entry);
  const changed = structuredClone(trip);
  if (state === 'removal') changed.visitFacts.shift();
  else changed.visitFacts[0].actualDate = trip.days[1].date;
  const updated = { ...entry, reflection: '  Favorite · <Gallery>  ' };
  const edited = changeJournal(changed, book, { type: 'edit', entry: updated });
  assert.deepEqual(edited.entries, [updated]);
  assert.deepEqual(book.entries, [entry]);
  assert.equal(recap(changed, edited).favorites, 0);
  assert.deepEqual(personalStats([{ trip: changed, journal: edited }]).countries, []);
  assert.equal(recap(trip, edited).favorites, 1);
  assert.deepEqual(personalStats([{ trip, journal: edited }]).countries, ['PT']);
  assert.doesNotMatch(JSON.stringify(redactedRecap(trip)), /Favorite|Gallery|PT/);
  const favoriteOnly = changeJournal(changed, edited, { type: 'edit', entry: { ...updated, reflection: '' } });
  assert.equal(favoriteOnly.entries[0].favorite, true);

  for (const patch of [{ date: '2033-01-01' }, { visitId: 'another' }]) {
    assert.throws(() => changeJournal(changed, book, { type: 'edit', entry: { ...entry, ...patch } }), /confirmed visit/);
  }
  assert.throws(() => add(changed, { ...entry, entryId: crypto.randomUUID() }, book), /confirmed visit/);
  const { visitId, actualDate: date } = changed.visitFacts.at(-1);
  const relinked = changeJournal(changed, book, { type: 'edit', entry: { ...entry, visitId, date } });
  assert.equal(recap(changed, relinked).favorites, 1);
});

test('an existing journal link requires an explicit unlink, with a nonempty reflection', () => {
  const trip = journalTrip();
  const entry = reflection(trip);
  const book = add(trip, entry);
  const detached = { ...entry, visitId: null, country: '', favorite: false };
  assert.throws(() => changeJournal(trip, book, { type: 'edit', entry: detached }));
  assert.throws(() => changeJournal(trip, book, { type: 'unlink', entry }));
  assert.throws(() => changeJournal(trip, book, { type: 'unlink', entry: { ...detached, reflection: '' } }));
  const result = changeJournal(trip, book, { type: 'unlink', entry: detached });
  assert.deepEqual(result.entries, [detached]);
  assert.deepEqual(book.entries, [entry]);
  assert.throws(() => changeJournal(trip, result, { type: 'unlink', entry: detached }));
});
