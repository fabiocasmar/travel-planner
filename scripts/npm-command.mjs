import { win32 } from 'node:path';

// Windows cannot execute npm.cmd directly. Use Node's bundled CLI when
// verification starts outside an npm script. Keep every argument separate,
// including an operator-provided rollback path.
export function npmCommand(args, runtime = process) {
  if (runtime.platform !== 'win32') return ['npm', args];
  const { execPath, env: { npm_execpath: cli } } = runtime;
  const script = cli && win32.isAbsolute(cli) && win32.basename(cli) === 'npm-cli.js'
    ? cli : win32.join(win32.dirname(execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  return [execPath, [script, ...args]];
}
