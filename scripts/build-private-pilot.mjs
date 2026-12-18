// Build an isolated Vercel Build Output API v3 directory. This command never
// links a project, deploys it, or reads Firebase or Vercel credentials.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { devNull } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { privateCategories } from './privacy-rules.mjs';
import { buildClient } from './build.mjs';
import { buildGoogleLogin } from './build-google-login.mjs';

const modules = (folder, names) => names.map(name => folder + '/' + name + '.mjs');
const files = [
  'cloud/package.json', 'cloud/package-lock.json', 'scripts/mcp-tools.mjs',
  ...modules('cloud', [
    'access', 'activity', 'polls', 'itineraries', 'files', 'install', 'install-client', 'install-worker', 'pilot-host', 'pilot-login', 'pilot-runtime', 'pilot-sessions', 'plans',
    'private-host', 'manifest', 'records', 'remote-grants', 'remote-mcp', 'shared-delay', 'shared-itinerary', 'sync-handler',
  ]),
  ...modules('src/i18n', ['language', 'shared', 'domain', 'pilot']),
  'src/ui/today.mjs',
  ...modules('src/domain', [
    'today', 'today-plan', 'brief', 'checklist', 'copy-template', 'template', 'delay', 'exchange', 'forecast', 'ledger', 'mcp-grant', 'money', 'preferences',
    'proposals', 'receipts', 'recovery', 'reserved-stops', 'route-data', 'routes', 'transport',
    'trips', 'validation', 'visits', 'weather',
  ]),
  'src/ui/print.mjs', 'cloud/sync/index.html', 'cloud/sync/style.css', ...modules('cloud/sync', ['start', 'app', 'client', 'payments', 'activity', 'polls', 'itinerary']),
];

const runtime = {
  runtime: 'nodejs24.x', handler: 'cloud/pilot-runtime.mjs', launcherType: 'Nodejs',
  maxDuration: 45, regions: ['iad1'], shouldAddHelpers: false,
};

// Keep the browser's original path, including the slash on /shared/. The
// host serves the offline UI stub. No static assets or query selectors.
const routes = [
  { src: '^/(?:shared/(?:(?:app|client|money|payments|activity|polls|itinerary|transport|start|offline-ui|(?:ui|domain)/today|ui/print|i18n/(?:language|shared|domain))[.]mjs|style[.]css)?)?$',
    methods: ['GET'], caseSensitive: true, dest: '/pilot' },
  { src: '^/(?:session|logout|shared/api)$', methods: ['POST'], caseSensitive: true, dest: '/pilot' },
];
const remoteRoutes = [
  { src: '^/(?:mcp|[.]well-known/oauth-protected-resource/mcp|oauth/authorize|shared/remote-chat[.]mjs)$',
    methods: ['GET'], caseSensitive: true, dest: '/pilot' },
  { src: '^/(?:mcp|oauth/authorize|oauth/redeem)$', methods: ['POST'], caseSensitive: true, dest: '/pilot' },
];

function inspectDependencies(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isSymbolicLink()) throw new Error('Linked dependency.');
    const docs = /[.](?:d[.][cm]?ts|[cm]?[jt]s[.]map)$/.test(entry.name);
    const testFile = /(?:^|[.])(?:test|spec)[.][cm]?js$/.test(entry.name);
    const extras = ['.github', '.npmignore', 'test', 'tests', '__tests__', 'browser-test', 'system-test',
      'fixture', 'fixtures', '__fixtures__', 'example', 'examples'];
    if (docs || testFile || extras.includes(entry.name)) {
      rmSync(path, { recursive: true });
    } else if (/^(?:[.]git|[.]npmrc|[.]env(?:[.].*)?)$|[.](?:pem|key|p12)$/i.test(entry.name)) {
      throw new Error('Unexpected private dependency file.');
    } else if (entry.isDirectory()) inspectDependencies(path);
  }
}

