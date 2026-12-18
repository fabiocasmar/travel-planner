import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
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
    userinfo: { email: account, verified_email: true },
    project: { projectId, projectNumber, lifecycleState: 'ACTIVE' },
    billing: { projectId, billingEnabled: false },
    database: { name: 'projects/' + projectId + '/databases/(default)', type: 'FIRESTORE_NATIVE', freeTier: true,
      databaseEdition: 'STANDARD', pointInTimeRecoveryEnablement: 'POINT_IN_TIME_RECOVERY_DISABLED' },
    login: { authorizedDomains: [new URL(planner.origin).hostname], signIn: { email: { enabled: false }, anonymous: {} } },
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
  const state = { metadata, calls: [], settings, target: config(remote) };
  const env = { HOME: '/private/home', PATH: '/opt/testing', CLOUDSDK_CONFIG: privatePath,
    VERCEL_TOKEN: hidden, GOOGLE_APPLICATION_CREDENTIALS: hidden, NODE_OPTIONS: hidden };
  const spawn = (file, args, options) => {
    state.calls.push({ file, args, options });
    const success = data => ({ status: 0, stdout: typeof data === 'string' ? data : JSON.stringify(data), stderr: hidden });
    if (file === 'gcloud') {
      if (args[0] === 'config') return success(metadata.identity);
      if (args[0] === 'auth' && args[1] === 'print-access-token') {
        return state.expired ? { status: 1, stderr: hidden } : success(credential);
      }
    }
    if (file !== '/opt/testing/vercel' || args[0] !== 'api') throw new Error(hidden);
    const { pathname } = new URL(args[1], 'https://api.vercel.com');
    if (pathname === '/v2/user') return success(metadata.vercel);
    if (pathname === '/v2/teams/' + teamId) return success(metadata.team);
    for (const site of [planner, issuer]) {
      const data = metadata[site.projectId];
      if (pathname === '/v9/projects/' + site.projectId) return success(data.project);
      if (pathname === '/v4/aliases/' + new URL(site.origin).hostname) return success(data.alias);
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
      '/oauth2/v2/userinfo': 'userinfo',
      ['/v1/projects/' + projectId]: 'project',
      ['/v1/projects/' + projectId + '/billingInfo']: 'billing',
      ['/v1/projects/' + projectId + '/databases/(default)']: 'database',
      ['/admin/v2/projects/' + projectId + '/config']: 'login',
      ['/admin/v2/projects/' + projectId + '/defaultSupportedIdpConfigs/google.com']: 'google',
      ['/v1/projects/' + projectId + '/accounts:lookup']: 'users',
      ['/v1/projects/' + projectId + '/databases/(default)/documents/tripAccess/' + tripId]: 'registry',
      ['/v1/projects/' + projectId + '/databases/(default)/documents/tripAccess/' + tripId + '/members/' + ownerUid]: 'member',
    };
    if (!Object.hasOwn(paths, pathname)) throw new Error(hidden);
    return Response.json(metadata[paths[pathname]]);
  };
  state.run = (args = [...command, ...(remote ? ['--with-remote'] : [])], options = {}) =>
    preflight(args, { env, spawn, request, audit: async () => {}, read: () => JSON.stringify(state.target), ...options });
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

test('the command reports an empty checkout without printing the path, tracing errors or accepting secret arguments', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'preflight-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  for (const args of [[], ['--token', hidden], ['--with-remote'], ['--hosted', '--global-config']]) {
    const file = fileURLToPath(new URL('../scripts/preflight-private.mjs', import.meta.url));
    const result = spawnSync(process.execPath, [file, ...args], { cwd, env: { PATH: process.env.PATH }, input: hidden, encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /STOP/);
    assert.doesNotMatch(result.stderr, /Error:|stack|preflight-/);
    assert.equal(result.stdout, '');
    expectRedacted(result.stderr);
  }
});

for (const remote of [false, true]) test('private preflight checks only the selected services with redacted, read-only adapters · chat ' + remote, async () => {
  const state = fixtures(remote);
  const result = await state.run();
  assert.equal(result.ok, true, result.report);
  assert.match(result.report, /manual/i);
  assert.match(result.report, remote ? /issuer/i : /chat disabled/i);
  expectRedacted(result);
  const google = state.calls.filter(call => call.url);
  assert.equal(google.length, 9);
  for (const { url, options } of google) {
    assert.equal(new URL(url).protocol, 'https:');
    assert.ok(new URL(url).hostname.endsWith('.googleapis.com'));
    assert.equal(new Headers(options.headers).get('authorization'), 'Bearer ' + credential);
    assert.equal(new Headers(options.headers).get('x-goog-user-project'), projectId);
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

test('malformed or cross-project expectations stop before any provider call', async () => {
  for (const change of [
    target => delete target.google.ownerUid,
    target => { target.google.token = hidden; },
    target => { target.vercel.planner = { ...planner, origin: planner.origin + '/' }; },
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
  ['wrong signed-in identity', state => { state.metadata.userinfo.email = hidden; }],
  ['wrong project number', state => { state.metadata.project.projectNumber = hidden; }],
  ['billing enabled', state => { state.metadata.billing.billingEnabled = true; }],
  ['linked billing even if disabled', state => { state.metadata.billing.billingAccountName = hidden; }],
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
