import assert from "node:assert/strict";
import test from "node:test";
import {outingWeather} from './outing.mjs';
import {layersFor} from './layers.mjs';

test('the outing can be mild even when the overnight low is cold', () => {
  const day='2030-01-01';
  const payload={hourly:{time:[day+'T02:00',day+'T11:00',day+'T12:00'],apparent_temperature:[-2,18,21]},hourly_units:{apparent_temperature:'°C'}};
  const outing=outingWeather(payload,day,11,12);
  assert.equal(outing.apparentLow,18);
  assert.equal(layersFor({}, {apparentLow:-2, apparentHigh:21, outing}).adults.coat,'Not needed');
  assert.equal(outingWeather(payload,day,10,12),undefined);
});
