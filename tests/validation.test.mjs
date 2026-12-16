import test from 'node:test';
import assert from 'node:assert/strict';
import { validateId, requiredText } from '../src/domain/validation.mjs';

test('IDs survive a round trip as keys without coercion or path segments', () => {
  assert.equal(validateId('A-01_b'), 'A-01_b');
  for (const id of [null, 1, '', 'a/b', 'a.b', ' x', 'x'.repeat(101), '__proto__', 'constructor', 'prototype']) {
    assert.throws(() => validateId(id), TypeError);
  }
});

test('required labels trim whitespace and reject blank, oversized or non-text input', () => {
  assert.equal(requiredText('  Café  ', 8), 'Café');
  for (const text of [undefined, 5, {}, ' ', '', 'x'.repeat(9)]) {
    assert.throws(() => requiredText(text, 8), TypeError);
  }
});
