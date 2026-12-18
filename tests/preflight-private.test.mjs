import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildClient } from '../scripts/build.mjs';
import { inventory } from '../scripts/distribution.mjs';
import { preflight } from '../scripts/preflight-private.mjs';

const account = ['personal', 'example.invalid'].join('@');
const projectId = ['travel-planner', 'qa', 'abc123'].join('-');
const projectNumber = '123456789101';
const ownerUid = 'owner-identity';
const tripId = 'synthetic-trip';
const userId = 'personal-user';
const teamId = 'team_Example';
const hidden = 'sensitive-fixture-value';
const credential = 'local-fixture-credential';
const host = kind => ({ projectId: ['prj', kind].join('_'), origin: 'https://' + kind + '.example.invalid', rollbackId: 'dpl_' + kind });
const planner = host('planner'), issuer = host('issuer');
const authDomain = projectId + '.firebaseapp.com';
const hostingDomain = projectId + '.web.app';
const plannerHost = new URL(planner.origin).hostname;
const config = remote => ({
  google: { account, projectId, projectNumber, ownerUid, tripId },
  vercel: { userId, teamId, planner, ...(remote && { issuer }) },
});
const privatePath = '/private/cli-profile';
const command = ['--hosted', '--global-config', privatePath, '--vercel-cli', '/opt/testing/vercel'];
const expectRedacted = result => {
  for (const word of [account, projectId, projectNumber, ownerUid, tripId, userId, teamId, privatePath, hidden, credential,
    planner.origin, planner.projectId, planner.rollbackId, issuer.projectId, issuer.origin]) {
    assert.ok(!JSON.stringify(result).includes(word), 'Diagnostics included private fixture data');
  }
};

function fixtures(remote = false) {
  const variable = (key, type = 'encrypted', value = hidden) => ({ key, type, value, target: ['production'] });
  const sensitive = key => variable(key, 'sensitive');
  const settings = [
    ...['PILOT_AUTH', 'PILOT_ORIGIN', 'PILOT_UIDS', 'PILOT_PROJECT_ID', 'PILOT_PROJECT_NUMBER',
      'PILOT_WEB_KEY', 'PILOT_TRIP_ID', 'NODE_OPTIONS'].map(name => variable(name)),
    sensitive('PILOT_SESSION_KEY'), sensitive('CRON_SECRET'),
    ...(remote ? [variable('PILOT_REMOTE'), variable('PILOT_ISSUER'), variable('PILOT_PUBLIC_JWK'),
      sensitive('PILOT_BINDING_KEY'), sensitive('PILOT_EXCHANGE_KEY')] : []),
  ];
  const metadata = {
    identity: { core: { account, project: projectId } },
    userinfo: { email: account, email_verified: true },
    project: { projectId, projectNumber, lifecycleState: 'ACTIVE' },
    billing: { projectId, billingEnabled: false },
    database: { name: 'projects/' + projectId + '/databases/(default)', type: 'FIRESTORE_NATIVE', freeTier: true,
      databaseEdition: 'STANDARD', pointInTimeRecoveryEnablement: 'POINT_IN_TIME_RECOVERY_DISABLED' },
    login: { authorizedDomains: [plannerHost, authDomain, hostingDomain],
      signIn: { email: { enabled: false }, anonymous: {} },
      client: { permissions: { disabledUserSignup: true, disabledUserDeletion: true } } },
    google: { enabled: true },
    users: { users: [{ localId: ownerUid, emailVerified: true, providerUserInfo: [{ providerId: 'google.com', rawId: 'linked' }] }] },
    registry: { fields: { ownerUid: { stringValue: ownerUid } } },
    member: { fields: { role: { stringValue: 'owner' } } },
    vercel: { user: { id: userId } },
    team: { id: teamId, billing: { plan: 'hobby' }, membership: { role: 'OWNER', confirmed: true } },
  };
  for (const site of [planner, issuer]) {
    const host = new URL(site.origin).hostname;
    metadata[site.projectId] = {
      project: { id: site.projectId, accountId: teamId, nodeVersion: '24.x' },
      alias: { alias: host, projectId: site.projectId, deploymentId: site.rollbackId },
      deployment: { id: site.rollbackId, projectId: site.projectId, readyState: 'READY', target: 'production' },
      env: { envs: site === planner ? settings : [
        variable('PILOT_ORIGIN'), variable('PILOT_ISSUER'), sensitive('PILOT_EXCHANGE_KEY'), sensitive('PILOT_SIGNING_JWK'),
      ] },
    };
  }
  const state = { metadata, calls: [], settings, target: structuredClone(config(remote)) };
  const env = { HOME: '/private/home', PATH: '/opt/testing', CLOUDSDK_CONFIG: privatePath,
    VERCEL_TOKEN: hidden, GOOGLE_APPLICATION_CREDENTIALS: hidden, NODE_OPTIONS: hidden };
  const spawn = (file, args, options) => {
    state.calls.push({ file, args, options });
    const success = data => ({ status: 0, stdout: typeof data === 'string' ? data : JSON.stringify(data), stderr: hidden });
    if (file === 'gcloud') {
      if (args[0] === 'config') return success(metadata.identity);
      if (args[0] === 'billing') {
        assert.deepEqual(args, ['billing', 'projects', 'describe', projectId, '--format=json', '--quiet']);
        if (state.denied === 'billing') return { status: 1, stderr: hidden };
        return success(metadata.billing);
      }
      if (args[0] === 'auth' && args[1] === 'print-access-token') {
        return state.expired ? { status: 1, stderr: hidden } : success(credential);
      }
    }
    if (!['vercel', '/opt/testing/vercel'].includes(file) || args[0] !== 'api') throw new Error(hidden);
    const { pathname, searchParams } = new URL(args[1], 'https://api.vercel.com');
    if (pathname === '/v2/user') return success(metadata.vercel);
    if (pathname === '/v2/teams/' + teamId) return success(metadata.team);
    for (const site of [planner, issuer]) {
      const data = metadata[site.projectId];
      if (pathname === '/v9/projects/' + site.projectId) return success(data.project);
      if (pathname === '/v4/aliases/' + new URL(site.origin).hostname) return success(data.alias);
      if (pathname === '/v4/aliases' && searchParams.get('domain') === new URL(site.origin).hostname) {
        if (state.aliasFailure) return { status: 1, stderr: hidden };
        return success(data.aliases);
      }
      if (pathname === '/v7/deployments' && searchParams.get('projectId') === site.projectId
        && searchParams.get('target') === 'production') {
        if (state.deploymentFailure) return { status: 1, stderr: hidden };
        return success(data.deployments);
      }
      if (pathname === '/v13/deployments/' + site.rollbackId) return success(data.deployment);
      if (pathname === '/v10/projects/' + site.projectId + '/env') return success(data.env);
    }
    throw new Error(hidden);
  };
  const request = async (url, options) => {
    state.calls.push({ url: String(url), options });
    if (state.networkFailure) return new Response(hidden, { status: 401 });
    const { pathname } = new URL(url);
    const paths = {
      '/v1/userinfo': 'userinfo',
      ['/v1/projects/' + projectId]: 'project',
      ['/v1/projects/' + projectId + '/databases/(default)']: 'database',
      ['/admin/v2/projects/' + projectId + '/config']: 'login',
      ['/admin/v2/projects/' + projectId + '/defaultSupportedIdpConfigs/google.com']: 'google',
      ['/v1/projects/' + projectId + '/accounts:lookup']: 'users',
      ['/v1/projects/' + projectId + '/databases/(default)/documents/tripAccess/' + tripId]: 'registry',
      ['/v1/projects/' + projectId + '/databases/(default)/documents/tripAccess/' + tripId + '/members/' + ownerUid]: 'member',
    };
    if (!Object.hasOwn(paths, pathname)) throw new Error(hidden);
    if (paths[pathname] === state.denied) return Response.json({ error: { message: hidden,
      details: [{ reason: state.reason, metadata: { service: hidden, consumer: projectNumber } }] } }, { status: 403 });
    return Response.json(metadata[paths[pathname]]);
  };
  state.env = env;
  state.run = (args = [...command, ...(remote ? ['--with-remote'] : [])], options = {}) =>
    preflight(args, { platform: 'linux', env, spawn, request, audit: async () => {}, read: () => JSON.stringify(state.target), ...options });
  return state;
}

