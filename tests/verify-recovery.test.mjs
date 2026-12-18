import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';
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

test('only the verification command enforces the pinned Node patch version', () => {
  const simulate = "Object.defineProperty(process.versions, 'node', { value: '24.99.0' })";
  const options = { encoding: 'utf8', env: { PATH: process.env.PATH } };
  const imported = spawnSync(process.execPath, ['--input-type=module', '-e',
    simulate + "; const { verify } = await import('./scripts/verify.mjs'); verify([], () => {})"], options);
  assert.equal(imported.status, 0);
  const command = spawnSync(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(simulate),
    'scripts/verify.mjs', '--rollback'], options);
  assert.equal(command.status, 1);
  assert.match(command.stderr, /Use Node.js/);
});

test('the runbook requires isolated verification of hosted records before switching versions', () => {
  const guide = readFileSync(new URL('../docs/private-installation.md', import.meta.url), 'utf8');
  const section = guide.split('## 5. Roll back and clean up')[1];
  const switchAt = section.indexOf('Send traffic');
  assert.ok(switchAt > 0);
  const gate = section.slice(0, switchAt).replace(/\s+/g, ' ');
  assert.match(gate, /private database backup/i);
  assert.match(gate, /restore.{0,80}isolated/i);
  for (const data of ['registry', 'access grants', 'versions', 'Trash', 'receipts', 'preferences']) {
    assert.ok(gate.includes(data), data);
  }
  assert.match(gate, /stop.{0,80}read-only/i);
});

test('Windows verification uses Node for npm scripts and keeps rollback paths as a literal argument', async () => {
  const { npmCommand } = await import('../scripts/npm-command.mjs');
  const execPath = 'C:\\Program Files\\nodejs\\node.exe';
  const installed = 'C:\\Development tools\\npm\\bin\\npm-cli.js';
  const bundled = 'C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js';
  const rollback = 'D:\\Private builds\\previous & checked';
  const args = ['run', 'test:rollback', '--', rollback];
  for (const [cli, expected] of [[installed, installed], [undefined, bundled], ['npm.cmd', bundled], ['local\\npm-cli.js', bundled]]) {
    const runtime = { platform: 'win32', execPath, env: { npm_execpath: cli } };
    assert.deepEqual(npmCommand(args, runtime), [execPath, [expected, ...args]]);
    assert.deepEqual(npmCommand(['test'], runtime), [execPath, [expected, 'test']]);
  }
});
