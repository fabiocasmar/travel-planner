// Opt-in only, behind an isolated HTTPS edge that preserves the Host header.
// The browser never selects its UID, trip, permission or session lifetime.
import { requireFields, validateId } from '../src/domain/validation.mjs';
import { createPrivateHost } from './private-host.mjs';

const assets = new Set(['', 'style.css', 'start.mjs', 'app.mjs', 'client.mjs', 'offline-ui.mjs']
  .map(file => '/shared/' + file));
const cookie = '__Host-pilot=';
const attributes = '; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=';

function sid(req) {
  const matches = (req.headers.cookie ?? '').split(';').map(part => part.trim()).filter(part => part.startsWith(cookie));
  if (matches.length !== 1) return null;
  const value = matches[0].slice(cookie.length);
  return value.length === 43 && Buffer.from(value, 'base64url').toString('base64url') === value ? value : null;
}

class Rejected extends Error {
  constructor(status) {
    super('Request rejected.');
    this.status = status;
  }
}

async function readToken(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw new Rejected(415);
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 20 * 1024) throw new Rejected(413);
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    requireFields(body, ['token']);
    if (typeof body.token === 'string' && body.token.trim() && body.token.length <= 16384) return body.token;
  } catch { /* Never expose the parser's input. */ }
  throw new Rejected(400);
}

// Fixed per-instance windows. No remote address, forwarded header, session
// or arbitrary URL becomes a key. Planner traffic has a separate path.
function limit(now, maximum) {
  let reset = 0, used = 0;
  return res => {
    const current = now();
    if (current >= reset) {
      reset = current + 60000;
      used = 0;
    }
    if (++used > maximum) {
      res.setHeader('Retry-After', String(Math.ceil((reset - current) / 1000)));
      throw new Rejected(429);
    }
  };
}

