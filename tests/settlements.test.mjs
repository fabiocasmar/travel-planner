import assert from 'node:assert/strict';
import test from 'node:test';
import * as ledger from '../src/domain/ledger.mjs';
import { recordRefund, saveReservation } from '../src/domain/reservations.mjs';
import { addExpense, addVisit, createTrip, fromBackup, toBackup, updateTrip, validateTrip } from '../src/domain/trips.mjs';

function group(currency = 'EUR') {
  return createTrip({ title: 'Seaside', currency, participants: ['Alex', 'Alex', 'Sam'],
    startDate: '2036-02-01', endDate: '2036-02-02' });
}

function bill(trip, payer, amountMinor, participants, extra = {}) {
  const id = index => trip.participants[index].id;
  return addExpense(trip, trip.days[0].dayId, { description: 'Ferry', amountMinor, payerId: id(payer),
    allocations: ledger.splitEqually(amountMinor, participants.map(id)), reimburse: true, ...extra });
}

function balances(trip) {
  const { accounts, plan } = ledger.groupBalances(trip);
  const total = new Map(accounts.map(person => [person.id, person.balanceMinor]));
  assert.equal(accounts.reduce((sum, row) => sum + row.balanceMinor, 0), 0);
  assert.ok(plan.length < accounts.length);
  for (const { fromId, toId, amountMinor } of plan) {
    assert.ok(Number.isSafeInteger(amountMinor) && amountMinor > 0);
    total.set(fromId, total.get(fromId) + amountMinor);
    total.set(toId, total.get(toId) - amountMinor);
  }
  assert.ok([...total.values()].every(n => n === 0));
  return accounts.map(row => row.balanceMinor);
}

function first(trip, amountMinor) {
  const [item] = ledger.groupBalances(trip).plan;
  return { ...item, amountMinor: amountMinor ?? item.amountMinor,
    settlementId: crypto.randomUUID(), currency: trip.currency };
}

for (const currency of ['EUR', 'JPY', 'KWD']) {
  test(currency + ' balances use minor units, net opposing debts and never charge the shared fund', () => {
    let trip = bill(group(currency), 0, 101, [0, 1, 2]);
    assert.deepEqual(balances(trip), [67, -34, -33]);
    trip = bill(trip, 1, 24, [0]);
    trip = bill(trip, 2, 33, [0]);
    trip = bill(trip, 0, 300, [1], { reimburse: false });
    trip = addExpense(trip, trip.days[0].dayId, { description: 'Cab', payerId: ledger.sharedFund, amountMinor: 411 });
    assert.deepEqual(balances(trip), [10, -10, 0]);
    const record = first(trip);
    assert.equal(record.fromId, trip.participants[1].id);
    assert.equal(record.toId, trip.participants[0].id);
    assert.equal(record.amountMinor, 10);
    const saved = ledger.recordSettlement(trip, record);
    assert.deepEqual(balances(saved), [0, 0, 0]);
    assert.deepEqual(ledger.groupBalances(saved).plan, []);
    assert.deepEqual(ledger.ledgerSummary(saved), ledger.ledgerSummary(trip));
    assert.deepEqual(saved.expenses, trip.expenses);
    assert.equal(saved.routeRevision, trip.routeRevision);
    assert.equal(saved.factsRevision, trip.factsRevision);
  });
}

test('a partial settlement has a stable identity, rejects overpayment and reverses exactly once', () => {
  const trip = bill(group(), 1, 38, [0]);
  const record = first(trip, 23);
  const next = ledger.recordSettlement(trip, record);
  assert.deepEqual(balances(next), [-15, 15, 0]);
  assert.equal(ledger.recordSettlement(next, record), next);
  assert.throws(() => ledger.recordSettlement(next, { ...record, amountMinor: 1 }));
  assert.throws(() => ledger.recordSettlement(next, first(next, 16)));
  const reversed = ledger.reverseSettlement(next, record.settlementId);
  assert.deepEqual(balances(reversed), [-38, 38, 0]);
  assert.equal(ledger.reverseSettlement(reversed, record.settlementId), reversed);
  assert.equal(ledger.recordSettlement(reversed, record), reversed);
  assert.equal(reversed.settlements[0].reversed, true);
  assert.equal(next.settlements[0].reversed, false);
  assert.equal(trip.settlements, undefined);
  assert.throws(() => ledger.reverseSettlement(next, 'missing'));
  assert.throws(() => ledger.recordSettlement(trip, { ...record, fromId: record.toId, toId: record.fromId }));
});

