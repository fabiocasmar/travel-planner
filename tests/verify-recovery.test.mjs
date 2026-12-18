import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import test from 'node:test';
import { verify } from '../scripts/verify.mjs';

test('verification always checks the ordinary package and selects recovery only with an explicit checkout', () => {
  const run = args => {
    const calls = [];
    verify(args, (...command) => calls.push(command));
    return calls;
  };
  const usual = run([]);
  assert.ok(usual.some(call => call.includes('test:browser')));
  assert.ok(!usual.some(call => call.includes('test:rollback')));
  assert.deepEqual(run(['--rollback', '../previous build']), [...usual, ['run', 'test:rollback', '--', resolve('../previous build')]]);
  for (const args of [['--rollback'], ['--rollback', ''], ['--rollback', 'a', 'b'], ['--other', 'a']]) {
    const calls = [];
    assert.throws(() => verify(args, (...command) => calls.push(command)), /rollback/);
    assert.deepEqual(calls, []);
  }
});
