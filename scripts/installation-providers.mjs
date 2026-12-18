import { spawnSync } from 'node:child_process';
import { parse, resolve } from 'node:path';
import { requireFields, validateId } from '../src/domain/validation.mjs';

function check(condition) {
  if (!condition) throw new Error();
}

const identifier = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);

function verifySite(site) {
  requireFields(site, ['projectId', 'origin', 'rollbackId']);
  check(identifier(site.projectId) && site.projectId.startsWith('prj_')
    && identifier(site.rollbackId) && site.rollbackId.startsWith('dpl_'));
  const url = new URL(site.origin);
  check(url.protocol === 'https:' && !url.port && site.origin === url.origin
    && url.hostname.length <= 253 && /^[a-z]+$/.test(url.hostname.split('.').at(-1))
    && url.hostname.includes('.') && url.hostname.split('.').every(part => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part)));
}

function expectations(target, remote) {
  requireFields(target, ['google', 'vercel']);
  const { google, vercel } = target;
  requireFields(google, ['account', 'projectId', 'projectNumber', 'ownerUid', 'tripId']);
  check(typeof google.account === 'string' && /^[^\s@]+@[^\s@]+$/.test(google.account));
  check(typeof google.projectId === 'string' && /^travel-planner-qa-[a-z0-9]{6}$/.test(google.projectId));
  check(typeof google.projectNumber === 'string' && /^\d{6,15}$/.test(google.projectNumber));
  check(identifier(google.ownerUid) && !/^__.*__$/.test(google.ownerUid));
  validateId(google.tripId);
  requireFields(vercel, ['userId', 'teamId', 'planner', ...(remote ? ['issuer'] : [])]);
  check(identifier(vercel.userId) && identifier(vercel.teamId) && vercel.teamId.startsWith('team_'));
  verifySite(vercel.planner);
  if (remote) {
    verifySite(vercel.issuer);
    for (const key of ['projectId', 'origin', 'rollbackId']) check(vercel.planner[key] !== vercel.issuer[key]);
  }
}

// Keep tokens in memory. Never attach user data or an access token to a
// subprocess argument. Ignore local project links and caller debug flags.
function clients(options, { spawn = spawnSync, env = process.env, request = fetch }) {
  const base = { PATH: env.PATH, HOME: env.HOME, CI: '1', NO_COLOR: '1' };
  function run(file, args, settings) {
    const result = spawn(file, args, {
      cwd: parse(process.cwd()).root, shell: false, stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8',
      timeout: 30000, maxBuffer: 2 * 1024 * 1024, env: { ...base, ...settings },
    });
    check(result.status === 0 && !result.error);
    return result.stdout.trim();
  }
  const gcloud = args => run('gcloud', [...args, '--quiet'], {
    ...(env.CLOUDSDK_CONFIG && { CLOUDSDK_CONFIG: resolve(env.CLOUDSDK_CONFIG) }),
    CLOUDSDK_CORE_DISABLE_FILE_LOGGING: 'true', CLOUDSDK_CORE_DISABLE_USAGE_REPORTING: 'true', CLOUDSDK_CORE_LOG_HTTP: 'false',
    CLOUDSDK_COMPONENT_MANAGER_DISABLE_UPDATE_CHECK: 'true', CLOUDSDK_CORE_DISABLE_PROMPTS: 'true',
  });
  const vercel = path => JSON.parse(run(options.vercel, ['api', path, '--method', 'GET', '--raw',
    ...(options.globalConfig ? ['--global-config', options.globalConfig] : [])], { VERCEL_TELEMETRY_DISABLED: '1' }));
  function google(project) {
    const token = gcloud(['auth', 'print-access-token']);
    check(token && !/\s/.test(token));
    return async (service, path, fields, body) => {
      const url = new URL('https://' + service + '.googleapis.com/' + path);
      if (fields) url.searchParams.set('fields', fields);
      const result = await request(url, {
        redirect: 'error', signal: AbortSignal.timeout(20000),
        headers: { Authorization: 'Bearer ' + token, 'X-Goog-User-Project': project,
          ...(body && { 'Content-Type': 'application/json' }) },
        ...(body && { method: 'POST', body: JSON.stringify(body) }),
      });
      check(result.status === 200);
      return result.json();
    };
  }
  return { gcloud, google, vercel };
}

