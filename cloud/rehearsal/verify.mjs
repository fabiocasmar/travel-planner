import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const phase = fileURLToPath(new URL('phase.mjs', import.meta.url));
const old = process.env.PLANNER_ROLLBACK_ROOT;
test('the previous server reopens the restored library without replaying payments or guest access', t => {
  let input = '{}';
  for (const name of ['seed', 'upgrade', 'interrupt', 'restore', 'rollback']) {
    const cwd = name === 'seed' || name === 'rollback' ? old : process.cwd();
    try {
      input = execFileSync(process.execPath, [phase, name], {
        cwd, input, encoding: 'utf8', timeout: 45000, maxBuffer: 2_000_000, stdio: 'pipe',
      });
      const { recovery } = JSON.parse(input);
      if (name === 'interrupt' || name === 'rollback') {
        assert.equal(recovery.readerChecked, name);
        const release = name === 'interrupt' ? 'candidate' : 'previous';
        t.diagnostic(release + ' backup reader rejected unsupported and corrupt entries');
      }
      if (name === 'interrupt') {
        assert.equal(recovery.committed, 1);
        assert.equal(recovery.scopeBefore, recovery.guests[0].scope);
        assert.match(recovery.scopeAfter, /^[0-9a-f]{64}$/);
        assert.notEqual(recovery.scopeAfter, recovery.scopeBefore);
      }
      if (name === 'restore' || name === 'rollback') {
        assert.equal(recovery.committed, 2);
        assert.equal(recovery.checked, name);
      }
    } catch (error) {
      // Do not print serialized trips, request details or server output.
      const line = String(error.stderr).match(/(?:phase|owner|archive)\.mjs:\d+/)?.[0];
      throw new Error(name + ' failed' + (line ? ' at ' + line : '') + '. Check compatibility before rollback.');
    }
    t.diagnostic(name + ' passed');
  }
});
