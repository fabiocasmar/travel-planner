import assert from "node:assert/strict";
import test from "node:test";
import {groupIdeas, closeTrip} from './wrap-up.mjs';
import {totals} from './expenses.mjs';

test('a completed activity drops out of next-trip ideas', () => {
  const {pendingByArea,unconfirmed}=groupIdeas([
    {name:'Tower',activityIds:['a']},{name:'Museum',area:'North'},
    {name:'Garden',status:'unconfirmed'}
  ], {activities:{a:'done'}});
  assert.deepEqual(pendingByArea.get('North'),[{name:'Museum',area:'North'}]);
  assert.equal(unconfirmed.length,1);
});

test('the closing difference and remaining margin use separate baselines', () => {
  const ledger=totals([{day:1,category:'food',payer:'shared',budget:'trip',amountCents:1050}]);
  assert.deepEqual(closeTrip(ledger,1000,1200),{difference:50,marginLeft:150});
});