async function googleAccount({ projectId, projectNumber, account }, api, checking) {
  checking('Check the active personal gcloud account and project. Remove credential overrides and renew stale credentials.');
  const profile = JSON.parse(api.gcloud(['config', 'list', '--format=json']));
  check(profile.core.account === account && profile.core.project === projectId);
  check(!profile.auth?.impersonate_service_account && !profile.auth?.access_token_file && !profile.auth?.credential_file_override);
  const get = api.google(projectId);
  const identity = await get('www', 'oauth2/v2/userinfo', 'email,verified_email');
  check(identity.email === account && identity.verified_email === true);
  const root = 'projects/' + projectId;
  const project = await get('cloudresourcemanager', 'v1/' + root, 'projectId,projectNumber,lifecycleState');
  check(project.projectId === projectId && project.projectNumber === projectNumber && project.lifecycleState === 'ACTIVE');

  checking('Check billing visibility. The project must have billing disabled and no linked billing account.');
  const billing = await get('cloudbilling', 'v1/' + root + '/billingInfo', 'projectId,billingEnabled,billingAccountName');
  check(billing.projectId === projectId && billing.billingEnabled === false && !billing.billingAccountName);
  return get;
}

async function firebase({ google, vercel }, get, checking) {
  const { projectId, ownerUid, tripId } = google;
  const root = 'projects/' + projectId;
  checking('Check the default free-tier Standard Firestore database, Native mode and disabled point-in-time recovery.');
  const database = root + '/databases/(default)';
  const db = await get('firestore', 'v1/' + database, 'name,type,freeTier,databaseEdition,pointInTimeRecoveryEnablement');
  check(db.name === database && db.type === 'FIRESTORE_NATIVE' && db.freeTier === true
    && db.databaseEdition === 'STANDARD' && db.pointInTimeRecoveryEnablement === 'POINT_IN_TIME_RECOVERY_DISABLED');

  checking('Check Google sign-in, disabled password and anonymous access and the exact authorized planner hostname.');
  const admin = 'admin/v2/' + root;
  const login = await get('identitytoolkit', admin + '/config', 'authorizedDomains,signIn(email(enabled),anonymous(enabled))');
  check(Array.isArray(login.authorizedDomains) && login.authorizedDomains.includes(new URL(vercel.planner.origin).hostname));
  check(login.signIn && !login.signIn.email?.enabled && !login.signIn.anonymous?.enabled);
  const provider = await get('identitytoolkit', admin + '/defaultSupportedIdpConfigs/google.com', 'enabled');
  check(provider.enabled === true);

  checking('Check the verified Google account, Firebase owner UID, pilot trip registry and owner membership.');
  // This POST is a lookup by exact UID. Never enumerate users or read a trip.
  const users = await get('identitytoolkit', 'v1/' + root + '/accounts:lookup',
    'users(localId,emailVerified,disabled,tenantId,providerUserInfo(providerId,rawId))', { localId: [ownerUid] });
  const [user] = users.users;
  check(users.users.length === 1 && user.localId === ownerUid && user.emailVerified === true && !user.disabled && !user.tenantId
    && user.providerUserInfo.some(entry => entry.providerId === 'google.com' && entry.rawId));
  const registry = 'v1/' + database + '/documents/tripAccess/' + tripId;
  const access = await get('firestore', registry + '?mask.fieldPaths=ownerUid');
  check(access.fields.ownerUid.stringValue === ownerUid);
  const member = await get('firestore', registry + '/members/' + ownerUid + '?mask.fieldPaths=role');
  check(member.fields.role.stringValue === 'owner');
}

