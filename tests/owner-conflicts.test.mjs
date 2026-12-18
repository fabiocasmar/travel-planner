import assert from 'node:assert/strict';
import test from 'node:test';
import { compareFields, locateDraft, unsavedInput } from '../src/domain/owner-conflicts.mjs';
import { addVisit, addExpense, createTrip } from '../src/domain/trips.mjs';

const fields = values => Object.entries(values).map(([name, value]) => ({ name, value }));

test('only reviewed differences replace fresh values, including explicit clears and false', () => {
  const base = fields({ name: 'A', note: 'Old', fixed: true, location: 'Bay', time: '', mode: 'walk' });
  const mine = fields({ name: 'B', note: '', fixed: false, location: 'Bay', time: '12:00', mode: 'walk' });
  const latest = fields({ name: 'C', note: 'Old', fixed: true, location: 'Sea', time: '12:00', mode: 'walk' });
  const review = compareFields(base, mine, latest);
  assert.deepEqual(review.rows.map(row => row.name), ['name', 'note', 'fixed', 'location', 'time']);
  assert.deepEqual(review.rows.filter(row => row.conflict).map(row => row.name), ['name']);
  assert.deepEqual(review.patch(new Set()), fields({ note: '', fixed: false }));
  assert.deepEqual(review.patch(new Set(['name'])), fields({ name: 'B', note: '', fixed: false }));
});

test('changing split does not silently erase a concurrent budget owner change', () => {
  const base = fields({ split: 'one', budgetOwnerId: 'first' });
  const mine = fields({ split: 'exact', 'exact-first': '1', 'exact-second': '2' });
  const latest = fields({ split: 'one', budgetOwnerId: 'second' });
  const review = compareFields(base, mine, latest);
  assert.deepEqual(review.patch(new Set()), []);
  assert.deepEqual(review.patch(new Set(['split'])), mine);
});

test('a moved, completed or missing activity and a missing day cannot be edited by a stale form', () => {
  const original = createTrip({ title: 'Trip', relativeDays: 2 });
  const [first, second] = original.days;
  const trip = addVisit(original, first.dayId, { name: 'Walk' });
  const itemId = trip.days[0].visits[0].visitId;
  const draft = { tripId: trip.tripId, kind: 'activity', dayId: first.dayId, itemId };
  assert.equal(locateDraft(draft, trip).item.visitId, itemId);
  assert.ok(locateDraft(draft, original).blocked);
  assert.ok(locateDraft({ ...draft, dayId: second.dayId }, trip).blocked);
  assert.ok(locateDraft({ ...draft, dayId: 'missing', itemId: null }, trip).blocked);
  assert.ok(locateDraft(draft, { ...trip, visitFacts: [{ visitId: itemId }] }).blocked);
  assert.ok(locateDraft(draft, { ...trip, tripId: 'other' }).blocked);
});

test('a payment already inserted on any day blocks a second creation and an unrelated ID does not', () => {
  const original = createTrip({ title: 'Beach', currency: 'EUR', startDate: '2030-08-01', endDate: '2030-08-02' });
  const [first, second] = original.days;
  const trip = addExpense(original, first.dayId, { description: 'Tea', amountMinor: 200 });
  const expenseId = trip.expenses[0].expenseId;
  const draft = { tripId: trip.tripId, kind: 'expense', dayId: first.dayId, expenseId };
  assert.ok(locateDraft(draft, trip).blocked);
  assert.ok(locateDraft({ ...draft, dayId: second.dayId }, trip).blocked);
  assert.ok(!locateDraft({ ...draft, expenseId: 'new' }, trip).blocked);
  assert.ok(locateDraft({ ...draft, itemId: expenseId }, original).blocked);
});

test('reapplying an allowed control cannot clear a conflicting dependent value by side effect', () => {
  const base = fields({ payerId: 'one', reimburse: false });
  const mine = fields({ payerId: 'pool' });
  const saved = fields({ payerId: 'one', reimburse: true });
  const review = compareFields(base, mine, saved);
  assert.equal(review.matches(mine, new Set()), false);
  assert.equal(review.matches(mine, new Set(['reimburse'])), true);
});