test('offline preflight never consults a provider, requests credentials or exposes a failed audit', async () => {
  const state = fixtures();
  const offline = await state.run([], { read: () => assert.fail('No settings needed') });
  assert.equal(offline.ok, true);
  assert.match(offline.report, /offline/i);
  assert.match(offline.report, /hosted.*not checked/i);
  const empty = await state.run(command, { audit: async () => { throw new Error(hidden); } });
  assert.equal(empty.ok, false);
  assert.match(empty.report, /offline/i);
  expectRedacted(empty);
  assert.deepEqual(state.calls, []);
});

test('the command rejects an unrelated working directory and invalid flags without exposing paths or inputs', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'preflight-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  for (const args of [[], ['--token', hidden], ['--with-remote'], ['--initial'], ['--hosted', '--global-config']]) {
    const file = fileURLToPath(new URL('../scripts/preflight-private.mjs', import.meta.url));
    const result = spawnSync(process.execPath, [file, ...args], { cwd, env: { PATH: process.env.PATH }, input: hidden, encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /STOP/);
    assert.doesNotMatch(result.stderr, /Error:|stack|preflight-/);
    assert.equal(result.stdout, '');
    expectRedacted(result.stderr);
  }
});

test('a real hosted checkout requires all three locked packages before it reads private settings', async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'planner-checkout-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd, stdio: 'pipe' });
  const put = (path, text) => writeFileSync(join(cwd, path), text);
  git('init', '-q');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', ['fixture', 'users.noreply.github.com'].join('@'));
  git('config', 'commit.gpgsign', 'false');
  // The no-example suite runs in a nested copy. Use the top-level index
  // for tracked names and take only the selected files from the copy under test.
  const source = realpathSync(new URL('../', import.meta.url));
  const inputs = ['LICENSE', 'src', 'package.json', 'package-lock.json', 'cloud/package-lock.json', 'docs/dependencies.md',
    'scripts/preflight-private.mjs', 'scripts/distribution.mjs', 'scripts/audit-git.mjs', 'scripts/build.mjs',
    'scripts/privacy.mjs', 'scripts/privacy-rules.mjs'];
  const tracked = execFileSync('git', ['ls-files', '--full-name', '-z', '--', ...inputs.map(name => ':(top)' + name)],
    { cwd: source, encoding: 'utf8' }).split('\0').filter(Boolean);
  for (const name of tracked) {
    const from = join(source, name), to = join(cwd, name);
    assert.ok(lstatSync(from).isFile() && realpathSync(from) === from);
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(from, to);
  }
  put('.gitignore', 'dist/\nnode_modules/\n');
  put('.nvmrc', process.versions.node);
  git('add', '.');
  git('commit', '-qm', 'Synthetic checkout');
  git('cat-file', '-e', 'HEAD:scripts/privacy.mjs');

  function run(...args) {
    const result = spawnSync(process.execPath, ['scripts/preflight-private.mjs', ...args], {
      cwd, input: hidden, encoding: 'utf8', env: { PATH: process.env.PATH },
    });
    expectRedacted([result.stdout, result.stderr]);
    assert.doesNotMatch(result.stderr, /Error:|stack|planner-checkout-/);
    return result;
  }
  function stopped(label, args = ['--hosted']) {
    const result = run(...args);
    assert.equal(result.status, 1, label);
    assert.equal(result.stdout, '', label);
    assert.equal(result.stderr.trimEnd(),
      'STOP. Check the clean checkout, pinned Node version, locked dependencies and default offline package in dist.', label);
  }
  const lock = JSON.parse(readFileSync(join(cwd, 'cloud/package-lock.json')));
  function install(name, fields = {}) {
    const path = 'cloud/node_modules/' + name;
    mkdirSync(join(cwd, path), { recursive: true });
    const version = lock.packages['node_modules/' + name].version;
    put(path + '/package.json', JSON.stringify({ name, version, ...fields }));
  }
  function checkUnbuilt(label) {
    assert.equal(git('status', '--porcelain').length, 0);
    assert.equal(existsSync(join(cwd, 'dist')), false);
    stopped(label + ' offline', []);
    stopped(label + ' hosted');
  }
  await t.test('a fresh checkout without dependencies stops offline and hosted checks', () => {
    assert.equal(existsSync(join(cwd, 'node_modules')), false);
    checkUnbuilt('empty checkout');
  });

  // Only the local build tool is needed. No provider adapter or live settings enter the fixture.
  mkdirSync(join(cwd, 'node_modules'));
  const esbuild = dirname(fileURLToPath(import.meta.resolve('esbuild/package.json')));
  symlinkSync(esbuild, join(cwd, 'node_modules/esbuild'), 'junction');
  await t.test('an installed build tool without dist still stops both checks', () => {
    assert.ok(existsSync(join(cwd, 'node_modules/esbuild/package.json')));
    checkUnbuilt('missing distribution');
  });

  await buildClient(cwd);
  assert.equal(run().status, 0);
  stopped('missing cloud install');
  const names = ['firebase-admin', 'firebase', 'jose'];
  for (const name of names) install(name);
  // Malformed input must only be considered after the checkout has passed.
  const nextStep = process.platform === 'win32' ? /^STOP\. Run hosted checks on macOS, Linux or WSL/
    : /^STOP\. Supply the private expectation document/;
  assert.match(run('--hosted', '--initial').stderr, nextStep);
  for (const name of names) {
    install(name, { version: hidden });
    stopped('version drift for ' + name);
    install(name);
  }
  put('cloud/node_modules/jose/package.json', hidden);
  stopped('malformed manifest');
  install('jose');
  install('firebase', { name: hidden });
  stopped('wrong package at the expected version');
  install('firebase');
  delete lock.packages['node_modules/jose'];
  put('cloud/package-lock.json', JSON.stringify(lock));
  put('docs/dependencies.md', inventory(cwd));
  git('commit', '-qam', 'Remove one host lock entry');
  assert.equal(run().status, 0);
  stopped('missing lock entry with a current license inventory');
});

