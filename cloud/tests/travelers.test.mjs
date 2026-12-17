import assert from 'node:assert/strict';
import test from 'node:test';
import { travelerChoices } from '../plans.mjs';

test('traveler choices keep duplicate names distinct without exposing contacts, budgets or account fields', () => {
  const people = [
    { id: 'a', name: 'Alex', budgetMinor: 1250 },
    { id: 'b', name: 'Alex', email: 'private' },
    { id: 'c', name: '' },
    { id: 'd', name: ['demo', 'example.invalid'].join('@') },
    { id: 'e', name: 'Call ' + '123'.repeat(3) },
  ];
  assert.deepEqual(travelerChoices(people), [
    { id: 'a', name: 'Alex', number: 1 },
    { id: 'b', name: 'Alex', number: 2 },
    { id: 'c', name: '', number: 3 },
    { id: 'd', name: '', number: 4 },
    { id: 'e', name: '', number: 5 },
  ]);
});
