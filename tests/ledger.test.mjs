import test from 'node:test';
import assert from 'node:assert/strict';
import { addExpense, addVisit, createTrip, fromBackup, toBackup, updateTrip } from '../src/domain/trips.mjs';
import {
  correctExpense, ledgerSummary, setPersonalBudgets, sharedFund, splitEqually,
} from '../src/domain/ledger.mjs';

function group(participants = ['A', 'B']) {
  return createTrip({
    title: 'Coast', currency: 'EUR', budgetMinor: 15000, participants,
    startDate: '2040-05-01', endDate: '2040-05-03',
  });
}

test('one purchase affects the overall balance once and each personal budget by its exact allocation', () => {
  const original = group();
  const [a, b] = original.participants.map(p => p.id);
  const trip = setPersonalBudgets(original, { [a]: 5000, [b]: 6000 });
  const paid = addExpense(trip, trip.days[0].dayId, {
    amountMinor: 8530, description: 'Lunch', payerId: b, allocations: splitEqually(8530, [a, b]),
    beneficiaryIds: [a], reimburse: true,
  });
  const totals = ledgerSummary(paid);
  assert.equal(totals.spentMinor, 8530);
  assert.equal(totals.remainingMinor, 6470);
  assert.deepEqual(totals.participants.map(p => p.spentMinor), [4265, 4265]);
  assert.deepEqual(totals.participants.map(p => p.remainingMinor), [735, 1735]);
  assert.deepEqual(totals.participants.map(p => p.paidMinor), [0, 8530]);
  assert.deepEqual(totals.debts, [{ fromId: a, toId: b, amountMinor: 4265 }]);
  assert.equal(original.participants[0].budgetMinor, undefined);
  assert.equal(trip.expenses.length, 0);
  const renamed = updateTrip(paid, { participants: ['First', 'Second'] });
  assert.equal(ledgerSummary(renamed).participants[1].remainingMinor, 1735);
  assert.deepEqual(fromBackup(toBackup(renamed)), renamed);
});

test('paying a personal charge from the shared fund does not create a debt', () => {
  const trip = group();
  const owner = trip.participants[1].id;
  const paid = addExpense(trip, trip.days[1].dayId, {
    description: 'Souvenir', amountMinor: 450, budgetOwnerId: owner, payerId: sharedFund,
  });
  assert.equal(ledgerSummary(paid).participants[1].spentMinor, 450);
  assert.equal(ledgerSummary(paid).sharedPaidMinor, 450);
  assert.deepEqual(ledgerSummary(paid).debts, []);
  assert.throws(() => correctExpense(paid, paid.expenses[0].expenseId, { reimburse: true }));
});

test('uneven equal shares account for every minor unit; solo and legacy records need no split', () => {
  const trip = group(['A', 'B', 'C']);
  const ids = trip.participants.map(p => p.id);
  assert.deepEqual(splitEqually(8530, ids).map(a => a.amountMinor), [2844, 2843, 2843]);
  assert.deepEqual(splitEqually(2, ids).map(a => a.amountMinor), [1, 1, 0]);
  assert.throws(() => splitEqually(2, []));
  assert.throws(() => splitEqually(2, [ids[0], ids[0]]));
  const solo = updateTrip(group(['']), { currency: 'JPY', budgetMinor: null });
  const paid = addExpense(solo, solo.days[0].dayId, { description: 'Train', amountMinor: 40 });
  assert.equal(paid.expenses[0].allocations, undefined);
  const totals = ledgerSummary(fromBackup(toBackup(paid)));
  assert.equal(totals.participants[0].spentMinor, 40);
  assert.equal(totals.remainingMinor, null);
  assert.equal(totals.participants[0].remainingMinor, null);
});