test('the copy after denial omits unchanged values, linked names, keys and automatic defaults', () => {
  const base = fields({ title: 'Stored name', note: 'Old note', fixed: true, payerId: 'first', estimate: '20.00' });
  const input = unsavedInput({ base, fields: [
    { name: 'title', label: 'Trip name', value: 'Stored name' },
    { name: 'note', label: 'Note', value: 'New note' },
    { name: 'fixed', label: 'Fixed time', value: false },
    { name: 'payerId', label: 'Paid by', value: 'private-id', choice: 'Sensitive name' },
    { name: 'exact-private-id', label: 'Share for Sensitive name', value: '7.35' },
    { name: 'equal-private-id', label: 'Share with Sensitive name', value: true },
    { name: 'equal-other-id', label: 'Share with Another name', value: false },
    { name: 'estimate', label: 'Estimate · EUR', value: '' },
  ] });
  assert.match(input, /Note · Edited \(saved text hidden\)/);
  assert.doesNotMatch(input, /New note/);
  assert.match(input, /Fixed time.*No/);
  assert.match(input, /7.35/);
  assert.match(input, /Share 2.*No/);
  assert.match(input, /Estimate.*Empty/);
  assert.doesNotMatch(input, /Stored|Old note|first|private-id|Sensitive|20.00|EUR|Yes/);
});

test('a partial list edit or appended note never copies an intact saved value', () => {
  const base = fields({ travelers: 'Saved traveler, Old', destinations: 'First city, Saved city', notes: 'Existing details' });
  const input = unsavedInput({ base, fields: [
    { name: 'travelers', label: 'Travelers', value: 'Saved traveler, New' },
    { name: 'destinations', label: 'Destinations', value: 'New city, Saved city' },
    { name: 'notes', label: 'Notes', value: 'Existing details\nCheck ferry' },
  ] });
  assert.match(input, /Travelers · Edited \(saved text hidden\)/);
  assert.match(input, /Destinations · Edited \(saved text hidden\)/);
  assert.doesNotMatch(input, /New city/);
  assert.match(input, /Check ferry/);
  assert.doesNotMatch(input, /Saved|Old|First city|Existing details/);
});

test('linked choices retain their IDs across label changes and reject missing or replaced IDs', () => {
  for (const name of ['payerId', 'plannedItemId', 'depositId']) {
    const pick = (value, choice) => [{ name, value, choice }];
    const base = pick('old', 'Original');
    const draft = pick('chosen', 'Selected');
    const review = compareFields(base, draft, base);
    const selected = new Set();
    assert.equal(review.rows[0].mine.choice, 'Selected');
    assert.deepEqual(review.patch(selected), draft);
    assert.ok(review.matches(pick('chosen', 'New label'), selected));
    assert.equal(review.matches(pick('other', 'Selected'), selected), false);
    assert.equal(review.matches(pick('', 'Selected'), selected), false);
    assert.equal(review.matches([], selected), false);
  }
});

for (const [mode, first, second, empty, charged] of [
  ['equal', true, true, false, true], ['exact', '5', '7', '', '1'],
]) {
  test('new travelers have an explicit unbilled ' + mode + ' share and all other controls remain strict', () => {
    const benefits = { 'benefit-a': false, 'benefit-b': false };
    const base = fields({ split: 'one', budgetOwnerId: 'a', ...benefits });
    const mine = fields({ split: mode, [mode + '-a']: first, [mode + '-b']: second, ...benefits });
    const latest = [...base, { name: 'benefit-c', value: false, label: 'Three' }];
    const review = compareFields(base, mine, latest);
    const choice = new Set();
    const added = { name: mode + '-c', value: empty };
    const result = [...mine, latest.at(-1), added];
    assert.ok(review.matches(result, choice));
    assert.equal(review.rows.find(row => row.name === added.name).mine.value, empty);
    assert.equal(review.patch(choice).find(row => row.name === added.name).value, empty);
    assert.equal(review.matches([...result.slice(0, -1), { ...added, value: charged }], choice), false);
    assert.equal(review.matches(result.slice(0, -1), choice), false);
    assert.equal(review.matches([...result, { name: mode + '-stranger', value: empty }], choice), false);
    assert.equal(review.matches(result.filter(row => row.name !== mode + '-a'), choice), false);
    assert.equal(review.matches([...result, { name: 'unrelated', value: '' }], choice), false);
    assert.equal(review.matches([...result.slice(0, -1), { ...added, value: null }], choice), false);
  });
}

test('existing split edits respect a saved new allocation unless explicitly replaced', () => {
  const base = fields({ split: 'exact', 'exact-a': '6', 'exact-b': '6', 'benefit-a': false, 'benefit-b': false });
  const mine = fields({ split: 'exact', 'exact-a': '5', 'exact-b': '7', 'benefit-a': false, 'benefit-b': false });
  const latest = fields({ split: 'exact', 'exact-a': '4', 'exact-b': '4', 'exact-c': '4',
    'benefit-a': false, 'benefit-b': false, 'benefit-c': false });
  const review = compareFields(base, mine, latest);
  const own = new Set(['split']);
  assert.equal(review.matches(latest, new Set()), true);
  assert.deepEqual(review.patch(new Set()), []);
  assert.equal(review.patch(own).find(row => row.name === 'exact-c').value, '');
  assert.equal(review.matches([...mine, ...fields({ 'benefit-c': false, 'exact-c': '' })], own), true);
  assert.equal(review.matches([...mine, ...fields({ 'benefit-c': false, 'exact-c': '4' })], own), false);
  assert.deepEqual(compareFields(base, base, latest).patch(own), []);
});

