import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const phase = fileURLToPath(new URL('phase.mjs', import.meta.url));
const old = process.env.PLANNER_ROLLBACK_ROOT;
test('an earlier server reads the upgraded trip, replays an expense once and protects recovery data', t => {
  let input = '{}';
  for (const name of ['seed', 'upgrade', 'rollback']) {
    const cwd = name === 'upgrade' ? process.cwd() : old;
    try {
      input = execFileSync(process.execPath, [phase, name], {
        cwd, input, encoding: 'utf8', timeout: 45000, stdio: 'pipe',
      });
      JSON.parse(input);
    } catch (error) {
      // Do not print serialized trips, request details or server output.
      const line = String(error.stderr).match(/phase\.mjs:(\d+)/)?.[1];
      throw new Error(name + ' failed' + (line ? ' at phase.mjs line ' + line : '') + '. Check compatibility before rollback.');
    }
    t.diagnostic(name + ' passed');
  }
});