function settings(data, target, issuer, checking) {
  const { google, vercel } = target;
  const remote = Boolean(vercel.issuer);
  const secrets = new Set(issuer ? ['PILOT_SIGNING_JWK'] : ['PILOT_SESSION_KEY', 'CRON_SECRET']);
  if (remote) {
    secrets.add('PILOT_EXCHANGE_KEY');
    if (!issuer) secrets.add('PILOT_BINDING_KEY');
  }
  const expected = {
    PILOT_ORIGIN: vercel.planner.origin,
    ...(remote && { PILOT_ISSUER: vercel.issuer.origin }),
    ...(!issuer && {
      NODE_OPTIONS: '--experimental-require-module', PILOT_AUTH: 'google', PILOT_PROJECT_ID: google.projectId,
      PILOT_PROJECT_NUMBER: google.projectNumber, PILOT_UIDS: google.ownerUid, PILOT_TRIP_ID: google.tripId,
      PILOT_WEB_KEY: null, ...(remote && { PILOT_REMOTE: 'claude', PILOT_PUBLIC_JWK: null }),
    }),
  };
  const missing = new Set([...secrets, ...Object.keys(expected)]);
  check(Array.isArray(data.envs) && !data.pagination?.next);
  for (const row of data.envs) {
    check(typeof row.key === 'string');
    check(!/^(?:GOOGLE_|GCLOUD_|CLOUDSDK_|FIREBASE_|FIRESTORE_|VERCEL_ENV$)/.test(row.key));
    if (!row.key.startsWith('PILOT_') && !['CRON_SECRET', 'NODE_OPTIONS'].includes(row.key)) continue;
    check(missing.delete(row.key));
    check(Array.isArray(row.target) && row.target.length === 1 && row.target[0] === 'production'
      && !row.gitBranch && !row.customEnvironmentIds?.length);
    if (secrets.has(row.key)) check(row.type === 'sensitive');
    else {
      check(['encrypted', 'sensitive', 'plain'].includes(row.type));
      // Do not ask the host to reveal hidden values. Validate plain
      // non-secret settings directly and leave the rest to the operator.
      if (row.type === 'plain') check(typeof row.value === 'string' && row.value.trim()
        && (expected[row.key] === null || row.value === expected[row.key]));
    }
  }
  if (missing.size) {
    // Only names from the fixed required set can enter this diagnostic.
    checking('Missing ' + (issuer ? 'issuer' : 'planner') + ' production settings. Check ' + [...missing].join(', ') + '.');
    throw new Error();
  }
}

function hostingChecks(target, api, checking) {
  const { userId, teamId, planner, issuer } = target.vercel;
  checking('Check the personal Vercel login, team ownership and Hobby plan. Renew expired credentials.');
  check(api.vercel('/v2/user').user.id === userId);
  const team = api.vercel('/v2/teams/' + teamId);
  check(team.id === teamId && team.billing.plan === 'hobby' && team.membership.role === 'OWNER' && team.membership.confirmed === true);

  const scoped = path => api.vercel(path + '?teamId=' + teamId);
  for (const site of [planner, issuer].filter(Boolean)) {
    const name = site === planner ? 'planner' : 'issuer';
    checking('Check the ' + name + ' project, personal team, Node 24 runtime and production alias.');
    const project = scoped('/v9/projects/' + site.projectId);
    check(project.id === site.projectId && project.accountId === teamId && project.nodeVersion === '24.x' && !project.link);
    const host = new URL(site.origin).hostname;
    const alias = scoped('/v4/aliases/' + host);
    check(alias.alias === host && alias.projectId === site.projectId && !alias.redirect);
    checking('Check the current production rollback deployment for the ' + name + ' project.');
    check(alias.deploymentId === site.rollbackId);
    const deployment = scoped('/v13/deployments/' + site.rollbackId);
    check(deployment.id === site.rollbackId && deployment.projectId === site.projectId
      && deployment.readyState === 'READY' && deployment.target === 'production');
    checking('Check ' + name + ' variable names, production-only scope, sensitive flags and optional service settings.');
    settings(scoped('/v10/projects/' + site.projectId + '/env'), target, site === issuer, checking);
  }
}

export async function verifyProviders(target, flags, checking, adapters) {
  expectations(target, flags.remote);
  const api = clients(flags, adapters);
  const get = await googleAccount(target.google, api, checking);
  hostingChecks(target, api, checking);
  await firebase(target, get, checking);
}
