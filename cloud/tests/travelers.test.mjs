import assert from 'node:assert/strict';
import test from 'node:test';
import { changedLinkTargets } from '../google-roster.mjs';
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

test('only links made ambiguous by a roster change are retired, including indistinguishable insertions', () => {
  const a = { id: 'a', name: 'Alex' }, b = { id: 'b', name: 'alex' }, c = { id: 'c', name: 'Sam' };
  const old = [a, b, c];
  const changed = next => [...changedLinkTargets(old, next)];
  assert.deepEqual(changed([a, b, { ...c, budgetMinor: 700 }]), []);
  assert.deepEqual(changed([...old, { id: 'd', name: 'Unrelated' }]), []);
  assert.deepEqual(changed([...old, { id: 'd', name: 'Alex' }]), ['a', 'b']);
  assert.deepEqual(changed([a, { ...b, name: 'Jordan' }, c]), ['a', 'b']);
  assert.deepEqual(changed([b, a, c]), ['a', 'b']);
  assert.deepEqual(changed([a, b]), ['c']);
});
