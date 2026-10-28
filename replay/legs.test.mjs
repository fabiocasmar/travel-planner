import assert from "node:assert/strict";
import test from "node:test";
import {legDirections} from './legs.mjs';

test('a leg keeps the selected mode and ordered endpoints', () => {
  const route = {stops: [{address:'First & Market'}, {address:'Museum Lane'}]};
  const link = legDirections(route, {from:0, to:1, mode:'taxi'});
  const params = new URL(link.url).searchParams;
  assert.equal(params.get('origin'), 'First & Market');
  assert.equal(params.get('destination'), 'Museum Lane');
  assert.equal(params.get('travelmode'), 'driving');
  assert.equal(legDirections(route, {from:0, to:5, mode:'walking'}), null);
});
