import { spawnSync } from 'node:child_process';
import { parse, resolve } from 'node:path';
import { requireFields, validateId } from '../src/domain/validation.mjs';

function check(condition) {
  if (!condition) throw new Error();
}

const identifier = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);

function verifySite(name, site, initial) {
  const fresh = initial && !Object.hasOwn(site, 'rollbackId');
  requireFields(site, fresh ? ['projectId', 'origin'] : ['projectId', 'origin', 'rollbackId']);
  check(identifier(site.projectId) && site.projectId.startsWith('prj_'));
  if (!fresh) check(identifier(site.rollbackId) && site.rollbackId.startsWith('dpl_'));
  const url = new URL(site.origin);
  check(!url.hostname.endsWith('.firebaseapp.com') && !url.hostname.endsWith('.web.app'));
  check(url.protocol === 'https:' && !url.port && site.origin === url.origin
    && url.hostname.length <= 253 && /^[a-z]+$/.test(url.hostname.split('.').at(-1))
    && url.hostname.includes('.') && url.hostname.split('.').every(part => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part)));
  return { name, site, fresh };
}

function expectations(target, { remote, initial }, checking) {
  requireFields(target, ['google', 'vercel']);
  const { google, vercel } = target;
  requireFields(google, ['account', 'projectId', 'projectNumber', 'ownerUid', 'tripId']);
  check(typeof google.account === 'string' && /^[^\s@]+@[^\s@]+$/.test(google.account));
  check(typeof google.projectId === 'string' && /^travel-planner-qa-[a-z0-9]{6}$/.test(google.projectId));
  check(typeof google.projectNumber === 'string' && /^\d{6,15}$/.test(google.projectNumber));
  check(identifier(google.ownerUid) && !/^__.*__$/.test(google.ownerUid));
  validateId(google.tripId);
  // Presence matters even when the supplied value is null or false.
  if (Object.hasOwn(vercel, 'issuer') !== remote) {
    checking('Use --with-remote and the issuer section together. For the planner alone, omit both.');
    throw new Error();
  }
  const names = remote ? ['planner', 'issuer'] : ['planner'];
  requireFields(vercel, ['userId', 'teamId', ...names]);
  check(identifier(vercel.userId) && identifier(vercel.teamId) && vercel.teamId.startsWith('team_'));
  const sites = names.map(name => verifySite(name, vercel[name], initial));
  if (initial) check(sites.some(({ fresh }) => fresh));
  if (remote) {
    check(vercel.planner.projectId !== vercel.issuer.projectId && vercel.planner.origin !== vercel.issuer.origin);
    if (vercel.planner.rollbackId) check(vercel.planner.rollbackId !== vercel.issuer.rollbackId);
  }
  return { remote, sites };
}

