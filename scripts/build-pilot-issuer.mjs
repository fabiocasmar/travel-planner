// The signer is a separate Vercel project. No planner, cloud SDK, environment
// files or operator credentials belong in its deployment artifact.
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { privateCategories } from './privacy-rules.mjs';

const runtime = {
  runtime: 'nodejs24.x', handler: 'pilot-issuer.mjs', launcherType: 'Nodejs',
  maxDuration: 30, regions: ['iad1'], shouldAddHelpers: false,
};
const routes = [
  { src: '^/[.]well-known/oauth-authorization-server$', methods: ['GET'], caseSensitive: true, dest: '/issuer' },
  { src: '^/token$', methods: ['POST'], caseSensitive: true, dest: '/issuer' },
  { src: '^/.*$', status: 404 },
];

export function buildPilotIssuer(directory) {
  const root = realpathSync(directory);
  const source = join(root, 'cloud', runtime.handler);
  if (realpathSync(source) !== source) throw new Error('Linked issuer input.');
  const text = readFileSync(source, 'utf8');
  if (privateCategories(text).length) throw new Error('Private data in issuer input.');

  const parent = join(root, '.private');
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  if (realpathSync(parent) !== parent) throw new Error('Linked output directory.');
  const stage = mkdtempSync(join(parent, 'vercel-issuer-'));
  try {
    const output = join(stage, '.vercel/output');
    const func = join(output, 'functions/issuer.func');
    mkdirSync(func, { recursive: true });
    writeFileSync(join(func, runtime.handler), text, { flag: 'wx' });
    writeFileSync(join(func, '.vc-config.json'), JSON.stringify(runtime, null, 2));
    writeFileSync(join(output, 'config.json'), JSON.stringify({ version: 3, routes }, null, 2));
    return stage;
  } catch (error) {
    rmSync(stage, { recursive: true, force: true });
    throw error;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('../', import.meta.url));
  console.log(relative(root, buildPilotIssuer(root)));
}
