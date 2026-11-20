import assert from "node:assert/strict";
import test from "node:test";
import {previewChanges} from './edits.mjs';

test('previewing a change preserves the original itinerary', () => {
  const first = {guide:{days:[{visit:'Market'}]}};
  const next = {guide:{days:[{visit:'Park'}]}};
  assert.deepEqual(previewChanges(first,next), [
    {path:['days',0,'visit'],before:'Market',after:'Park'}
  ]);
  assert.equal(first.guide.days[0].visit,'Market');
});
