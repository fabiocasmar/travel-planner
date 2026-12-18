import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const npm = (...args) => execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', args,
  { cwd: root, stdio: 'inherit' });

export function verify(args, run = npm) {
  const release = args.length === 1 && args[0] === '--release';
  if (args.length && !release && (args.length !== 2 || args[0] !== '--rollback' || !args[1])) {
    throw new Error('Use --release or --rollback with one trusted previous checkout.');
  }
  run('test');
  run('run', 'test:browser');
  run('run', 'test:without-examples');
  if (existsSync(new URL('../examples/new-york/template.json', import.meta.url))) {
    run('run', 'test:example');
    run('run', 'build', '--', '--with-example');
    run('run', 'privacy', '--', 'dist');
  }
  run('run', 'build');
  run('run', 'privacy', '--', 'dist');
  if (release) {
    run('run', 'privacy', '--', '--metadata', 'dist');
    run('run', 'check:release');
  } else if (args.length) run('run', 'test:rollback', '--', resolve(args[1]));
}

if (import.meta.main ?? process.argv[1] === fileURLToPath(import.meta.url)) {
  const version = readFileSync(new URL('../.nvmrc', import.meta.url), 'utf8').trim();
  if (process.versions.node !== version) throw new Error('Use Node.js ' + version + ' for verification.');
  verify(process.argv.slice(2));
}
