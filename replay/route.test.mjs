import assert from "node:assert/strict";
import test from "node:test";
import {groupRouteStops,completeRouteUrl} from './route.mjs';

test('repeat visits share a pin without losing their order', () => {
  const stop = {lat:1, lng:2};
  const pins = groupRouteStops([stop,{lat:3,lng:4},stop]);
  assert.deepEqual(pins[0].indices,[0,2]);
  assert.equal(completeRouteUrl(3,'https://example.test/'),'https://example.test/#/route/3');
});