export function buildPrivatePilot(directory, { remote = false, google = false, planner } = {}) {
  if (planner !== undefined && (!google || !(planner instanceof Map))) throw new TypeError('Require Google and planner assets.');
  if (typeof remote !== 'boolean' || typeof google !== 'boolean') throw new TypeError('Choose a pilot mode.');
  const root = realpathSync(directory);
  const parent = join(root, '.private');
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  if (realpathSync(parent) !== parent) throw new Error('Linked output directory.');
  const stage = mkdtempSync(join(parent, 'vercel-pilot-'));
  const output = join(stage, '.vercel/output');
  const func = join(output, 'functions/pilot.func');
  const cloud = join(func, 'cloud');
  try {
    const inputs = [...files];
    if (remote) inputs.push('cloud/pilot-consent.mjs', 'cloud/sync/remote-chat.mjs');
    if (google) inputs.push('cloud/google-login.mjs', 'cloud/google-roster.mjs', 'cloud/sync/invitations.mjs');
    if (planner) inputs.push('cloud/guest.html', 'cloud/sync/saved.html',
      ...modules('cloud/sync', ['device-days', 'offline', 'saved']), ...modules('cloud', ['guest', 'workspace', 'library', 'trash', 'options', 'outings', 'journal']),
      ...modules('src/domain', ['wishlist', 'shortlist', 'scenarios', 'alternatives', 'quotes', 'ideas', 'journal']));
    for (const name of inputs) {
      const source = join(root, name);
      if (realpathSync(source) !== source) throw new Error('Linked pilot input.');
      const text = readFileSync(source, 'utf8');
      if (privateCategories(text).length) throw new Error('Private data in pilot input.');
      const target = join(func, name);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, text, { flag: 'wx' });
    }
    const lock = JSON.parse(readFileSync(join(cloud, 'package-lock.json'), 'utf8'));
    for (const [name, pkg] of Object.entries(lock.packages)) {
      if (name && (!pkg.integrity || !pkg.resolved?.startsWith('https://registry.npmjs.org/'))) {
        throw new Error('Use locked public registry dependencies.');
      }
    }
    execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', [
      'ci', '--prefix', cloud, '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund', '--no-bin-links',
    ], {
      cwd: cloud, stdio: 'ignore',
      env: { PATH: process.env.PATH, HOME: process.env.HOME, npm_config_userconfig: devNull,
        npm_config_offline: process.env.npm_config_offline },
    });
    const dependencies = join(cloud, 'node_modules');
    if (existsSync(dependencies)) inspectDependencies(dependencies);
    writeFileSync(join(func, '.vc-config.json'), JSON.stringify(runtime, null, 2));
    const config = { version: 3, routes: [...routes, ...(remote ? remoteRoutes : [])] };
    if (google) {
      writeFileSync(join(cloud, 'google-start.mjs'), buildGoogleLogin(root), { flag: 'wx' });
      config.routes.push({ src: '^/(?:google-start|shared/invitations)[.]mjs$', methods: ['GET'],
        caseSensitive: true, dest: '/pilot' });
    }
    if (planner) {
      const target = join(cloud, 'planner');
      mkdirSync(target);
      for (const name of ['index.html', 'styles.css', 'icon.svg', 'landscape.svg', 'app.js']) {
        const text = planner.get(name);
        if (!text || privateCategories(text).length) throw new Error('Invalid planner asset.');
        writeFileSync(join(target, name), text, { flag: 'wx' });
      }
      config.crons = [{ path: '/planner/expire-trash', schedule: '0 6 * * *' }];
      config.routes.push(
        { src: '^/(?:app[.]webmanifest|app-(?:180|192|512)[.]png|install(?:-worker)?[.]js)$',
          methods: ['GET'], caseSensitive: true, dest: '/pilot' },
        { src: '^/shared/(?:(?:device-days|offline|saved)[.]mjs|saved[.]html)$',
          methods: ['GET'], caseSensitive: true, dest: '/pilot' },
        { src: '^/planner/expire-trash$', methods: ['GET'], caseSensitive: true, dest: '/pilot' },
        { src: '^/planner/(?:(?:app|guest)[.]js|styles[.]css|(?:icon|landscape)[.]svg)?$',
          methods: ['GET'], caseSensitive: true, dest: '/pilot' },
        { src: '^/planner/api$', methods: ['POST'], caseSensitive: true, dest: '/pilot' },
      );
    }
    config.routes.push({ src: '^/.*$', status: 404 });
    writeFileSync(join(output, 'config.json'), JSON.stringify(config, null, 2));
    return stage;
  } catch (error) {
    rmSync(stage, { recursive: true, force: true });
    throw error;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const options = process.argv.slice(2);
  if (options.some(opt => !['--with-remote', '--with-google', '--with-planner'].includes(opt))) {
    throw new Error('Usage: node scripts/build-private-pilot.mjs [--with-remote] [--with-google] [--with-planner]');
  }
  console.log(relative(root, buildPrivatePilot(root, {
    planner: options.includes('--with-planner') ? await buildClient(root, { hosted: true, write: false }) : undefined,
    remote: options.includes('--with-remote'), google: options.includes('--with-google'),
  })));
}
