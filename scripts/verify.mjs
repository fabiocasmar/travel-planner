import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const npm = (...args) => execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', args,
  { cwd: root, stdio: 'inherit' });
const version = readFileSync(new URL('../.nvmrc', import.meta.url), 'utf8').trim();
if (process.versions.node !== version) throw new Error('Use Node.js ' + version + ' for verification.');

npm('test');
npm('run', 'test:browser');
npm('run', 'test:without-examples');
if (existsSync(new URL('../examples/new-york/template.json', import.meta.url))) {
  npm('run', 'test:example');
  npm('run', 'build', '--', '--with-example');
  npm('run', 'privacy', '--', 'dist');
}
npm('run', 'build');
npm('run', 'privacy', '--', 'dist');