test('a later partial refund can turn a settled traveler into a creditor without changing the receipt', () => {
  const original = group();
  const [{ date, dayId }] = original.days;
  const route = addVisit(original, dayId, { name: 'Admission' });
  const visitId = route.days[0].visits[0].visitId;
  const paid = bill(route, 0, 101, [0, 1, 2], { plannedItemId: visitId });
  const [{ expenseId }] = paid.expenses;
  const booked = saveReservation(paid, {
    date, dayId, visitId, status: 'confirmed', time: '10:00', timeZone: 'UTC', deadline: '',
    providerReference: '', amountMinor: 101, depositMinor: 0, penaltyMinor: 0, feeMinor: 0,
    paymentIds: [expenseId], attendeeIds: paid.participants.map(p => p.id),
  });
  const settled = ledger.recordSettlement(booked, first(booked));
  const refunded = recordRefund(settled, booked.reservations[0].reservationId, { expenseId, date, amountMinor: 50 });
  assert.deepEqual(balances(refunded), [0, 17, -17]);
  assert.equal(ledger.ledgerSummary(refunded).spentMinor, 51);
  const reversed = ledger.reverseSettlement(refunded, settled.settlements[0].settlementId);
  assert.deepEqual(balances(reversed), [34, -17, -17]);
  assert.deepEqual(refunded.expenses, paid.expenses);
  assert.equal(ledger.ledgerSummary(reversed).spentMinor, 51);
});

test('old backups start with an empty settlement history and new histories survive backup round trips', () => {
  const trip = bill(group(), 1, 100, [0]);
  const old = toBackup(trip);
  assert.equal(Object.hasOwn(old.trip, 'settlements'), false);
  assert.deepEqual(balances(fromBackup(old)), [-100, 100, 0]);
  const next = ledger.recordSettlement(trip, first(trip));
  const restored = fromBackup(JSON.parse(JSON.stringify(toBackup(next))));
  assert.deepEqual(restored.settlements, next.settlements);
  assert.deepEqual(balances(restored), [0, 0, 0]);
  assert.throws(() => updateTrip(next, { currency: 'JPY' }));
  const entry = next.settlements[0];
  for (const patch of [
    { fromId: 'other' }, { toId: ledger.sharedFund }, { fromId: entry.toId }, { currency: 'GBP' },
    { amountMinor: -1 }, { amountMinor: 0 }, { amountMinor: 1.5 }, { amountMinor: Number.MAX_SAFE_INTEGER + 1 },
    { reversed: 'true' }, { settlementId: trip.tripId }, { unexpected: 'note' },
  ]) {
    assert.throws(() => validateTrip({ ...next, settlements: [{ ...entry, ...patch }] }));
  }
  assert.throws(() => fromBackup({ ...old, trip: { ...next, settlements: [entry, entry] } }));
  for (const patch of [{ amountMinor: 0 }, { currency: 'JPY' }, { reversed: true }, { toId: ledger.sharedFund }]) {
    assert.throws(() => ledger.recordSettlement(trip, { ...first(trip), ...patch }));
  }
});

test('a circular group with no outstanding balance needs no transfers', () => {
  const initial = bill(group(), 0, 77, [1]);
  const second = bill(initial, 1, 77, [2]);
  const paid = bill(second, 2, 77, [0]);
  assert.deepEqual(balances(paid), [0, 0, 0]);
  assert.deepEqual(ledger.groupBalances(paid).plan, []);
  assert.throws(() => ledger.recordSettlement(paid, first(initial)));
});

test('an unsafe aggregate cannot enter a backup or become an unrenderable balance after correcting a charge', () => {
  const trip = bill(group(), 0, Number.MAX_SAFE_INTEGER, [1]);
  const record = first(trip);
  const settled = ledger.recordSettlement(trip, record);
  assert.deepEqual(balances(settled), [0, 0, 0]);
  const invalid = { ...settled, settlements: [...settled.settlements,
    { ...settled.settlements[0], settlementId: 'another' }, { ...settled.settlements[0], settlementId: 'more' }] };
  assert.throws(() => fromBackup({ ...toBackup(trip), trip: invalid }), /Balance is too large/);
  assert.throws(() => ledger.correctExpense(settled, trip.expenses[0].expenseId, {
    payerId: record.fromId, allocations: [{ budgetOwnerId: record.toId, amountMinor: record.amountMinor }],
  }), /Balance is too large/);
});
