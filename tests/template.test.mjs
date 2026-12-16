import test from 'node:test';
import assert from 'node:assert/strict';
import { validateTemplate } from '../src/domain/template.mjs';
import { sample } from './client-fixture.mjs';

test('a relative itinerary preserves order and zero estimates', () => {
  assert.deepEqual(validateTemplate(structuredClone(sample)), sample);
});

test('a preview rejects unsupported shapes, versions, offsets, currency and amounts', () => {
  for (const change of [
    t => { t.profile = {}; }, t => { t.schemaVersion = 2; }, t => { t.exampleOnly = false; },
    t => { t.kind = 'backup'; }, t => { t.currency = '???'; }, t => { t.title = ' '; },
    t => { t.days[0].offset = 1; }, t => { t.days[0].date = ''; }, t => { t.days = []; },
    t => { t.days[0].stops[0].estimateMinor = -1; }, t => { t.days[0].stops[0].kind = 'payment'; },
    t => { t.days[0].stops[0].estimateMinor = 0.1; }, t => { delete t.days[0].stops[0].name; },
    t => { t.days[0].stops[0].payer = 'demo'; },
  ]) {
    const input = structuredClone(sample);
    change(input);
    assert.throws(() => validateTemplate(input), TypeError);
  }
});
