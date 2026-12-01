import assert from "node:assert/strict";
import test from "node:test";
import {totals,toCents} from './expenses.mjs';

test('a personal item paid by the shared fund is counted once', () => {
  const row={day:2,budget:'me',category:'shopping',payer:'shared',amountCents:toCents('12.34'),shared:false};
  const ledger=totals([row],10000);
  assert.equal(ledger.total,1234);
  assert.equal(ledger.personal.me.remainingCents,8766);
  assert.equal(ledger.tripTotal,0);
  assert.equal(ledger.balanceCents,0);
});