for (const remote of [false, true]) test('private preflight checks only the selected services with redacted, read-only adapters · chat ' + remote, async () => {
  const state = fixtures(remote);
  const result = await state.run();
  assert.equal(result.ok, true, result.report);
  assert.match(result.report, /manual/i);
  assert.match(result.report, remote ? /issuer/i : /chat disabled/i);
  expectRedacted(result);
  const google = state.calls.filter(call => call.url);
  assert.equal(google.length, 8);
  assert.equal(state.calls.filter(call => call.file === 'gcloud' && call.args[0] === 'billing').length, 1);
  for (const { url, options } of google) {
    assert.equal(new URL(url).protocol, 'https:');
    assert.ok(new URL(url).hostname.endsWith('.googleapis.com'));
    assert.equal(new Headers(options.headers).get('authorization'), 'Bearer ' + credential);
    const identity = url === 'https://openidconnect.googleapis.com/v1/userinfo';
    assert.equal(new Headers(options.headers).get('x-goog-user-project'), identity ? null : projectId);
    if (new URL(url).pathname.endsWith('/userinfo')) assert.ok(identity);
    assert.equal(options.redirect, 'error');
    assert.equal(options.method ?? 'GET', url.includes('accounts:lookup') ? 'POST' : 'GET');
    assert.ok(!url.includes(credential));
    if (url.includes('/documents/')) assert.ok(new URL(url).searchParams.has('mask.fieldPaths'));
    if (url.includes('accounts:lookup')) assert.deepEqual(JSON.parse(options.body), { localId: [ownerUid] });
  }
  for (const { file, args, options } of state.calls.filter(call => call.file)) {
    assert.ok(options.timeout > 0);
    assert.ok(!options.shell);
    assert.ok(!JSON.stringify({ args, options }).includes(hidden));
    for (const item of [credential, account, ownerUid, tripId]) assert.ok(!args.join(' ').includes(item));
    if (file === 'gcloud') {
      assert.equal(options.env.CLOUDSDK_CONFIG, privatePath);
      assert.equal(options.env.CLOUDSDK_CORE_DISABLE_FILE_LOGGING, 'true');
    } else {
      assert.equal(args[0], 'api');
      assert.equal(args[args.indexOf('--method') + 1], 'GET');
      assert.equal(args[args.indexOf('--global-config') + 1], privatePath);
      assert.doesNotMatch(args.join(' '), /decrypt|--token|--verbose/);
      if (args[1].includes('/projects/') || args[1].includes('/aliases/') || args[1].includes('/deployments/')) {
        assert.equal(new URL(args[1], 'https://api.vercel.com').searchParams.get('teamId'), teamId);
      }
    }
  }
  assert.equal(state.calls.some(call => call.args?.join(' ').includes(issuer.projectId)), remote);
});

