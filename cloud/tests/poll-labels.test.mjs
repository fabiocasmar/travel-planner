import assert from 'node:assert/strict';
import test from 'node:test';
import { leaders, publicChoices } from '../polls.mjs';
import { shared } from '../../src/i18n/shared.mjs';
import { planner } from '../../src/i18n/planner.mjs';

test('poll choices retain original public labels and reject private or ambiguous options', () => {
  const pair = second => ['Walk', second];
  const source = ['  Café  ', 'Gallery', 'Museum'];
  assert.deepEqual(publicChoices(source), ['Café', 'Gallery', 'Museum']);
  assert.equal(source[0], '  Café  ');
  assert.equal(publicChoices(Array.from({ length: 8 }, (_, i) => 'x'.repeat(79) + i)).length, 8);
  for (const value of [
    ' ', 'wAlK', 'Ｗａｌｋ', 'x'.repeat(81), 'Walk\u200b', 'Line\nbreak', 'Name\tfield', 'www.example.test',
    'https://example.test', 'example.test/book', 'ftp://example.test', 'tel:1234', '555 111 2222',
    ['person', 'example.test'].join('@'), 'PNR ' + ['ID', '12345'].join(''), { private: 'Hidden' }, null, 123,
  ]) assert.throws(() => publicChoices(pair(value)), TypeError);
});

test('a poll has no leader at zero and all tied leaders keep the original option order', () => {
  assert.deepEqual(leaders([0, 0]), []);
  assert.deepEqual(leaders([1, 3, 2, 3]), [1, 3]);
  assert.deepEqual(leaders([1, 1, 1]), [0, 1, 2]);
  assert.deepEqual(leaders([9, 8]), [0]);
});

test('poll labels stay in the online catalog and include states, review and recovery', () => {
  for (const label of [
    'Group poll', 'Refresh poll', 'Voting open', 'Voting closed', 'New poll', 'Close poll', 'Save vote', 'Change vote',
    'Tie · {0}', 'Leading · {0}', 'Winner · {0}', 'No group poll yet.', 'Poll topic', 'Review outcome',
    'Apply to trip', 'Vote saved.', 'No winner. The owner can open another poll.', 'Total votes · {0}',
    'Poll access ended. Reopen the trip.', 'The poll or trip changed. Refresh the poll or reopen the trip.',
    'Replace unreadable poll', 'This poll cannot be read. You can replace it or try refreshing.',
    'This poll cannot be read. Ask the owner to replace it.', 'Confirm that the unreadable poll can be deleted.',
    'I understand that replacing this unreadable poll deletes its votes and results.',
    'The poll or trip changed. Copy your options before reopening the trip.',
  ]) {
    assert.ok(shared[label]?.trim() && shared[label] !== label, label);
    assert.ok(!Object.hasOwn(planner, label), label);
  }
  // Both poll choices and disrupted-day alternatives use this generic label.
  assert.equal(shared['Option {0}'], 'Opción {0}');
  assert.equal(planner['Option {0}'], shared['Option {0}']);
});

test('accommodation labels ending in tel keep the colon while contact schemes stay private', () => {
  const choices = ['Hotel: Marina', 'Hostel: Garden', 'Motel: Blue', 'Hôtel: Port', 'Castel: Lake'];
  assert.deepEqual(publicChoices(choices), choices);
  for (const label of ['tel:1234', 'Info (TEL:1234)', 'Call tel：1234', 'mailto:local', 'Desk: https:example']) {
    assert.throws(() => publicChoices(['A', label]), TypeError);
  }
});
