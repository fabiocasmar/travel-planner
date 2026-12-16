import assert from 'node:assert/strict';
import test from 'node:test';
import { addExpense, addVisit, correctExpense, createTrip, fromBackup, toBackup, updateTrip } from '../src/domain/trips.mjs';
import { forecast, forecastExport } from '../src/domain/forecast.mjs';
import { ledgerSummary } from '../src/domain/ledger.mjs';
import { approveCharge, previewCharge, releaseHold } from '../src/domain/reconciliation.mjs';
import { convertMinor } from '../src/domain/exchange.mjs';
import { saveReservation } from '../src/domain/reservations.mjs';

const base = createTrip({
  title: 'Sample', currency: 'USD', startDate: '2031-04-02', endDate: '2031-04-02', participants: ['First', 'Second'],
});
const [a, b] = base.participants.map(person => person.id);
const dayId = base.days[0].dayId;
const payment = { dayId, description: 'Cafe', payerId: a, budgetOwnerId: b };
const charge = {
  entryId: 'final', kind: 'final', currency: 'EUR', subtotalMinor: 1000, tipMinor: 150,
  rate: '1.125', rateDate: '2031-04-01', date: '2031-04-02',
};
const hold = { ...charge, entryId: 'initial', kind: 'authorization', tipMinor: 0, rate: '1.1' };
const request = { expenseId: 'first', entry: charge, payment };
const approve = (trip, review) => approveCharge(trip, review, { confirmed: true });

test('one approved final total replaces a hold and preserves each original conversion', () => {
  const draft = previewCharge(base, { ...request, entry: hold });
  assert.equal(base.reconciliation, undefined);
  assert.throws(() => approveCharge(base, draft), /confirm/i);
  const pending = approve(base, draft);
  assert.equal(pending.expenses.length, 0);
  assert.equal(ledgerSummary(pending).spentMinor, 0);
  assert.equal(forecast(pending).paidMinor, 0);
  assert.equal(approve(pending, draft), pending);
  const final = previewCharge(pending, { ...request, payment: null });
  assert.equal(final.previousMinor, 1100);
  assert.equal(final.amountMinor, 1294);
  const done = approve(pending, final);
  assert.equal(approve(done, final), done);
  assert.equal(done.expenses.length, 1);
  assert.equal(done.expenses[0].expenseId, 'first');
  assert.equal(done.expenses[0].budgetOwnerId, b);
  assert.equal(forecast(done).paidMinor, 1294);
  assert.equal(ledgerSummary(done).spentMinor, 1294);
  const saved = fromBackup(toBackup(done));
  assert.deepEqual(saved.reconciliation[0].entries, [hold, charge]);
  assert.doesNotMatch(JSON.stringify(forecastExport(saved)), /reconciliation|rateDate|tipMinor/);
  assert.throws(() => releaseHold(saved, 'first'));
  assert.throws(() => correctExpense(saved, 'first', { amountMinor: 1100 }), /reconcile/i);
  assert.equal(correctExpense(saved, 'first', { payerId: b }).expenses[0].payerId, b);
});

test('two equal items remain independent and a stale or edited preview is refused', () => {
  const first = previewCharge(base, request);
  const paid = approve(base, first);
  const second = previewCharge(paid, { ...request, expenseId: 'second', entry: { ...charge, entryId: 'other' } });
  assert.equal(second.similar, 1);
  assert.equal(approve(paid, second).expenses.length, 2);
  assert.throws(() => approve({ ...paid, revision: 2 }, second), /changed/i);
  assert.throws(() => approve(paid, { ...second, amountMinor: 1 }));
  assert.throws(() => previewCharge(paid, { ...request, expenseId: 'second' }));
  assert.throws(() => previewCharge(paid, { ...request, entry: { ...charge, entryId: 'changed' } }));
});

