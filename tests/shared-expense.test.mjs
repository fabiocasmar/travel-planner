import assert from 'node:assert/strict';
import test from 'node:test';
import { addExpense, createTrip, sharedFund } from '../src/domain/trips.mjs';
import * as ledger from '../src/domain/ledger.mjs';

function example(currency = 'EUR') {
  const trip = createTrip({ title: 'Three stops', currency, startDate: '2033-04-06', endDate: '2033-04-06',
    participants: ['One', 'Two', 'Three'] });
  const ids = trip.participants.map(person => person.id);
  const day = trip.days[0].dayId;
  const draft = { expenseId: 'shared', description: ' Boat ', amount: '10.01', payerId: ids[1],
    split: 'equal', shares: [...ids].reverse().map(id => ({ id })), beneficiaryIds: [], reimburse: true };
  const review = changes => ledger.reviewSharedExpense(trip, day, { ...draft, ...changes });
  return { trip, ids, day, draft, review };
}

for (const [currency, amount, values] of [
  ['EUR', '10.01', [334, 334, 333]], ['JPY', '101', [34, 34, 33]],
  ['KWD', '1.001', [334, 334, 333]], ['JPY', '1', [1, 0, 0]],
]) {
  test('the second traveler can pay for three in ' + currency + ' at ' + amount, () => {
    const { trip, day, ids, review } = example(currency);
    const expense = review({ amount });
    assert.deepEqual(expense.allocations, ids.map((budgetOwnerId, i) => ({ budgetOwnerId, amountMinor: values[i] })));
    assert.equal(expense.payerId, ids[1]);
    assert.equal(expense.description, 'Boat');
    assert.equal(trip.expenses.length, 0);
    const next = addExpense(trip, day, expense);
    const result = ledger.ledgerSummary(next);
    assert.deepEqual(result.debts, [0, 2].filter(i => values[i]).map(i =>
      ({ fromId: ids[i], toId: ids[1], amountMinor: values[i] })));
    assert.equal(result.participants[1].paidMinor, values.reduce((a, b) => a + b));
    assert.equal(next, addExpense(next, day, expense));
  });
}

test('custom shares and beneficiaries remain independent and repayment tracking is optional', () => {
  const { trip, ids, day, review } = example('KWD');
  const expense = review({ split: 'exact', amount: '1.008', beneficiaryIds: [ids[1]],
    shares: [{ id: ids[0], amount: '0.005' }, { id: ids[2], amount: '1.003' }], reimburse: false });
  const saved = addExpense(trip, day, expense);
  assert.deepEqual(saved.expenses[0].beneficiaryIds, [ids[1]]);
  assert.deepEqual(ledger.ledgerSummary(saved).participants.map(p => p.spentMinor), [5, 0, 1003]);
  assert.deepEqual(ledger.ledgerSummary(saved).debts, []);
  assert.deepEqual(review({ split: 'payer', shares: [], reimburse: false }).allocations,
    [{ budgetOwnerId: ids[1], amountMinor: 10010 }]);
  assert.equal(review({ split: 'payer', shares: [], payerId: sharedFund, reimburse: false }).payerId, sharedFund);
});

test('a missing or forged payer, invalid share, beneficiary or amount cannot fall back to another person', () => {
  const { ids, review } = example();
  for (const changes of [{ payerId: undefined }, { payerId: '' }, { payerId: null }, { payerId: 'foreign' },
    { payerId: sharedFund }, { shares: [] }, { shares: [{ id: ids[0] }, { id: ids[0] }] },
    { shares: [{ id: 'foreign' }] }, { split: 'exact', shares: [{ id: ids[1], amount: '2' }] },
    { split: 'exact', shares: [{ id: ids[0], amount: '-1' }, { id: ids[2], amount: '11.01' }] },
    { split: 'payer' }, { split: 'invalid' }, { beneficiaryIds: [ids[1], ids[1]] },
    { beneficiaryIds: ['foreign'] }, { beneficiaryIds: [sharedFund] }, { amount: '-3' }, { amount: '0' },
    { amount: '1.001' }, { amount: '1e3' }, { amount: '9007199254740992' }, { amountMinor: 10 },
    { reimburse: 1 }, { expenseId: 'bad/path' }, { description: ' ' }, { role: 'owner' }]) {
    assert.throws(() => review(changes), TypeError);
  }
  assert.throws(() => example('JPY').review({ amount: '1.0' }));
  assert.throws(() => example('KWD').review({ amount: '1.0001' }));
});
