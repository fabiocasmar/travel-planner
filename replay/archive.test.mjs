import assert from "node:assert/strict";
import test from "node:test";
import {activeOverviewStops} from './archive.mjs';

test('archive a stop while keeping another visit to the same place', () => {
  const day={
    activities:[{id:'a',pointId:'p',archived:true},{id:'b',pointId:'p'},{id:'c',pointId:'q',archived:true}],
    fullRoute:{stops:[{pointId:'p'},{pointId:'q'}]}
  };
  assert.deepEqual(activeOverviewStops(day),[{pointId:'p'}]);
  assert.equal(day.activities.length,3);
});
