// A single Vercel Node function for the isolated, invitation-only QA site.
// The Google workload provider checks the signed deployment identity. No
// service account private key or refresh token is part of the deployment.
import { createPublicKey, hkdfSync } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { applicationDefault, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { createTripAccess } from './access.mjs';
import { createPilotHost } from './pilot-host.mjs';
import { createPilotLogin } from './pilot-login.mjs';
import { createPilotSessions } from './pilot-sessions.mjs';

export function configureFederation(folder, project, number) {
  if (!/^travel-planner-qa-[a-z0-9]{6}$/.test(project) || !/^\d{6,15}$/.test(number)) {
    throw new TypeError('Invalid pilot configuration.');
  }
  const file = join(folder, 'adc.json');
  const source = join(folder, 'subject');
  const identity = 'planner-qa@' + project + '.iam.gserviceaccount.com';
  const config = {
    type: 'external_account',
    audience: '//iam.googleapis.com/projects/' + number + '/locations/global/workloadIdentityPools/tp-pilot-vercel/providers/vercel',
    subject_token_type: 'urn:ietf:params:oauth:token-type:jwt',
    token_url: 'https://sts.googleapis.com/v1/token',
    service_account_impersonation_url: 'https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/'
      + identity + ':generateAccessToken',
    credential_source: { file: source },
  };
  writeFileSync(file, JSON.stringify(config), { mode: 0o600, flag: 'wx' });
  return { file, rotate(value) {
    if (typeof value !== 'string' || value.length > 16384 || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(value)) {
      throw new Error('Missing platform identity.');
    }
    // A concurrent Google credential refresh must see a complete JWT.
    writeFileSync(source + '.next', value, { mode: 0o600 });
    renameSync(source + '.next', source);
  } };
}

export function configureRemote(env) {
  if (env.PILOT_REMOTE === undefined) return;
  const issuer = env.PILOT_ISSUER;
  const site = URL.parse(issuer);
  const keys = [env.PILOT_SESSION_KEY, env.PILOT_BINDING_KEY, env.PILOT_EXCHANGE_KEY];
  try {
    if (env.PILOT_REMOTE !== 'claude' || site?.protocol !== 'https:' || site.origin !== issuer
        || issuer === env.PILOT_ORIGIN || env.PILOT_SIGNING_JWK !== undefined
        || new Set(keys).size !== keys.length
        || keys.some(key => !/^[\w-]{43}$/.test(key) || Buffer.from(key, 'base64url').toString('base64url') !== key)) {
      throw new Error();
    }
    // Only the separate issuer can sign. Reject a private JWK even though
    // createPublicKey could derive a valid verification key from one.
    const jwk = JSON.parse(env.PILOT_PUBLIC_JWK);
    if (jwk.kty !== 'EC' || jwk.crv !== 'P-256' || 'd' in jwk
        || ('kid' in jwk && (typeof jwk.kid !== 'string' || !/^[\w-]{1,100}$/.test(jwk.kid)))
        || ('alg' in jwk && jwk.alg !== 'ES256') || ('use' in jwk && jwk.use !== 'sig')
        || ('key_ops' in jwk && (!Array.isArray(jwk.key_ops) || !jwk.key_ops.includes('verify')))) throw new Error();
    createPublicKey({ key: jwk, format: 'jwk' });
    return { issuer, jwks: { keys: [jwk] }, bindingKey: Buffer.from(env.PILOT_BINDING_KEY, 'base64url'),
      exchangeKey: env.PILOT_EXCHANGE_KEY };
  } catch {
    throw new TypeError('Invalid pilot chat configuration.');
  }
}

let federation, pilot;
async function provision(env, subject) {
  const projectId = env.PILOT_PROJECT_ID;
  federation ??= configureFederation(mkdtempSync(join(tmpdir(), 'tp-')), projectId, env.PILOT_PROJECT_NUMBER);
  federation.rotate(subject);
  if (pilot) return pilot;
  // Both an opt-in build and operator configuration are required. The
  // planner-only build contains neither this module nor the chat interface.
  const consent = new URL('./pilot-consent.mjs', import.meta.url);
  const config = existsSync(consent) && configureRemote(env);
  const createConsent = config && (await import(consent)).createPilotConsent;
  const bootstrap = new URL('./google-start.mjs', import.meta.url);
  const google = existsSync(bootstrap);
  const allowedUids = env.PILOT_UIDS.split(',');
  if (google !== (env.PILOT_AUTH === 'google') || (google && allowedUids.length !== 1)
      || (!google && env.PILOT_AUTH !== undefined)) throw new TypeError('Inconsistent login configuration.');
  const hosted = google && existsSync(new URL('./planner/index.html', import.meta.url));
  const { createWorkspace } = hosted ? await import('./workspace.mjs') : {};
  const { createGoogleRoster } = google ? await import('./google-roster.mjs') : {};
  const { createGoogleLogin } = google ? await import('./google-login.mjs') : {};
  if (pilot) return pilot; // A concurrent cold start may have completed the import.
  process.env.GOOGLE_APPLICATION_CREDENTIALS = federation.file;
  process.env.GOOGLE_CLOUD_PROJECT = projectId;
  const key = Buffer.from(env.PILOT_SESSION_KEY, 'base64url');
  const app = initializeApp({ projectId, credential: applicationDefault() }, 'private-pilot');
  const db = getFirestore(app);
  const auth = getAuth(app);
  const access = createTripAccess({ enabled: true, app, projectId });
  const tripId = env.PILOT_TRIP_ID;
  const setup = { db, auth, access, ownerUid: allowedUids[0], tripId };
  const assets = new Map();
  if (hosted) {
    for (const name of ['index.html', 'icon.svg', 'landscape.svg', 'styles.css', 'app.js']) {
      assets.set(name, readFileSync(new URL('./planner/' + name, import.meta.url)));
    }
    assets.set('guest.html', readFileSync(new URL('./guest.html', import.meta.url)));
    assets.set('guest.js', readFileSync(new URL('./guest.mjs', import.meta.url)));
  }
  pilot = createPilotHost({
    origin: env.PILOT_ORIGIN, tripId, allowedUids, access,
    google: google ? {
      ...(hosted ? createWorkspace({ ...setup, assets,
        draftSecret: hkdfSync('sha256', key, env.PILOT_ORIGIN, 'planner:drafts:v1', 32),
      }) : createGoogleRoster(setup)),
      script: readFileSync(bootstrap, 'utf8'),
    } : undefined,
    loginPage: google ? createGoogleLogin({
      planner: hosted, apiKey: env.PILOT_WEB_KEY, authDomain: projectId + '.firebaseapp.com', projectId,
    }) : createPilotLogin(env.PILOT_WEB_KEY),
    cleanupSecret: hosted ? env.CRON_SECRET : undefined,
    sessions: createPilotSessions({ db, key }),
    remote: config ? { ...config, db, createConsent } : undefined,
    verify: token => auth.verifyIdToken(token, true),
  });
  return pilot;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
  const env = process.env;
  try {
    if (env.VERCEL_ENV !== 'production' || !env.PILOT_ORIGIN || env.FIRESTORE_EMULATOR_HOST ||
        env.FIREBASE_AUTH_EMULATOR_HOST) return res.writeHead(503).end();
    if (env.PILOT_ORIGIN !== 'https://' + req.headers.host) return res.writeHead(403).end();
    const host = await provision(env, req.headers['x-vercel-oidc-token']);
    return await host.handler(req, res);
  } catch {
    if (!res.headersSent) res.writeHead(503);
    if (!res.writableEnded) res.end();
  }
}