test('only uncertain new activities require consent when a saved ID disappears at a later revision', () => {
  const trip = createTrip({ title: 'Lake', relativeDays: 1 });
  const dayId = trip.days[0].dayId;
  const saved = addVisit(trip, dayId, { name: 'Ferry' });
  const visitId = saved.days[0].visits[0].visitId;
  const draft = { kind: 'activity', dayId, tripId: trip.tripId, visitId, revision: 1, unconfirmed: true };
  const removed = { ...trip, revision: 3 };
  assert.ok(locateDraft(draft, removed).confirmInsert);
  assert.ok(!locateDraft({ ...draft, unconfirmed: false }, removed).confirmInsert);
  assert.ok(!locateDraft(draft, { ...trip, revision: 1 }).confirmInsert);
  assert.ok(locateDraft(draft, { ...saved, revision: 2 }).blocked);
  assert.ok(locateDraft(draft, { ...removed, pendingVisits: saved.days[0].visits }).blocked);
  assert.ok(locateDraft({ ...draft, itemId: visitId }, removed).blocked);
  assert.ok(!locateDraft({ ...draft, itemId: visitId }, removed).confirmInsert);
});

function copyText(name, before, value) {
  return unsavedInput({ base: fields({ [name]: before }), fields: [{ name, value, label: 'Field' }] });
}

test('a redacted copy never repeats saved words after replacements, case changes or removals', () => {
  const before = 'Private entry 4821, meet at lobby';
  for (const name of ['title', 'name', 'note', 'notes', 'timeWindow', 'location', 'city', 'timeZone', 'description', 'travelers', 'destinations']) {
    for (const edited of [
      'Private entry 4821, meet at gate',
      'Private entry 4821, meet at LOBBY',
      'Private entry 4821',
      'Private 4821, meet at lobby',
      'Private 4821, at lobby',
      'Prvate entry 421, met at loby',
      'New Private entry 4821 at lobby plus a different ending',
      'Stop 4821 now',
      before.toUpperCase(),
    ]) {
      const copy = copyText(name, before, edited);
      assert.equal(copy, 'Field · Edited (saved text hidden)', name + ' / ' + edited);
    }
  }
});

test('a redacted copy distinguishes new insertions from ambiguous changes in saved text and lists', () => {
  const previous = 'Private details';
  assert.equal(copyText('note', previous, previous + ' at noon'), 'Field · … at noon');
  assert.equal(copyText('notes', previous, 'Remember ' + previous), 'Field · Remember …');
  assert.equal(copyText('description', previous, 'New ' + previous + ' today'), 'Field · New … today');
  assert.equal(copyText('title', previous, 'Private local details'), 'Field · …local …');
  assert.equal(copyText('travelers', 'First, Last', 'First, New, Last'), 'Field · …New, …');
  assert.equal(copyText('destinations', 'Private stop', 'Private stop, New stop'), 'Field · …, New …');
  assert.equal(copyText('travelers', 'First, Bailey', 'First, Barbara, Bailey'), 'Field · Edited (saved text hidden)');
  assert.equal(copyText('notes', previous, ''), 'Field · Empty');
  assert.equal(copyText('notes', previous, previous), '');
});

test('new input remains literal when the original field was empty or absent', () => {
  for (const name of ['title', 'name', 'note', 'notes', 'timeWindow', 'location', 'city', 'timeZone', 'description', 'travelers', 'destinations']) {
    for (const before of ['', undefined]) {
      const text = 'Café, midnight\nMy new text';
      assert.equal(copyText(name, before, text), 'Field · ' + text);
    }
  }
});

test('a redacted copy also omits repeated saved names and codes inside an addition', () => {
  assert.doesNotMatch(copyText('travelers', 'Private, Old', 'Private, Old, Private'), /Private|Old/);
  assert.doesNotMatch(copyText('destinations', 'First, Last', 'LAST, First, Last'), /first|last/i);
  const saved = 'Private entry 4821';
  for (const value of [saved + ' ' + saved, saved + ' ' + saved.toUpperCase(), 'Ticket 4821 · ' + saved]) {
    assert.doesNotMatch(copyText('notes', saved, value), /private|entry|4821/i);
  }
});
