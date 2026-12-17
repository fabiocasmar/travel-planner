// A single Vercel Node function for the isolated, invitation-only QA site.
// The Google workload provider checks the signed deployment identity. No
// service account private key or refresh token is part of the deployment.
import { mkdtempSync, renameSync, writeFileSync } from 'node:fs';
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

let federation, pilot;
function provision(env, subject) {
  const projectId = env.PILOT_PROJECT_ID;
  federation ??= configureFederation(mkdtempSync(join(tmpdir(), 'tp-')), projectId, env.PILOT_PROJECT_NUMBER);
  federation.rotate(subject);
  if (pilot) return pilot;
  process.env.GOOGLE_APPLICATION_CREDENTIALS = federation.file;
  process.env.GOOGLE_CLOUD_PROJECT = projectId;
  const key = Buffer.from(env.PILOT_SESSION_KEY, 'base64url');
  const app = initializeApp({ projectId, credential: applicationDefault() }, 'private-pilot');
  pilot = createPilotHost({
    origin: env.PILOT_ORIGIN, tripId: env.PILOT_TRIP_ID, allowedUids: env.PILOT_UIDS.split(','),
    loginPage: createPilotLogin(env.PILOT_WEB_KEY),
    access: createTripAccess({ enabled: true, app, projectId }),
    sessions: createPilotSessions({ db: getFirestore(app), key }),
    verify: token => getAuth(app).verifyIdToken(token, true),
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
    const host = provision(env, req.headers['x-vercel-oidc-token']);
    return await host.handler(req, res);
  } catch {
    if (!res.headersSent) res.writeHead(503);
    if (!res.writableEnded) res.end();
  }
}
