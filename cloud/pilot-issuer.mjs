// Separate, opt-in OAuth issuer. This function has no database credentials.
// The planner confirms consent, verifies PKCE and atomically consumes the code.
import { createPrivateKey, randomUUID, sign } from 'node:crypto';

const client = 'claude-pilot';
const callback = 'https://claude.ai/api/mcp/auth_callback';
const lifetime = 300;
const maximum = 4096;
const base64url32 = value => typeof value === 'string' && value.length === 43
  && Buffer.from(value, 'base64url').toString('base64url') === value;
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');

function check(ok) {
  if (!ok) throw new Error('Issuer unavailable.');
}

function httpsOrigin(value) {
  const site = URL.parse(value);
  check(site?.protocol === 'https:' && site.origin === value);
  return site;
}

function respond(res, status, data) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
  res.writeHead(status).end(JSON.stringify(data));
}

async function readGrant(req, resource) {
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    check(length <= maximum);
    chunks.push(chunk);
  }
  const params = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
  // All six fields are mandatory. Count entries before extracting values to
  // reject repeated names, unknown fields and alternative client credentials.
  const code = params.get('code');
  const verifier = params.get('code_verifier');
  check(params.size === 6 && params.get('grant_type') === 'authorization_code'
    && params.get('client_id') === client && params.get('redirect_uri') === callback
    && params.get('resource') === resource && base64url32(code) && /^[\w.~-]{43,128}$/.test(verifier));
  return { code, code_verifier: verifier, client_id: client, redirect_uri: callback, resource };
}

function validateClaims(claims) {
  const { client_id, grant_id, scope, sub, binding } = claims;
  check(Object.keys(claims).length === 5 && client_id === client
    && typeof grant_id === 'string' && /^[\w-]{1,100}$/.test(grant_id)
    && (scope === 'trip:read' || scope === 'trip:read trip:propose')
    && base64url32(sub)
    && typeof binding === 'string' && binding.length <= 4096 && /^[\w-]+\.\.[\w-]+\.[\w-]+\.[\w-]+$/.test(binding));
}

export function createPilotIssuer(env, request = fetch, now = Date.now) {
  const { PILOT_ISSUER: issuer, PILOT_ORIGIN: origin, PILOT_EXCHANGE_KEY: exchange } = env;
  const { host } = httpsOrigin(issuer);
  httpsOrigin(origin);
  check(env.VERCEL_ENV === 'production' && issuer !== origin && base64url32(exchange)
    && !env.PILOT_SESSION_KEY && !env.PILOT_BINDING_KEY && !env.GOOGLE_APPLICATION_CREDENTIALS);
  const jwk = JSON.parse(env.PILOT_SIGNING_JWK);
  check(jwk.kty === 'EC' && jwk.crv === 'P-256' && base64url32(jwk.d) && exchange !== jwk.d
    && (jwk.alg === undefined || jwk.alg === 'ES256')
    && (jwk.kid === undefined || typeof jwk.kid === 'string' && /^[\w-]{1,100}$/.test(jwk.kid)));
  const key = createPrivateKey({ key: jwk, format: 'jwk' });
  const header = encode({ alg: 'ES256', typ: 'at+jwt', ...(jwk.kid && { kid: jwk.kid }) });
  const resource = origin + '/mcp';
  const metadata = {
    issuer, authorization_endpoint: origin + '/oauth/authorize', token_endpoint: issuer + '/token',
    scopes_supported: ['trip:read', 'trip:propose'], response_types_supported: ['code'],
    grant_types_supported: ['authorization_code'], token_endpoint_auth_methods_supported: ['none'],
    code_challenge_methods_supported: ['S256'],
  };

  // Bound work on a warm instance. The shared database enforces one-time use
  // across all instances, including concurrent requests and cold starts.
  let reset = 0, count = 0;
  return async (req, res) => {
    const fail = (status, error = 'invalid_request') => respond(res, status, { error });
    if (req.headers.host !== host) return fail(403);
    if (req.method === 'GET' && req.url === '/.well-known/oauth-authorization-server') {
      return respond(res, 200, metadata);
    }
    if (req.method !== 'POST' || req.url !== '/token') return fail(404);
    if (req.headers.origin !== undefined && req.headers.origin !== issuer) return fail(403);
    if (req.headers.authorization !== undefined) return fail(400, 'invalid_client');
    if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/x-www-form-urlencoded') {
      return fail(415);
    }
    if (Number(req.headers['content-length']) > maximum) return fail(413);
    if (now() >= reset) { count = 0; reset = now() + 60000; }
    if (++count > 30) return fail(429, 'temporarily_unavailable');

    let grant;
    try { grant = await readGrant(req, resource); } catch { return fail(400); }
    try {
      const reply = await request(origin + '/oauth/redeem', {
        method: 'POST', redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(15000),
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + exchange },
        body: JSON.stringify(grant),
      });
      if (reply.status === 400) return fail(400, 'invalid_grant');
      check(reply.status === 200);
      const claims = await reply.json();
      validateClaims(claims);
      const iat = Math.floor(now() / 1000);
      const payload = encode({ ...claims, iss: issuer, aud: resource, jti: randomUUID(), iat, exp: iat + lifetime });
      const data = header + '.' + payload;
      const signature = sign('sha256', Buffer.from(data), { key, dsaEncoding: 'ieee-p1363' });
      return respond(res, 200, {
        access_token: data + '.' + signature.toString('base64url'), token_type: 'Bearer',
        expires_in: lifetime, scope: claims.scope,
      });
    } catch {
      return fail(503, 'temporarily_unavailable');
    }
  };
}

let issuer;
export default async function handler(req, res) {
  try {
    issuer ??= createPilotIssuer(process.env);
    return await issuer(req, res);
  } catch {
    if (!res.headersSent) respond(res, 503, { error: 'temporarily_unavailable' });
    else if (!res.writableEnded) res.end();
  }
}