test('a correction retains payer, beneficiaries, links and a proportional exact split', () => {
  let trip = addVisit(base, dayId, { name: 'Lunch', time: '11:00', timeZone: 'UTC', durationMinutes: 30 });
  const visitId = trip.days[0].visits[0].visitId;
  trip = addExpense(trip, dayId, { expenseId: 'advance', description: 'Deposit', amountMinor: 100,
    isDeposit: true, plannedItemId: visitId });
  trip = addExpense(trip, dayId, { expenseId: 'first', description: 'Lunch', amountMinor: 1000,
    payerId: b, plannedItemId: visitId, depositId: 'advance', beneficiaryIds: [a, b], reimburse: true,
    category: 'Meals', allocations: [{ budgetOwnerId: a, amountMinor: 750 }, { budgetOwnerId: b, amountMinor: 250 }] });
  trip = saveReservation(trip, {
    visitId, dayId, date: trip.startDate, time: '11:00', timeZone: 'UTC', attendeeIds: [a, b], status: 'confirmed',
    deadline: '', amountMinor: 1100, depositMinor: 100, penaltyMinor: 0, feeMinor: 0, providerReference: '',
    paymentIds: ['advance', 'first'],
  });
  const review = previewCharge(trip, { ...request, payment: null });
  assert.deepEqual(review.allocations.map(item => item.amountMinor), [971, 323]);
  const done = approve(trip, review);
  assert.deepEqual(done.expenses[1], { ...trip.expenses[1], amountMinor: 1294, allocations: review.allocations });
  assert.deepEqual(done.reservations, trip.reservations);
  assert.equal(forecast(done).paidMinor, 1394);
  assert.equal(ledgerSummary(done).spentMinor, 1394);
  assert.equal(ledgerSummary(done).debts[0].amountMinor, 971);
  assert.throws(() => approve(correctExpense(trip, 'first', { payerId: a }), review));
});

test('conversion handles zero and three decimal currencies, rounding once after tip', () => {
  assert.equal(convertMinor(2000, 'JPY', { currency: 'USD', rate: '0.00625' }), 1250);
  assert.equal(convertMinor(123, 'USD', { currency: 'KWD', rate: '0.3000' }), 369);
  assert.equal(convertMinor(1005, 'KWD', { currency: 'USD', rate: '1' }), 101);
  const tiny = { ...charge, subtotalMinor: 1, tipMinor: 1, rate: '0.5' };
  assert.equal(previewCharge(base, { ...request, entry: tiny }).amountMinor, 1);
  for (const patch of [
    { rate: '0' }, { rate: '1e2' }, { rateDate: '' }, { rateDate: '2031-02-29' },
    { currency: 'USD' }, { subtotalMinor: -1 }, { tipMinor: 0.1 }, { rate: '0.000000001' },
    { subtotalMinor: Number.MAX_SAFE_INTEGER }, { fileId: 'private' }, { bytes: [] }, { kind: 'arbitrary' },
  ]) assert.throws(() => previewCharge(base, { ...request, entry: { ...charge, ...patch } }));
});

test('pending authorizations retain traveler identities, can be released, and validate on restore', () => {
  const pending = approve(base, previewCharge(base, { ...request, entry: hold }));
  const reordered = updateTrip(pending, { participants: ['Second', 'First'] });
  assert.equal(reordered.participants[1].id, a);
  assert.throws(() => updateTrip(pending, { participants: ['Second'] }));
  assert.throws(() => updateTrip(pending, { currency: 'JPY' }));
  const bad = toBackup(pending);
  bad.trip.reconciliation[0].entries[0].fileId = 'private';
  assert.throws(() => fromBackup(bad));
  assert.deepEqual(releaseHold(reordered, 'first').expenses, []);
  assert.deepEqual(releaseHold(pending, 'first'), base);
});

test('a new payment flags similar holds and stale corrections without automatically matching them', () => {
  const pending = approve(base, previewCharge(base, { ...request, entry: hold }));
  const separate = previewCharge(pending, { ...request, expenseId: 'second' });
  assert.equal(separate.similarHolds, 1);
  const paid = approve(pending, separate);
  assert.equal(paid.expenses.length, 1);
  assert.equal(paid.reconciliation[0].expenseId, 'first');
  assert.ok(paid.reconciliation[0].pending);
  const altered = toBackup(paid);
  altered.trip.reconciliation[1].entries[0].rate = '1.2';
  assert.throws(() => fromBackup(altered));
});