export function createPilotHost({ origin, access, sessions, tripId, allowedUids, verify, loginPage, google, remote, now = Date.now }) {
  const site = new URL(origin);
  validateId(tripId);
  if (site.protocol !== 'https:' || site.origin !== origin || !Array.isArray(allowedUids) || !allowedUids.length
      || allowedUids.some(uid => typeof uid !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(uid) || /^__.*__$/.test(uid))
      || [verify, now, access?.withTrip, sessions?.create, sessions?.read, sessions?.remove].some(fn => typeof fn !== 'function')
      || !loginPage?.html || !loginPage.csp?.includes("default-src 'none'")) {
    throw new TypeError('Configure a private pilot site.');
  }
  const allowed = new Set(allowedUids);
  if (google !== undefined && (!google?.script || [google.admit, google.isMember, google.extension]
    .some(fn => typeof fn !== 'function'))) throw new TypeError('Invalid Google access configuration.');

  // The sync handler calls this again after each watch. Never cache a result
  // on the request, since the cookie may have been revoked during the wait.
  async function session(req) {
    const id = sid(req);
    if (!id) return null;
    const value = await sessions.read(id);
    if (!value || value.tripId !== tripId || value.expiresAt <= now()) return null;
    if (!google) return !value.membershipVersion && allowed.has(value.uid) ? value : null;
    // Revocation followed by a new invitation must never revive an old cookie.
    if (!value.membershipVersion || !await google.isMember(value.uid)) return null;
    // The sync handler compares versions inside its own authorization
    // transaction on both sides of each watch. Avoid a second transaction.
    if (req.url === '/shared/api') return value;
    return await membership(value) === value.membershipVersion ? value : null;
  }

  async function membership({ token, uid }) {
    try {
      return await access.withTrip(token, tripId, 'read', scope => scope.uid === uid && scope.membershipVersion);
    } catch (error) {
      if (error.message === 'Trip access denied.') return false;
      throw error;
    }
  }

  async function signOut(req, res) {
    await sessions.remove(sid(req));
    res.setHeader('Set-Cookie', cookie + attributes + '0');
  }

  // A valid delegation issued before a change to the pilot allowlist or
  // trip must no longer grant access even if membership is still active.
  const scoped = remote ? { ...access, delegated: verifyClaims => access.delegated(async token => {
    const claims = await verifyClaims(token);
    if (claims.trip_id !== tripId || !(google ? await google.isMember(claims.sub) : allowed.has(claims.sub))) {
      throw new Rejected(401);
    }
    return claims;
  }) } : access;
  const planner = createPrivateHost({
    enabled: true, origin, access: scoped, session, signOut, trustedTlsEdge: true,
    invitations: google?.extension,
    remote: remote && { enabled: true, issuer: remote.issuer, jwks: remote.jwks,
      bindingKey: remote.bindingKey, clients: ['claude-pilot'] },
  });
  const consent = remote?.createConsent({
    origin, session, authorization: planner.authorization, db: remote.db, exchangeKey: remote.exchangeKey, now,
  });
  const authorizeLimit = limit(now, 30);
  const redeemLimit = limit(now, 30);
  const resourceLimit = limit(now, 120);

  async function signIn(req, res) {
    const token = await readToken(req);
    let claims;
    try { claims = await verify(token); } catch { throw new Rejected(401); }
    const { uid, auth_time: signed, exp } = claims ?? {};
    const current = now();
    const age = current - signed * 1000;
    const expiresAt = Math.min(current + 30 * 60000, exp * 1000);
    const seconds = Math.floor((expiresAt - current) / 1000);
    if (!Number.isSafeInteger(signed) || !Number.isSafeInteger(exp) || age < 0 || age > 5 * 60000
        || seconds < 1 || claims.email_verified !== true) throw new Rejected(401);
    if (!(google ? await google.admit(claims) : allowed.has(uid))) throw new Rejected(403);
    const membershipVersion = await membership({ token, uid });
    if (!membershipVersion) throw new Rejected(403);
    const id = await sessions.create({ token, uid, tripId, expiresAt, ...(google && { membershipVersion }) }, sid(req));
    res.setHeader('Set-Cookie', cookie + id + attributes + seconds);
  }

  async function handler(req, res) {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
    try {
      if (req.headers.host !== site.host) throw new Rejected(403);
      if (consent) {
        const get = req.method === 'GET', post = req.method === 'POST';
        if (((get || post) && req.url === '/mcp') || (get && req.url === '/.well-known/oauth-protected-resource/mcp')) {
          resourceLimit(res);
          return await planner.handler(req, res);
        }
        if ((get && (req.url === '/oauth/authorize' || req.url.startsWith('/oauth/authorize?')))
            || (post && req.url === '/oauth/authorize')) {
          if (post && req.headers.origin !== origin) throw new Rejected(403);
          authorizeLimit(res);
          return await consent(req, res);
        }
        if (post && req.url === '/oauth/redeem') {
          redeemLimit(res);
          return await consent(req, res);
        }
      }
      if (req.method === 'POST' && ['/session', '/logout', '/shared/api'].includes(req.url)) {
        if (req.headers.origin !== origin) throw new Rejected(403);
        if (req.url === '/shared/api') return await planner.handler(req, res);
        if (req.url === '/session') await signIn(req, res);
        else await signOut(req, res);
        return res.writeHead(204).end();
      }
      if (google && req.method === 'GET' && req.url === '/google-start.mjs') {
        res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
        return res.end(google.script);
      }
      const chat = consent && req.url === '/shared/remote-chat.mjs';
      const invitations = google && req.url === '/shared/invitations.mjs';
      if (req.method !== 'GET' || (req.url !== '/' && !assets.has(req.url) && !chat && !invitations)) throw new Rejected(404);
      const identity = await session(req);
      const active = identity && (google || await membership(identity));
      if (req.url === '/') {
        if (active) return res.writeHead(303, { Location: '/shared/' }).end();
        res.setHeader('Content-Security-Policy', loginPage.csp);
        if (google) res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        return res.end(loginPage.html);
      }
      if (!active && google && req.url === '/shared/' && req.headers['sec-fetch-mode'] === 'navigate') {
        return res.writeHead(303, { Location: '/' }).end();
      }
      if (!active) throw new Rejected(identity ? 403 : 401);
      if (req.url === '/shared/offline-ui.mjs') {
        res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
        return res.end('export function createOfflineDay() { return {}; }');
      }
      return await planner.handler(req, res);
    } catch (error) {
      if (!res.destroyed) res.writeHead(error instanceof Rejected ? error.status : 503).end();
    }
  }

  return Object.freeze({ handler, plans: planner.plans });
}
