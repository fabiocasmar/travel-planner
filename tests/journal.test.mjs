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

test('journal changes accept only assigned two-letter codes regardless of display names', () => {
  const trip = journalTrip();
  const entry = reflection(trip);
  for (const country of ['XA', 'XB', 'EU', 'EZ', 'UN', 'QO', 'AA', 'QM', 'QZ', 'XK', 'XZ', 'ZZ', 'UK', 'SU', 'pt', 'P']) {
    assert.throws(() => add(trip, { ...entry, country }), /country or region/, country);
  }
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const accepted = [];
  for (const first of alphabet) for (const second of alphabet) {
    const country = first + second;
    try {
      add(trip, { ...entry, country });
      accepted.push(country);
    } catch (error) { assert.match(error.message, /country or region/); }
  }
  assert.equal(accepted.length, 249);
  for (const code of ['AD', 'AX', 'BQ', 'CW', 'FR', 'GB', 'PT', 'SS', 'TW', 'ZW']) assert.ok(accepted.includes(code));
  assert.deepEqual(add(trip, { ...entry, country: '' }).entries[0].country, '');
});

test('a legacy country survives unrelated edits, remains correctable and never counts as a country', () => {
  const trip = journalTrip();
  const old = { ...reflection(trip), country: 'EU', reflection: '  Original\r\ntext  ' };
  const book = { tripId: trip.tripId, revision: 'legacy', entries: [old] };
  const edit = (current, patch) => changeJournal(trip, current, {
    type: 'edit', entry: { ...current.entries[0], ...patch },
  });
  assert.equal(validateJournal(book), book);
  const summary = recap(trip, book);
  assert.equal(summary.favorites, 1);
  assert.deepEqual(summary.countries, []);
  assert.equal(personalStats([{ trip, journal: book }]).missingCountries, 2);
  const kept = edit(book, { favorite: false });
  assert.deepEqual(kept.entries, [{ ...old, favorite: false }]);
  assert.deepEqual(book.entries, [old]);
  assert.throws(() => edit(kept, { country: 'UN' }), /country or region/);
  assert.throws(() => edit(kept, { visitId: trip.visitFacts[1].visitId, date: trip.visitFacts[1].actualDate }),
    /country or region/);
  const newer = add(trip, reflection(trip), kept);
  assert.deepEqual(recap(trip, newer).countries, ['PT']);
  const corrected = edit(newer, { country: 'PT' });
  assert.deepEqual(corrected.entries[0], { ...old, country: 'PT', favorite: false });
  assert.deepEqual(personalStats([{ trip, journal: corrected }]).countries, ['PT']);
  assert.equal(edit(kept, { country: '' }).entries[0].country, '');
  assert.throws(() => edit(corrected, { country: 'EU' }), /country or region/);
});
