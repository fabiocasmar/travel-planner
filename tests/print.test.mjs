import assert from 'node:assert/strict';
import test from 'node:test';
import { chooseLanguage, money } from '../src/i18n/language.mjs';
import { shared } from '../src/i18n/shared.mjs';
import { itineraryForPrint } from '../src/ui/print.mjs';

const trip = {
  title: 'Personal title', currency: 'KWD', tripId: 'private key',
  participants: [{ name: 'Private traveler' }],
  days: [
    { dayId: 'first', offset: 0, date: '2034-05-06', visits: [
      { visitId: 'museum', name: 'Café', location: 'Meeting place', time: '08:00', durationMinutes: 45,
        timeZone: 'Europe/London', note: 'Private diary', estimateMinor: 4200 },
    ] },
    { dayId: 'second', offset: 1, date: '2034-05-07', visits: [{ visitId: 'unselected', name: 'Other day' }] },
    { dayId: 'third', offset: 2, date: null, visits: [] },
  ],
  expenses: [
    { dayId: 'first', amountMinor: 1405, description: 'Private purchase', payerId: 'Private payer' },
    { dayId: 'second', amountMinor: 4200, description: 'Private purchase' },
  ],
  reservations: [
    { dayId: 'first', visitId: 'museum', date: '2034-05-06', time: '08:20', timeZone: 'Europe/London',
      providerReference: 'Private booking', status: 'confirmed' },
    { dayId: 'first', visitId: 'unselected', date: '2034-05-06', time: '09:18', status: 'confirmed', name: 'Other day' },
  ],
};

test('print data contains only selected days, in trip order, with literal names and no hidden metadata', () => {
  const paper = itineraryForPrint(trip, new Set(['third', 'first', 'unknown']));
  assert.equal(paper.days.length, 2);
  assert.deepEqual(paper.days.map(day => day.number), [1, 3]);
  assert.deepEqual(paper.days[1].visits, []);
  const text = JSON.stringify(paper);
  assert.match(text, /Café/);
  assert.match(text, /08:00/);
  assert.doesNotMatch(text, /Private|private|Personal|Meeting|Europe|museum|first|Other|08:20|09:18|1405|4200/);
  assert.deepEqual(itineraryForPrint(trip, new Set()).days, []);
});

test('only explicit selections add permitted addresses, payment amounts and matching reservations', () => {
  const options = { title: true, locations: true, payments: true, reservations: true };
  const selected = new Set(['first']);
  for (const [currency, expected] of [['KWD', '1,405'], ['JPY', '1405'], ['EUR', '14,05']]) {
    chooseLanguage('es', shared);
    const paper = itineraryForPrint({ ...trip, currency }, selected, options);
    assert.equal(paper.title, trip.title);
    const text = JSON.stringify(paper);
    assert.deepEqual(paper.days[0].paid, { amountMinor: 1405, currency });
    assert.equal(paper.days[0].reservations[0].status, 'confirmed');
    assert.ok(money(paper.days[0].paid.amountMinor, currency).includes(expected));
    chooseLanguage('en', shared);
    assert.deepEqual(itineraryForPrint({ ...trip, currency }, selected, options), paper);
    assert.match(text, /Meeting place/);
    assert.match(text, /08:20/);
    assert.doesNotMatch(text, /09:18|Other day|Private|private|4200/);
  }
  const scoped = { days: trip.days, title: trip.title };
  const text = JSON.stringify(itineraryForPrint(scoped, selected, options));
  assert.doesNotMatch(text, /08:20|09:18|KWD|Private/);
  chooseLanguage('en', shared);
});