test('only the Vercel subprocess inherits the selected XDG data directory', async () => {
  for (const folder of ['/private/sample data', 'relative/profile data']) {
    const state = fixtures();
    state.env.XDG_DATA_HOME = folder;
    state.env.XDG_CONFIG_HOME = hidden;
    const result = await state.run(['--hosted']);
    assert.ok(result.ok, result.report);
    expectRedacted(result);
    assert.ok(!result.report.includes(folder));
    const calls = state.calls.filter(call => call.file === 'vercel');
    assert.ok(calls.length > 1);
    for (const { args, options } of calls) {
      assert.equal(options.env.XDG_DATA_HOME, resolve(folder));
      assert.deepEqual(Object.keys(options.env).sort(),
        ['CI', 'HOME', 'NO_COLOR', 'PATH', 'VERCEL_TELEMETRY_DISABLED', 'XDG_DATA_HOME']);
      assert.ok(!args.includes('--global-config') && !args.join(' ').includes(folder));
    }
    for (const { options } of state.calls.filter(call => call.file === 'gcloud')) {
      assert.equal(options.env.CLOUDSDK_CONFIG, privatePath);
      assert.ok(!Object.hasOwn(options.env, 'XDG_DATA_HOME'));
    }
    state.metadata.vercel.user.id = 'different-user';
    const denied = await state.run(['--hosted']);
    assert.ok(!denied.ok && denied.report.includes('personal Vercel login'));
    assert.ok(!denied.report.includes(folder));
    expectRedacted(denied);
  }
});

test('an explicit Vercel profile takes precedence and an empty XDG value preserves the default', async () => {
  for (const explicit of [true, false]) {
    const state = fixtures();
    state.env.XDG_DATA_HOME = explicit ? hidden : '';
    const result = await state.run(explicit ? command : ['--hosted']);
    assert.ok(result.ok, result.report);
    expectRedacted(result);
    const calls = state.calls.filter(call => call.file === (explicit ? '/opt/testing/vercel' : 'vercel'));
    assert.ok(calls.length > 1);
    for (const { args, options } of calls) {
      assert.ok(!Object.hasOwn(options.env, 'XDG_DATA_HOME'));
      assert.equal(args.includes('--global-config'), explicit);
      if (explicit) assert.equal(args[args.indexOf('--global-config') + 1], privatePath);
    }
  }
});

async function expectSettingsStop(state, args) {
  const result = await state.run(args);
  assert.equal(result.ok, false);
  assert.match(result.report, /^STOP\./);
  expectRedacted(result);
  assert.deepEqual(state.calls, []);
  return result.report;
}

test('any issuer section requires chat scope, including falsy values and a new site', async () => {
  for (const initial of [false, true]) {
    const args = [...command, ...(initial ? ['--initial'] : [])];
    for (const entry of [issuer, { projectId: issuer.projectId, origin: issuer.origin }, null, false, 0, '', [], {}]) {
      const state = initial ? initialFixture(true) : fixtures(true);
      state.target.vercel.issuer = entry;
      await expectSettingsStop(state, args);
    }
    const missing = initial ? initialFixture() : fixtures();
    await expectSettingsStop(missing, [...args, '--with-remote']);
  }
});

test('a malformed issuer is rejected even with explicit chat scope and initial mode', async () => {
  for (const initial of [false, true]) {
    const args = [...command, '--with-remote', ...(initial ? ['--initial'] : [])];
    for (const entry of [null, false, 0, '', [], {}, hidden,
      { ...issuer, projectId: issuer.projectId + '/extra' }, { ...issuer, origin: 'http://issuer.example.invalid' },
      { ...issuer, rollbackId: 'dpl_invalid/path' }, { ...issuer, token: hidden }]) {
      const state = initial ? initialFixture(true) : fixtures(true);
      state.target.vercel.issuer = entry;
      await expectSettingsStop(state, args);
    }
  }
});

test('an issuer without its own rollback target cannot use a first-install check implicitly', async () => {
  const state = initialFixture(true, ['issuer']);
  await expectSettingsStop(state, command);
  await expectSettingsStop(state, [...command, '--with-remote']);
  assert.equal((await state.initial()).ok, true);
});

test('an issuer section and --with-remote must be selected together, with explicit recovery guidance', async () => {
  for (const [state, args] of [[fixtures(true), command], [fixtures(), [...command, '--with-remote']]]) {
    const report = await expectSettingsStop(state, args);
    assert.match(report, /--with-remote/);
    assert.match(report, /issuer/);
  }
});

test('malformed or cross-project expectations stop before any provider call', async () => {
  for (const change of [
    target => { target.vercel = null; },
    target => { target.vercel = []; },
    target => { target.vercel.role = hidden; },
    target => { target.vercel.issuer.rollbackId = false; },
    target => { target.vercel.issuer.rollbackId = ''; },
    target => delete target.google.ownerUid,
    target => { target.google.token = hidden; },
    target => { target.vercel.planner = { ...planner, origin: planner.origin + '/' }; },
    target => { target.vercel.planner = { ...planner, origin: 'https://' + authDomain }; },
    target => { target.vercel.planner = { ...planner, origin: 'https://' + hostingDomain }; },
    target => { target.vercel.planner = { ...planner, projectId: ['..', 'other'].join('/') }; },
    target => { target.vercel.issuer = planner; },
  ]) {
    const state = fixtures(true);
    change(state.target);
    const result = await state.run();
    assert.equal(result.ok, false);
    expectRedacted(result);
    assert.deepEqual(state.calls, []);
  }
});