test('retry keys and deposit links prevent duplicates while separate equal charges remain distinct', () => {
  const trip = group();
  const dayId = trip.days[0].dayId;
  const route = addVisit(trip, dayId, { name: 'Museum' });
  const plannedItemId = route.days[0].visits[0].visitId;
  const deposit = { expenseId: 'advance', description: 'Advance', isDeposit: true, amountMinor: 1000, plannedItemId };
  const prepaid = addExpense(route, dayId, deposit);
  assert.deepEqual(addExpense(prepaid, dayId, deposit), prepaid);
  assert.throws(() => addExpense(prepaid, dayId, { ...deposit, amountMinor: 2000 }));
  const balance = {
    expenseId: 'balance', description: 'Final payment', amountMinor: 2000, depositId: 'advance', plannedItemId,
  };
  const settled = addExpense(prepaid, dayId, balance);
  assert.equal(ledgerSummary(settled).spentMinor, 3000);
  assert.deepEqual(addExpense(settled, dayId, balance), settled);
  assert.throws(() => addExpense(settled, dayId, { ...balance, expenseId: 'duplicate' }));
  assert.throws(() => correctExpense(settled, 'advance', { isDeposit: false }));
  const another = addExpense(settled, dayId, { description: 'Final payment', amountMinor: 2000 });
  assert.equal(ledgerSummary(another).spentMinor, 5000);
  assert.deepEqual(fromBackup(toBackup(another)), another);
});

test('correcting a payment keeps its ID and route, allows an actual date outside the trip and replaces all allocations', () => {
  const trip = group();
  const [a, b] = trip.participants.map(p => p.id);
  const dayId = trip.days[1].dayId;
  const paid = addExpense(trip, dayId, { description: 'Meal', amountMinor: 500 });
  const id = paid.expenses[0].expenseId;
  const change = {
    amountMinor: 750, date: '2040-05-04',
    allocations: [{ budgetOwnerId: a, amountMinor: 500 }, { budgetOwnerId: b, amountMinor: 250 }],
  };
  const corrected = correctExpense(paid, id, change);
  assert.equal(corrected.expenses[0].expenseId, id);
  assert.equal(corrected.expenses[0].date, '2040-05-04');
  assert.equal(corrected.expenses[0].dayId, dayId);
  assert.equal(corrected.currentVersionId, trip.currentVersionId);
  assert.deepEqual(ledgerSummary(corrected).participants.map(p => p.spentMinor), [500, 250]);
  assert.equal(ledgerSummary(corrected).spentMinor, 750);
  assert.equal(ledgerSummary(paid).spentMinor, 500);
  assert.deepEqual(correctExpense(corrected, id, change), corrected);
  assert.throws(() => correctExpense(corrected, 'missing', change));
});

test('invalid allocations, foreign links, missing participants and unsafe totals never enter a ledger or backup', () => {
  const trip = group();
  const [a, b] = trip.participants.map(p => p.id);
  const dayId = trip.days[0].dayId;
  const valid = addExpense(trip, dayId, { description: 'Art', amountMinor: 700, allocations: splitEqually(700, [a, b]) });
  for (const mutate of [
    e => { e.allocations[0].amountMinor++; },
    e => { e.allocations[0].amountMinor = -1; e.allocations[1].amountMinor = 701; },
    e => { e.allocations[0].budgetOwnerId = b; },
    e => { e.allocations[0].budgetOwnerId = 'other'; },
    e => { e.allocations[0].unknown = true; },
    e => { e.beneficiaryIds = ['other']; },
    e => { e.beneficiaryIds = [b, b]; },
    e => { e.isDeposit = 'yes'; },
    e => { e.depositId = 'missing'; },
    e => { e.plannedItemId = 'missing'; },
    e => { e.reimburse = 'yes'; },
  ]) {
    const backup = toBackup(valid);
    mutate(backup.trip.expenses[0]);
    assert.throws(() => fromBackup(backup));
  }
  assert.throws(() => setPersonalBudgets(trip, { [a]: -1 }));
  assert.throws(() => setPersonalBudgets(trip, { other: 10 }));
  assert.throws(() => updateTrip(setPersonalBudgets(trip, { [b]: 200 }), { currency: 'JPY' }));
  assert.throws(() => updateTrip(valid, { participants: ['One'] }));
  assert.throws(() => addExpense(valid, dayId, { description: 'Overflow', amountMinor: Number.MAX_SAFE_INTEGER }));
});