// Keep tokens in memory. Never attach user data or an access token to a
// subprocess argument. Ignore local project links and caller debug flags.
function clients(options, { spawn = spawnSync, env = process.env, request = fetch }, checking) {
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
    ...(options.globalConfig ? ['--global-config', options.globalConfig] : [])], {
    // Resolve the profile selector before the child changes directory.
    ...(!options.globalConfig && env.XDG_DATA_HOME && { XDG_DATA_HOME: resolve(env.XDG_DATA_HOME) }),
    VERCEL_TELEMETRY_DISABLED: '1',
  }));
  function google(project) {
    const token = gcloud(['auth', 'print-access-token']);
    check(token && !/\s/.test(token));
    return async (service, path, fields, body) => {
      const url = new URL('https://' + service + '.googleapis.com/' + path);
      if (fields) url.searchParams.set('fields', fields);
      const result = await request(url, {
        redirect: 'error', signal: AbortSignal.timeout(20000),
        headers: { Authorization: 'Bearer ' + token,
          ...(service !== 'openidconnect' && { 'X-Goog-User-Project': project }),
          ...(body && { 'Content-Type': 'application/json' }) },
        ...(body && { method: 'POST', body: JSON.stringify(body) }),
      });
      if (result.status === 403) {
        const details = (await result.json())?.error?.details;
        // Trust only fixed service names from this adapter, never a provider message.
        if (Array.isArray(details) && details.some(item => item?.reason === 'SERVICE_DISABLED')) {
          checking('The requested API is disabled. Check ' + service + '.googleapis.com on the selected quota project '
            + 'and confirm serviceusage.services.use permission. Keep billing unlinked.');
        }
      }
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
  // Verify the signed-in user separately from project-scoped Cloud requests.
  checking('Check Google OpenID Connect email verification and the personal login selected in gcloud.');
  const identity = await get('openidconnect', 'v1/userinfo');
  check(identity.email === account && identity.email_verified === true);
  checking('Check the active personal project ID, number and Cloud Resource Manager access.');
  const root = 'projects/' + projectId;
  const project = await get('cloudresourcemanager', 'v1/' + root, 'projectId,projectNumber,lifecycleState');
  check(project.projectId === projectId && project.projectNumber === projectNumber && project.lifecycleState === 'ACTIVE');

  checking('Check billing visibility. The project must have billing disabled and no linked billing account.');
  // Use the authenticated CLI's read-only billing check. The free site
  // does not need to enable an additional API as a quota consumer.
  const billing = JSON.parse(api.gcloud(['billing', 'projects', 'describe', projectId, '--format=json']));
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

  checking('Check Google sign-in, authorized domains, disabled password and anonymous access, and account restrictions.');
  const admin = 'admin/v2/' + root;
  const login = await get('identitytoolkit', admin + '/config',
    'authorizedDomains,signIn(allowDuplicateEmails,email(enabled),anonymous(enabled)),client(permissions(disabledUserSignup,disabledUserDeletion))');
  const host = new URL(vercel.planner.origin).hostname;
  const authDomain = projectId + '.firebaseapp.com';
  const hostingDomain = projectId + '.web.app';
  const domains = login.authorizedDomains;
  if (Array.isArray(domains) && domains.includes('localhost')) {
    checking('Firebase sign-in still allows localhost. Check local development needs and obtain owner approval before removing it.');
    throw new Error();
  }
  check(Array.isArray(domains) && new Set(domains).size === domains.length
    && domains.includes(host) && domains.includes(authDomain)
    && domains.every(domain => domain === host || domain === authDomain || domain === hostingDomain));
  const { signIn, client } = login;
  // Google can omit false boolean fields. Account locks must be present and true.
  check(signIn && typeof signIn === 'object' && !Array.isArray(signIn)
    && [signIn.email?.enabled, signIn.anonymous?.enabled, signIn.allowDuplicateEmails]
    .every(flag => flag === undefined || flag === false));
  check(client.permissions.disabledUserSignup === true && client.permissions.disabledUserDeletion === true);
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

function settings(data, target, { remote, issuer }, checking) {
  const { google, vercel } = target;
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
    // The required set is also the complete allowlist for this project.
    // Deleting each name once rejects unrelated keys and duplicates.
    check(missing.delete(row.key));
    check(Array.isArray(row.target) && row.target.length === 1 && row.target[0] === 'production');
    check(row.gitBranch == null && (row.customEnvironmentIds == null
      || (Array.isArray(row.customEnvironmentIds) && row.customEnvironmentIds.length === 0)));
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

function verifyNewSite(scoped, site, host, name, checking, project) {
  // Use filtered lists. A failed lookup is never proof that a site is unused.
  const recovery = ' For a failed first installation, follow the recovery steps in docs/private-installation.md.';
  checking('Check the initial ' + name + ' alias. It must be absent or unassigned in the selected team.' + recovery);
  const { aliases, pagination } = scoped('/v4/aliases?domain=' + host + '&limit=2');
  check(Array.isArray(aliases) && aliases.length <= 1 && pagination?.next === null);
  if (aliases.length) {
    const [alias] = aliases;
    check(alias.alias === host && alias.projectId === site.projectId && alias.deploymentId === null
      && !alias.deployment && !alias.redirect);
  }
  checking('Check the initial ' + name + ' project has no production deployment. Existing sites need a rollback target.' + recovery);
  check(!project.targets?.production);
  const filters = new URLSearchParams({ projectId: site.projectId, target: 'production', limit: '1' });
  const page = scoped('/v7/deployments?' + filters);
  check(Array.isArray(page.deployments) && page.deployments.length === 0 && page.pagination?.next === null);
}

function verifyRollback(scoped, site, host, name, checking) {
  const alias = scoped('/v4/aliases/' + host);
  check(alias.alias === host && alias.projectId === site.projectId && !alias.redirect);
  checking('Check the current production rollback deployment for the ' + name + ' project.');
  check(alias.deploymentId === site.rollbackId);
  const deployment = scoped('/v13/deployments/' + site.rollbackId);
  check(deployment.id === site.rollbackId && deployment.projectId === site.projectId
    && deployment.readyState === 'READY' && deployment.target === 'production');
}

function hostingChecks(target, { remote, sites }, api, checking) {
  const { userId, teamId } = target.vercel;
  checking('Check the personal Vercel login, team ownership and Hobby plan. Renew expired credentials.');
  check(api.vercel('/v2/user').user.id === userId);
  const team = api.vercel('/v2/teams/' + teamId);
  check(team.id === teamId && team.billing.plan === 'hobby' && team.membership.role === 'OWNER' && team.membership.confirmed === true);

  const scoped = path => api.vercel(path + (path.includes('?') ? '&' : '?') + 'teamId=' + teamId);
  for (const { name, site, fresh } of sites) {
    checking('Check the ' + name + ' project, personal team, Node 24 runtime and production alias.');
    const project = scoped('/v9/projects/' + site.projectId);
    check(project.id === site.projectId && project.accountId === teamId && project.nodeVersion === '24.x' && !project.link);
    const host = new URL(site.origin).hostname;
    if (fresh) verifyNewSite(scoped, site, host, name, checking, project);
    else verifyRollback(scoped, site, host, name, checking);
    checking('Check ' + name + ' variable names, production-only scope and sensitive flags. '
      + 'Use only the documented settings for this mode, once each.');
    settings(scoped('/v10/projects/' + site.projectId + '/env'), target, { remote, issuer: name === 'issuer' }, checking);
  }
}

export async function verifyProviders(target, flags, checking, adapters) {
  const scope = expectations(target, flags, checking);
  const api = clients(flags, adapters, checking);
  const get = await googleAccount(target.google, api, checking);
  hostingChecks(target, scope, api, checking);
  await firebase(target, get, checking);
}