for (const [label, change] of [
  ['wrong gcloud account', state => { state.metadata.identity.core.account = hidden; }],
  ['wrong gcloud project', state => { state.metadata.identity.core.project = hidden; }],
  ['impersonated account', state => { state.metadata.identity.auth = { impersonate_service_account: hidden }; }],
  ['stale credentials', state => { state.expired = true; }],
  ['unauthorized token', state => { state.networkFailure = true; }],
  ['unverified email', state => { state.metadata.userinfo.email_verified = false; }],
  ['non-boolean verification', state => { state.metadata.userinfo.email_verified = 'false'; }],
  ['wrong signed-in identity', state => { state.metadata.userinfo.email = hidden; }],
  ['wrong project number', state => { state.metadata.project.projectNumber = hidden; }],
  ['billing enabled', state => { state.metadata.billing.billingEnabled = true; }],
  ['linked billing even if disabled', state => { state.metadata.billing.billingAccountName = hidden; }],
  ['billing permissions denied', state => { state.denied = 'billing'; }],
  ['billing describes another project', state => { state.metadata.billing.projectId = hidden; }],
  ['unknown billing', state => delete state.metadata.billing.billingEnabled],
  ['paid database', state => { state.metadata.database.freeTier = false; }],
  ['wrong database type', state => { state.metadata.database.type = 'DATASTORE_MODE'; }],
  ['wrong database edition', state => { state.metadata.database.databaseEdition = 'ENTERPRISE'; }],
  ['wrong authorized domain', state => { state.metadata.login.authorizedDomains = ['another.example.invalid']; }],
  ['Google sign-in disabled', state => { state.metadata.google.enabled = false; }],
  ['anonymous sign-in', state => { state.metadata.login.signIn.anonymous.enabled = true; }],
  ['unverified owner', state => { state.metadata.users.users[0].emailVerified = false; }],
  ['unlinked Google account', state => { state.metadata.users.users[0].providerUserInfo = []; }],
  ['disabled owner', state => { state.metadata.users.users[0].disabled = true; }],
  ['wrong trip owner', state => { state.metadata.registry.fields.ownerUid.stringValue = hidden; }],
  ['wrong membership', state => { state.metadata.member.fields.role.stringValue = 'viewer'; }],
  ['wrong Vercel user', state => { state.metadata.vercel.user.id = hidden; }],
  ['wrong Vercel team', state => { state.metadata.team.id = hidden; }],
  ['paid plan', state => { state.metadata.team.billing.plan = 'pro'; }],
  ['wrong hosting project', state => { state.metadata[planner.projectId].project.accountId = hidden; }],
  ['wrong alias', state => { state.metadata[planner.projectId].alias.alias = 'other.example.invalid'; }],
  ['wrong rollback deployment', state => { state.metadata[planner.projectId].alias.deploymentId = hidden; }],
  ['unready rollback', state => { state.metadata[planner.projectId].deployment.readyState = 'ERROR'; }],
  ['missing setting', state => state.settings.pop()],
  ['exposed variable', state => { state.settings.at(-1).target.push('preview'); }],
  ['non-sensitive session key', state => { state.settings.find(row => row.key === 'PILOT_SESSION_KEY').type = 'encrypted'; }],
  ['unexpected private key', state => state.settings.push({ key: 'PILOT_SIGNING_JWK', type: 'sensitive', target: ['production'] })],
  ['remote opt-in missing', state => state.settings.push({ key: 'PILOT_REMOTE', type: 'encrypted', target: ['production'] })],
]) test('private preflight stops safely on ' + label, async () => {
  const state = fixtures();
  change(state);
  const result = await state.run();
  assert.equal(result.ok, false, label);
  expectRedacted(result);
});

test('the issuer must have a matching production alias, isolated credentials and a sensitive signing key', async () => {
  for (const change of [
    site => { site.alias.deploymentId = planner.rollbackId; },
    site => { site.env.envs.at(-1).type = 'plain'; },
    site => { site.env.envs.push({ key: 'GOOGLE_APPLICATION_CREDENTIALS', target: ['production'] }); },
    site => { site.env.envs.push({ key: 'PILOT_UIDS', target: ['production'] }); },
  ]) {
    const state = fixtures(true);
    change(state.metadata[issuer.projectId]);
    const result = await state.run();
    assert.equal(result.ok, false);
    expectRedacted(result);
  }
});