test('a linked payment stays on its actual day through a move, postponement and undo', async () => {
  const { moveVisit, postponeVisit, undoRoute } = await import('../src/domain/visits.mjs');
  const { addVisit, addExpense, createTrip, fromBackup, toBackup } = await import('../src/domain/trips.mjs');
  const trip = createTrip({ title: 'Day pass', currency: 'EUR', startDate: '2032-05-01', endDate: '2032-05-02' });
  const [first, second] = trip.days;
  const planned = addVisit(trip, first.dayId, { name: 'Market' });
  const plannedItemId = planned.days[0].visits[0].visitId;
  const paid = addExpense(planned, first.dayId, { description: 'Pass', amountMinor: 200, plannedItemId });
  const undone = undoRoute(fromBackup(toBackup(paid)));
  assert.deepEqual(undone.days[0].visits, []);
  assert.deepEqual(undone.pendingVisits, planned.days[0].visits);
  assert.deepEqual(undone.expenses, paid.expenses);
  assert.equal(ledgerSummary(undone).spentMinor, 200);
  assert.equal(undone.routeRevision, paid.routeRevision + 1);
  const moved = moveVisit(paid, plannedItemId, second.dayId);
  const pending = fromBackup(toBackup(postponeVisit(moved, plannedItemId)));
  assert.deepEqual(pending.expenses, paid.expenses);
  assert.equal(pending.pendingVisits[0].visitId, plannedItemId);
  const restored = undoRoute(pending);
  assert.deepEqual(restored.expenses, paid.expenses);
  assert.equal(restored.days[1].visits[0].visitId, plannedItemId);
});

test('reordering and inserting travelers keeps each payment, allocation and budget with its original owner', () => {
  const trip = group(['First', 'Second', 'Third']);
  const [a, b, c] = trip.participants.map(person => person.id);
  const paid = addExpense(setPersonalBudgets(trip, { [b]: 4500 }), trip.days[0].dayId, {
    description: 'Passes', payerId: a, amountMinor: 2100, budgetOwnerId: b, beneficiaryIds: [c],
  });
  const reordered = updateTrip(paid, { participants: ['third', 'FIRST', 'Visitor', 'Second'] });
  assert.deepEqual(reordered.participants.map(p => p.id).filter(id => [a, b, c].includes(id)), [c, a, b]);
  assert.equal(reordered.participants[3].budgetMinor, 4500);
  assert.equal(ledgerSummary(reordered).participants[1].paidMinor, 2100);
  assert.equal(ledgerSummary(reordered).participants[3].remainingMinor, 2400);
  const restored = fromBackup(toBackup(reordered));
  assert.deepEqual(restored.expenses, paid.expenses);
  const smaller = updateTrip(restored, { participants: ['First', 'Second', 'Third'] });
  assert.deepEqual(smaller.participants, paid.participants);
});

test('removing a referenced traveler or combining a rename with a reorder cannot silently reassign spending', () => {
  const trip = group(['A', 'B', 'C', 'D']);
  const [a, b, c, d] = trip.participants.map(person => person.id);
  const paid = addExpense(setPersonalBudgets(trip, { [d]: 4000 }), trip.days[0].dayId, {
    description: 'Fare', payerId: a, amountMinor: 1000, allocations: splitEqually(1000, [b, d]), beneficiaryIds: [c],
  });
  for (const name of ['A', 'B', 'C', 'D']) {
    const kept = trip.participants.map(p => p.name).filter(value => value !== name);
    assert.throws(() => updateTrip(paid, { participants: kept }), /remov|keep|clear/i);
  }
  for (const names of [['B', 'New', 'C', 'D'], ['C', 'C', 'A', 'D'], ['New', 'B']]) {
    assert.throws(() => updateTrip(paid, { participants: names }), /name|order/i);
  }
  const pair = group();
  const purchase = addExpense(pair, pair.days[0].dayId, { description: 'Ride', amountMinor: 100 });
  assert.throws(() => updateTrip(purchase, { participants: ['B'] }), /remov|keep/i);
  const limit = setPersonalBudgets(pair, { [pair.participants[0].id]: 0 });
  assert.throws(() => updateTrip(limit, { participants: ['B'] }), /budget/i);
  assert.deepEqual(updateTrip(purchase, { participants: ['A'] }).participants, [pair.participants[0]]);
});

test('duplicate names require a distinct in-place rename before changing a group with spending', () => {
  const trip = group(['Guest', 'Guest']);
  const paid = addExpense(trip, trip.days[0].dayId, { description: 'Ride', amountMinor: 100 });
  assert.deepEqual(updateTrip(paid, { participants: ['Guest', 'Guest'] }).participants, paid.participants);
  assert.throws(() => updateTrip(paid, { participants: ['Guest'] }), /name|order/i);
  const named = updateTrip(paid, { participants: ['One', 'Two'] });
  assert.equal(named.participants[0].id, paid.expenses[0].payerId);
});
