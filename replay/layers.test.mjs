import assert from "node:assert/strict";
import test from "node:test";
import {layersFor} from './layers.mjs';

test('a cold, wet outdoor outing calls for a coat and rain pants', () => {
  const layers=layersFor({outdoors:true},{apparentLow:5, apparentHigh:11, icon:'rain'});
  assert.equal(layers.adults.coat,'Wear at departure');
  assert.equal(layers.rainPants,'Wear for rain');
});