test('both account checks must pass before looking up any owner or membership', async () => {
  for (const change of [
    state => { state.metadata.vercel.user.id = hidden; },
    state => { state.metadata.team.membership.role = 'MEMBER'; },
    state => { state.metadata.team.membership.confirmed = false; },
    state => { state.metadata.team.billing.plan = 'enterprise'; },
    state => { state.metadata.billing.billingEnabled = true; },
  ]) {
    const state = fixtures();
    change(state);
    assert.equal((await state.run()).ok, false);
    assert.ok(state.calls.every(call => !call.url || !/accounts:lookup|documents\//.test(call.url)));
  }
});

test('malformed CLI, token and provider responses never reach diagnostics', async () => {
  for (const failure of [
    { read: () => hidden },
    { read: () => { throw new Error(hidden); } },
    { spawn: () => ({ status: 1, stdout: hidden, stderr: hidden }) },
    { spawn: () => { throw new Error(hidden); } },
    { spawn: () => ({ status: 0, stdout: hidden }) },
    { request: () => { throw new Error(hidden); } },
    { request: () => new Response(hidden) },
  ]) {
    const result = await fixtures().run(command, failure);
    assert.equal(result.ok, false);
    assert.match(result.report, /STOP/);
    expectRedacted(result);
  }
});

test('visible configuration must match the approved origin, owner, Google mode and optional service choice', async () => {
  for (const key of ['PILOT_UIDS', 'PILOT_ORIGIN', 'PILOT_PROJECT_NUMBER', 'PILOT_PROJECT_ID', 'PILOT_AUTH',
    'PILOT_TRIP_ID', 'PILOT_ISSUER', 'PILOT_REMOTE', 'NODE_OPTIONS']) {
    const state = fixtures(true);
    Object.assign(state.settings.find(row => row.key === key), { type: 'plain', value: hidden });
    const result = await state.run();
    assert.equal(result.ok, false, key);
    expectRedacted(result);
  }
});

for (const [mode, remote, site] of [
  ['planner', false, planner], ['chat planner', true, planner], ['issuer', true, issuer],
]) test('only the exact variable set can pass for the ' + mode, async () => {
  for (const [key, target, type] of [
    ['NODE_TLS_REJECT_UNAUTHORIZED', 'production', 'plain'],
    ['HTTPS_PROXY', 'production', 'encrypted'],
    ['NODE_EXTRA_CA_CERTS', 'production', 'plain'],
    ['SSL_CERT_FILE', 'production', 'plain'],
    ['API_TOKEN', 'preview', 'sensitive'],
    ['UNRELATED', 'development', 'encrypted'],
    [hidden, 'production', 'sensitive'],
    ...(site === issuer ? [['NODE_OPTIONS', 'production', 'plain']] : []),
  ]) {
    const state = fixtures(remote);
    const value = key === 'NODE_TLS_REJECT_UNAUTHORIZED' ? '0' : hidden;
    state.metadata[site.projectId].env.envs.push({ key, target: [target], type, value });
    const result = await state.run();
    assert.equal(result.ok, false, mode + ' accepted an extra project variable');
    assert.match(result.report, /variable/);
    assert.ok(!result.report.includes(key));
    expectRedacted(result);
    assert.ok(state.calls.every(call => !call.url || !/accounts:lookup|documents\//.test(call.url)));
  }
});

test('malformed project variable scopes cannot stand in for absent branch or custom targets', async () => {
  const valid = fixtures(true);
  Object.assign(valid.settings[0], { gitBranch: null, customEnvironmentIds: [] });
  assert.equal((await valid.run()).ok, true);
  for (const options of [{ gitBranch: false }, { customEnvironmentIds: {} }, { customEnvironmentIds: '' }]) {
    const state = initialFixture(true);
    Object.assign(state.metadata[issuer.projectId].env.envs[0], options);
    const result = await state.initial();
    assert.equal(result.ok, false);
    assert.match(result.report, /issuer variable/);
    expectRedacted(result);
  }
});

test('ambiguous variables, inherited credentials and custom environment targets fail closed', async () => {
  for (const change of [
    state => state.settings.push(state.settings[0]),
    state => { state.settings[0].customEnvironmentIds = ['extra']; },
    state => { state.settings[0].gitBranch = 'topic'; },
    state => { state.metadata[planner.projectId].env.pagination = { next: 10 }; },
    state => { state.metadata[issuer.projectId].env.envs.push({ key: 'FIREBASE_CONFIG' }); },
    state => { state.metadata[issuer.projectId].env.envs.push({ key: 'GOOGLE_PRIVATE_KEY' }); },
  ]) {
    const state = fixtures(true);
    change(state);
    const result = await state.run();
    assert.equal(result.ok, false);
    expectRedacted(result);
  }
});

test('a missing setting identifies only an approved variable name and never its value', async () => {
  const state = fixtures();
  state.settings.pop();
  const result = await state.run();
  assert.equal(result.ok, false);
  assert.match(result.report, /CRON_SECRET/);
  expectRedacted(result);
  state.settings.push({ key: 'PILOT_' + hidden, type: 'sensitive', target: ['production'] });
  expectRedacted(await state.run());
});

test('Firebase accepts only the planner and the same project defaults, with locked account settings', async () => {
  const state = fixtures();
  const login = state.metadata.login;
  login.authorizedDomains = [hostingDomain, authDomain, plannerHost];
  login.signIn.allowDuplicateEmails = false;
  const result = await state.run();
  assert.equal(result.ok, true, result.report);
  const config = state.calls.find(call => call.url && new URL(call.url).pathname.endsWith('/config'));
  const fields = new URL(config.url).searchParams.get('fields');
  assert.match(fields, /allowDuplicateEmails/);
  assert.match(fields, /client\(permissions\(disabledUserSignup,disabledUserDeletion\)\)/);
  login.authorizedDomains = [authDomain, plannerHost];
  assert.equal((await state.run()).ok, true);
});

for (const [label, change] of [
  ['localhost', login => login.authorizedDomains.push('localhost')],
  ['unrelated host', login => login.authorizedDomains.push('extra.example.invalid')],
  ['unrelated hosting site', login => login.authorizedDomains.push('foreign.web.app')],
  ['unrelated auth domain', login => login.authorizedDomains.push('foreign.firebaseapp.com')],
  ['wildcard', login => login.authorizedDomains.push('*.example.invalid')],
  ['duplicate host', login => login.authorizedDomains.push(plannerHost)],
  ['missing planner', login => { login.authorizedDomains = [authDomain, hostingDomain]; }],
  ['missing auth domain', login => { login.authorizedDomains = [plannerHost, hostingDomain]; }],
  ['missing client permissions', login => delete login.client],
  ['self-registration enabled', login => { login.client.permissions.disabledUserSignup = false; }],
  ['unknown deletion policy', login => delete login.client.permissions.disabledUserDeletion],
  ['malformed sign-in response', login => { login.signIn = 'incorrect'; }],
  ['duplicate emails', login => { login.signIn.allowDuplicateEmails = true; }],
]) test('Firebase rejects ' + label + ' before accessing the owner', async () => {
  const state = fixtures();
  change(state.metadata.login);
  const result = await state.run();
  assert.equal(result.ok, false);
  assert.match(result.report, /sign-in/);
  if (label === 'localhost') assert.match(result.report, /localhost.*owner approval/);
  assert.ok(state.calls.every(call => !call.url || !call.url.includes('accounts:lookup')));
  expectRedacted(result);
});

test('checkout instructions install the hosted dependencies beside the checked package and in the test copy', () => {
  const guide = readFileSync(new URL('../docs/private-installation.md', import.meta.url), 'utf8');
  const setup = guide.split('## 1. Verify a clean workstation')[1].split('### Rehearse a rollback')[0];
  const blocks = [...setup.matchAll(/```sh\n([\s\S]*?)\n```/g)].map(match => match[1].split('\n'));
  const root = 'npm ci --no-audit --no-fund';
  const cloud = 'npm ci --prefix cloud --ignore-scripts --no-audit --no-fund';
  assert.equal(blocks.length, 3, 'Use independent offline, primary hosted and disposable test blocks');
  const [offline, hosted, disposable] = blocks;
  assert.ok(offline.includes(root) && offline.includes('node scripts/preflight-private.mjs'));
  assert.ok(!offline.includes(cloud));
  assert.deepEqual(hosted, ['git rev-parse HEAD', cloud, 'git status --short']);
  assert.deepEqual(disposable, ['git rev-parse HEAD', 'node --version', 'java --version', root, cloud,
    'npx --no-install playwright-core install chromium webkit', 'npm run verify', 'npm run test:mobile',
    'npm run test:cloud', 'git status --short']);
  assert.match(setup, /primary checkout[\s\S]*?npm ci --prefix cloud[\s\S]*?disposable checkout[\s\S]*?npm ci --prefix cloud/i);
  const hostedSteps = guide.split('## 3. Check a new or existing installation')[1];
  assert.match(hostedSteps.split('node scripts/preflight-private.mjs --hosted')[0], /primary checkout/i);
  const packaging = hostedSteps.split('### Package and verify the authorized candidate')[1];
  assert.match(packaging.split('node scripts/build-private-pilot.mjs')[0], /primary checkout/i);
});

test('the documented packaging commands keep both post-build preflights offline', async () => {
  const guide = readFileSync(new URL('../docs/private-installation.md', import.meta.url), 'utf8');
  const section = guide.split('### Package and verify the authorized candidate')[1].split('\n### ')[0];
  const commands = section.split('\n').filter(line => /^node scripts\/(build-private-pilot|check-private-pilot|preflight-private)\.mjs\b/.test(line));
  const build = 'node scripts/build-private-pilot.mjs --with-google --with-planner';
  const check = 'node scripts/check-private-pilot.mjs "${pilot_origin:?}" --with-google --with-planner';
  const offline = 'node scripts/preflight-private.mjs';
  assert.deepEqual(commands, [build, offline, build + ' --with-remote', offline, check, check + ' --with-remote']);
  const state = fixtures(true);
  const invalid = await state.run(['--with-remote']);
  assert.equal(invalid.ok, false);
  assert.match(invalid.report, /offline mode with no options/);
  for (const line of commands.filter(line => line.startsWith(offline))) {
    const result = await state.run(line.split(' ').slice(2), { read: () => assert.fail('Offline settings read') });
    assert.equal(result.ok, true);
    assert.match(result.report, /Hosted services not checked/);
  }
  assert.deepEqual(state.calls, []);
});

// Vercel's List aliases and List deployments REST references specify
// separate versions. Check the exact GET queries, including repeated keys.
function assertInitialQueries(state, sites) {
  const lists = state.calls.filter(call => call.args?.[0] === 'api')
    .map(({ args }) => ({ url: new URL(args[1], 'https://api.vercel.com'), args }))
    .filter(({ url }) => /^\/v\d+\/(aliases|deployments)$/.test(url.pathname));
  const actual = lists.map(({ url, args }) => [args[args.indexOf('--method') + 1], url.pathname, [...url.searchParams].sort()]);
  const expected = sites.flatMap(site => [
    ['GET', '/v4/aliases', [['domain', new URL(site.origin).hostname], ['limit', '2'], ['teamId', teamId]]],
    ['GET', '/v7/deployments', [['limit', '1'], ['projectId', site.projectId], ['target', 'production'], ['teamId', teamId]]],
  ]);
  assert.deepEqual(actual, expected);
}

function initialFixture(remote = false, firstSites = remote ? ['planner', 'issuer'] : ['planner']) {
  const state = fixtures(remote);
  for (const name of firstSites) {
    const { projectId, origin } = state.target.vercel[name];
    state.target.vercel[name] = { projectId, origin };
    state.metadata[projectId].aliases = { aliases: [], pagination: { count: 0, next: null } };
    state.metadata[projectId].deployments = { deployments: [], pagination: { count: 0, next: null } };
  }
  state.initial = () => state.run([...command, '--initial', ...(remote ? ['--with-remote'] : [])]);
  return state;
}

for (const remote of [false, true]) test('initial mode checks every selected site before the first deployment · chat ' + remote, async () => {
  const state = initialFixture(remote);
  const result = await state.initial();
  assert.equal(result.ok, true, result.report);
  assert.match(result.report, /initial/i);
  assert.match(result.report, /no rollback/i);
  assert.doesNotMatch(result.report, /rollback target and variable metadata checked/i);
  expectRedacted(result);
  const calls = state.calls.filter(call => call.args?.[0] === 'api').map(call => new URL(call.args[1], 'https://api.vercel.com'));
  const sites = remote ? [planner, issuer] : [planner];
  assert.ok(!calls.some(url => url.pathname.startsWith('/v13/deployments/')));
  assertInitialQueries(state, sites);
  for (const site of sites) assert.ok(calls.some(url => url.pathname === '/v10/projects/' + site.projectId + '/env'));
  assert.equal(state.calls.filter(call => call.url).length, 8);
  assert.equal(state.calls.filter(call => call.file === 'gcloud' && call.args[0] === 'billing').length, 1);
});

test('adding a fresh issuer keeps full rollback checks for an existing planner', async () => {
  const state = initialFixture(true, ['issuer']);
  const data = state.metadata[issuer.projectId];
  data.aliases = { aliases: [{ ...data.alias, deploymentId: null }], pagination: { count: 1, next: null } };
  const result = await state.initial();
  assert.equal(result.ok, true, result.report);
  assert.ok(state.calls.some(call => call.args?.[1]?.startsWith('/v13/deployments/' + planner.rollbackId)));
  assertInitialQueries(state, [issuer]);
  state.metadata[planner.projectId].deployment.readyState = 'ERROR';
  assert.equal((await state.initial()).ok, false);
});

for (const status of ['ERROR', 'CANCELED']) {
  test('a failed first deployment requires private recovery and cannot become a rollback target · ' + status, async () => {
    for (const site of [planner, issuer]) {
      const remote = site === issuer;
      const state = initialFixture(remote, [remote ? 'issuer' : 'planner']);
      const history = state.metadata[site.projectId];
      const failed = { ...history.deployment, state: status, readyState: status, errorMessage: hidden };
      history.deployments.deployments.push(failed);
      const attempt = await state.initial();
      assert.equal(attempt.ok, false);
      assertInitialQueries(state, [site]);
      expectRedacted(attempt);
      assert.ok(state.calls.every(call => !call.url || !/accounts:lookup|documents\//.test(call.url)));

      history.deployments.deployments.length = 0;
      history.project.targets = { production: failed };
      const target = await state.initial();
      assert.equal(target.ok, false);
      expectRedacted(target);
      const established = fixtures(remote);
      established.metadata[site.projectId].deployment = failed;
      const rollback = await established.run();
      assert.equal(rollback.ok, false);
      assert.match(rollback.report, /rollback/);
      expectRedacted(rollback);
      for (const { report } of [attempt, target]) {
        assert.match(report, /failed first installation/i);
        assert.match(report, /docs\/private-installation\.md/);
      }
    }
  });
}

test('initial mode is explicit and never substitutes for an established baseline', async () => {
  const state = initialFixture(false, []);
  const fresh = initialFixture();
  assert.equal((await state.initial()).ok, false);
  assert.equal((await fresh.run()).ok, false);
  fresh.target.vercel.planner.rollbackId = null;
  assert.equal((await fresh.initial()).ok, false);
  assert.deepEqual(state.calls, []);
  assert.deepEqual(fresh.calls, []);
});

for (const [label, change, reason] of [
  ['assigned alias', site => site.aliases.aliases.push(site.alias), /alias/],
  ['alias lookup error', (_, state) => { state.aliasFailure = true; }, /alias/],
  ['incomplete alias list', site => { site.aliases.pagination.next = 123; }, /alias/],
  ['unknown alias pagination', site => delete site.aliases.pagination, /alias/],
  ['alias redirect', site => site.aliases.aliases.push({ ...site.alias, deploymentId: null, redirect: hidden }), /alias/],
  ['foreign alias', site => site.aliases.aliases.push({ ...site.alias, deploymentId: null, projectId: hidden }), /alias/],
  ['existing production deployment', site => site.deployments.deployments.push(site.deployment), /production/],
  ['prior production target', site => { site.project.targets = { production: site.deployment }; }, /production/],
  ['deployment lookup error', (_, state) => { state.deploymentFailure = true; }, /production/],
  ['incomplete deployment list', site => { site.deployments.pagination.next = 123; }, /production/],
  ['unknown deployment pagination', site => delete site.deployments.pagination, /production/],
  ['unknown deployment history', site => delete site.deployments.deployments, /production/],
  ['paid hosting team', (_, state) => { state.metadata.team.billing.plan = 'pro'; }, /Hobby/],
  ['billing enabled', (_, state) => { state.metadata.billing.billingEnabled = true; }, /billing/],
  ['preview-scoped secret', (_, state) => state.settings.at(-1).target.push('preview'), /variable/],
  ['wrong database', (_, state) => { state.metadata.database.freeTier = false; }, /Firestore/],
  ['wrong auth configuration', (_, state) => { state.metadata.google.enabled = false; }, /sign-in/],
  ['wrong owner', (_, state) => { state.metadata.registry.fields.ownerUid.stringValue = hidden; }, /owner/],
]) test('initial preflight stops on ' + label, async () => {
  const state = initialFixture();
  change(state.metadata[planner.projectId], state);
  const result = await state.initial();
  assert.equal(result.ok, false);
  assert.match(result.report, reason);
  expectRedacted(result);
});

test('a disabled API gets a fixed quota-project hint with no provider message or identifiers', async () => {
  for (const [denied, service] of [['project', 'cloudresourcemanager'], ['database', 'firestore']]) {
    const state = fixtures();
    Object.assign(state, { denied, reason: 'SERVICE_DISABLED' });
    const result = await state.run();
    assert.equal(result.ok, false);
    assert.match(result.report, /disabled/i);
    assert.ok(result.report.includes(service + '.googleapis.com'));
    assert.match(result.report, /serviceusage\.services\.use/);
    expectRedacted(result);
    state.reason = 'IAM_PERMISSION_DENIED';
    const unauthorized = await state.run();
    assert.equal(unauthorized.ok, false);
    assert.doesNotMatch(unauthorized.report, /\.googleapis\.com/);
    expectRedacted(unauthorized);
  }
});

test('native Windows gets hosted setup guidance before any private input or commands', async () => {
  const state = fixtures();
  let calls = 0;
  const adapters = { platform: 'win32', read: () => { calls++; } };
  const result = await state.run(['--hosted'], adapters);
  assert.equal(result.ok, false);
  assert.match(result.report, /macOS, Linux or WSL/);
  assert.equal(calls, 0);
  assert.equal((await state.run([], adapters)).ok, true);
  assert.equal(calls, 0);
  assert.deepEqual(state.calls, []);
});
