// Opt-in only, behind an isolated HTTPS edge that preserves the Host header.
// Browsers may request a switch. Only a fresh server check can bind a session.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { requireFields, validateId } from '../src/domain/validation.mjs';
import { accountRevoked } from './access.mjs';
import { digest } from './records.mjs';
import { ownerGrant } from './remote-grants.mjs';
import { installPage, installAsset } from './install.mjs';
import { createPrivateHost } from './private-host.mjs';

const assets = new Set(['', 'style.css', 'start.mjs', 'app.mjs', 'client.mjs', 'money.mjs', 'payments.mjs', 'activity.mjs', 'polls.mjs', 'itinerary.mjs', 'transport.mjs', 'offline-ui.mjs',
  'domain/today.mjs', 'ui/today.mjs', 'ui/print.mjs',
  'i18n/language.mjs', 'i18n/shared.mjs', 'i18n/domain.mjs']
  .map(file => '/shared/' + file));
const readerAssets = new Set(['/shared/device-days.mjs', '/shared/offline.mjs', '/shared/saved.html', '/shared/saved.mjs']);
const cookie = '__Host-pilot=';
const secure = '; Path=/; Secure; HttpOnly; SameSite=Strict';
const attributes = secure + '; Max-Age=';
const resetCookie = '__Host-draft-reset=';
function sid(req, prefix = cookie) {
  const matches = (req.headers.cookie ?? '').split(';').map(part => part.trim()).filter(part => part.startsWith(prefix));
  if (matches.length !== 1) return null;
  const value = matches[0].slice(prefix.length);
  return value.length === 43 && Buffer.from(value, 'base64url').toString('base64url') === value ? value : null;
}

class Rejected extends Error {
  constructor(status) {
    super('Request rejected.');
    this.status = status;
  }
}

async function readBody(req, limit) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw new Rejected(415);
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Rejected(413);
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new Rejected(400); }
}

async function readToken(req) {
  const body = await readBody(req, 20 * 1024);
  try {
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

export function createPilotHost({ origin, access, sessions, tripId, allowedUids, verify, loginPage, google, remote, cleanupSecret, now = Date.now }) {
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

  const workspace = google?.dispatch ? google : null;
  const home = workspace ? '/planner/' : '/shared/';

  // The sync handler calls this again after each watch. Never cache a result
  // on the request, since the cookie may have been revoked during the wait.
  async function session(req) {
    const id = sid(req);
    if (!id) return null;
    const value = await sessions.read(id);
    if (!value || (!workspace && value.tripId !== tripId) || value.expiresAt <= now()) return null;
    if (!google) return !value.membershipVersion && allowed.has(value.uid) ? value : null;
    // Revocation followed by a new invitation must never revive an old cookie.
    if (!value.membershipVersion || !await google.isMember(value.uid, value.tripId)) return null;
    // The sync handler compares versions inside its own authorization
    // transaction on both sides of each watch. Avoid a second transaction.
    if (req.url === '/shared/api') return value;
    return await membership(value) === value.membershipVersion ? value : null;
  }

  async function membership({ token, uid, tripId: selected = tripId }) {
    try {
      return await access.withTrip(token, selected, 'read', scope => scope.uid === uid && scope.membershipVersion);
    } catch (error) {
      if (error.message === 'Trip access denied.') return false;
      throw error;
    }
  }

  async function signOut(req, res) {
    await sessions.remove(sid(req));
    const clear = cookie + attributes + '0';
    // Clear this browser's draft context even after automatic expiry has
    // removed the login cookie or its server record. Never affect other devices.
    res.setHeader('Set-Cookie', workspace?.draftsEnabled ? [clear, resetCookie + attributes + '0'] : clear);
  }

  // A valid delegation issued before a change to the pilot allowlist or
  // trip must no longer grant access even if membership is still active.
  const scoped = remote ? { ...access, delegated: verifyClaims => access.delegated(async token => {
    const claims = await verifyClaims(token);
    if ((workspace ? claims.sub !== workspace.ownerUid : claims.trip_id !== tripId)
        || !(google ? await google.isMember(claims.sub, claims.trip_id) : allowed.has(claims.sub))) {
      throw new Rejected(401);
    }
    return claims;
  }) } : access;
  const clientId = 'claude-pilot';
  const planner = createPrivateHost({
    enabled: true, origin, access: scoped, session, signOut, trustedTlsEdge: true,
    invitations: google?.extension, ownerChatOnly: Boolean(workspace), hostedReader: Boolean(workspace),
    remote: remote && { enabled: true, issuer: remote.issuer, jwks: remote.jwks,
      bindingKey: remote.bindingKey, clients: [clientId] },
  });
  const consent = remote?.createConsent({
    origin, guided: Boolean(workspace), session: async req => {
      const identity = await session(req);
      return !workspace || identity?.uid === workspace.ownerUid ? identity : null;
    }, authorization: planner.authorization, db: remote.db, exchangeKey: remote.exchangeKey, now,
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
    const selected = workspace ? await workspace.initial(claims) : tripId;
    if (!selected || (!workspace && !(google ? await google.admit(claims) : allowed.has(uid)))) throw new Rejected(403);
    await bind(req, res, { token, uid, expiresAt }, selected, true);
  }

  async function bind(req, res, { token, uid, expiresAt }, selected, signingIn = false) {
    const membershipVersion = await membership({ token, uid, tripId: selected });
    if (!membershipVersion) throw new Rejected(403);
    const remaining = Math.floor((expiresAt - now()) / 1000);
    if (remaining < 1) throw new Rejected(401);
    const id = await sessions.create({ token, uid, tripId: selected, expiresAt, ...(google && { membershipVersion }) }, sid(req));
    const login = cookie + id + attributes + remaining;
    // Only verified hosted owners need the random, identity-free context.
    // A browser session cookie outlives the shorter login and is never
    // accepted for authentication. Reauthentication preserves drafts.
    if (signingIn && workspace?.draftsEnabled && uid === workspace.ownerUid && !sid(req, resetCookie)) {
      const context = resetCookie + randomBytes(32).toString('base64url') + secure;
      res.setHeader('Set-Cookie', [login, context]);
    } else res.setHeader('Set-Cookie', login);
  }

  // A saved trip can differ from the current selection. A still-valid
  // cookie whose selected membership ended can only check an opaque
  // saved scope here. This never reads a plan or rebinds the session.
  async function savedAccess(identity, input) {
    requireFields(input, ['action', 'tripId', 'scope', 'role', ...(Object.hasOwn(input, 'continuity') ? ['continuity'] : [])]);
    if (!identity?.membershipVersion || identity.expiresAt <= now()) throw new Rejected(401);
    const { token, uid } = identity;
    let claims;
    try { claims = await verify(token, true); }
    catch (error) { throw new Rejected(accountRevoked(error) ? 403 : 401); }
    if (claims?.uid !== uid || claims.email_verified !== true) throw new Rejected(401);
    const id = validateId(input.tripId);
    if (!await google.isMember(uid, id)) throw new Rejected(403);
    return access.withTrip(token, id, 'read', scope => {
      if (scope.uid !== uid || input.role !== scope.role) throw new Rejected(403);
      if (input.scope !== digest([uid, id, scope.membershipVersion])) {
        // This comparison can prompt a new sign-in and explicit review.
        // It never authorizes a read, a selection or a write.
        if (!['editor', 'viewer'].includes(scope.role) || !scope.offlineOrigin
            || (input.continuity ?? input.scope) !== digest([uid, id, scope.offlineOrigin])) throw new Rejected(403);
        if (identity.tripId !== id) return { selected: false };
        if (scope.role === 'editor' || identity.membershipVersion !== scope.membershipVersion) throw new Rejected(409);
      }
      return { selected: identity.tripId === id && identity.membershipVersion === scope.membershipVersion };
    });
  }

  async function api(req, res) {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    try {
      if (req.headers.origin !== origin) throw new Rejected(403);
      if (req.headers['x-planner-access'] === 'saved-days') {
        const id = sid(req);
        if (!id) throw new Rejected(401);
        const input = await readBody(req, 1024);
        if (input?.action !== 'savedAccess') throw new Rejected(400);
        return res.end(JSON.stringify(await savedAccess(await sessions.read(id), input)));
      }
      const identity = await session(req);
      if (!identity) throw new Rejected(401);
      const input = await readBody(req, 3 * 1024 * 1024);
      if (!input || typeof input.action !== 'string') throw new Rejected(400);
      if (input.action === 'assistantStatus' || input.action === 'revokeAssistant') {
        const revoke = input.action === 'revokeAssistant';
        requireFields(input, ['action', 'tripId', ...(revoke ? ['grant'] : [])]);
        const target = validateId(input.tripId);
        if (!consent || identity.uid !== workspace.ownerUid || !await workspace.authorizeSelection(identity, target)) {
          throw new Rejected(403);
        }
        const result = await access.withTrip(identity.token, target, revoke ? 'owner' : 'read', scope => {
          if (scope.uid !== identity.uid || scope.role !== 'owner') throw new Rejected(403);
          return ownerGrant(scope, clientId, input.grant);
        });
        if (!result) throw new Rejected(403);
        return res.end(JSON.stringify(result));
      }
      if (input.action === 'select') {
        requireFields(input, ['action', 'tripId']);
        const selected = validateId(input.tripId);
        if (!await workspace.authorizeSelection(identity, selected)) throw new Rejected(403);
        if (identity.tripId !== selected) await bind(req, res, identity, selected);
        return res.end('{}');
      }
      const result = await workspace.dispatch({ ...identity, draftReset: sid(req, resetCookie) }, input);
      // A rejected deletion must leave the existing shared selection intact.
      if (input.action === 'delete' && identity.uid === workspace.ownerUid
          && input.tripId === identity.tripId && identity.tripId !== tripId) {
        try {
          await bind(req, res, identity, tripId);
        } catch {
          // Deletion is already committed. Do not turn it into a failed
          // write or let a stale selection survive until the next login.
          res.setHeader('Set-Cookie', cookie + attributes + '0');
        }
      }
      return res.end(JSON.stringify(result));
    } catch (error) {
      const status = error instanceof Rejected ? error.status
        : error.code === 'IDENTITY_UNVERIFIED' ? 401
        : error.code === 'TRASH_FULL' ? 507 : error.code === 'TRASH_SIZE' ? 413 : error.code === 'TRASH_GONE' ? 410
        : /access denied/i.test(error.message) ? 403 : /changed|already exists/i.test(error.message) ? 409
          : error instanceof TypeError || error instanceof RangeError ? 422 : 503;
      // Distinguish a checked recovery limit from a request rejected at
      // the HTTP size limit. Never return raw storage or trip details.
      const details = ['TRASH_SIZE', 'COPY_STALE'].includes(error.code) ? { code: error.code } : {};
      if (!res.destroyed) res.writeHead(status).end(JSON.stringify(details));
    }
  }

  async function serveWorkspace(req, res) {
    const identity = await session(req);
    if (!identity && req.url === home && req.headers['sec-fetch-mode'] === 'navigate') {
      return res.writeHead(303, { Location: '/' }).end();
    }
    if (!identity) throw new Rejected(401);
    const guest = identity.uid !== workspace.ownerUid;
    const file = req.url.slice(home.length) || 'index.html';
    const types = { 'index.html': 'text/html', 'app.js': 'text/javascript', 'guest.js': 'text/javascript',
      'styles.css': 'text/css', 'icon.svg': 'image/svg+xml', 'landscape.svg': 'image/svg+xml' };
    const name = guest && file === 'index.html' ? 'guest.html' : file;
    if (!Object.hasOwn(types, file) || (guest && file === 'app.js') || !workspace.assets.has(name)) throw new Rejected(404);
    res.setHeader('Content-Type', types[file] + '; charset=utf-8');
    const providers = name === 'index.html'
      ? ' https://tile.openstreetmap.org https://api.open-meteo.com/v1/forecast' : '';
    res.setHeader('Content-Security-Policy', "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; "
      + "script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'" + providers + "; form-action 'none'; "
      + "manifest-src 'self'; worker-src 'self'");
    const content = workspace.assets.get(name);
    return res.end(file === 'index.html' ? installPage(content) : content);
  }

  async function handler(req, res) {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
    try {
      if (req.headers.host !== site.host) throw new Rejected(403);
      if (workspace && req.method === 'GET' && installAsset(req.url, res)) return;
      if (workspace && req.method === 'GET' && req.url === '/planner/expire-trash') {
        if (typeof cleanupSecret !== 'string' || !/^[A-Za-z0-9_-]{32,128}$/.test(cleanupSecret)) throw new Rejected(403);
        const expected = Buffer.from('Bearer ' + cleanupSecret);
        const received = Buffer.from(req.headers.authorization ?? '');
        if (received.length !== expected.length || !timingSafeEqual(received, expected)) throw new Rejected(403);
        await workspace.expireTrash();
        return res.writeHead(204).end();
      }
      if (workspace && req.method === 'POST' && req.url === '/planner/api') return await api(req, res);
      if (workspace && req.method === 'GET' && req.url.startsWith(home)) return await serveWorkspace(req, res);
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
      if (req.method !== 'GET' || (req.url !== '/' && !assets.has(req.url) && !(workspace && readerAssets.has(req.url)) && !chat && !invitations)) throw new Rejected(404);
      const identity = await session(req);
      const active = identity && (google || await membership(identity));
      if (req.url === '/') {
        if (active) return res.writeHead(303, { Location: home }).end();
        res.setHeader('Content-Security-Policy', workspace
          ? loginPage.csp + "; manifest-src 'self'; worker-src 'self'; img-src 'self'" : loginPage.csp);
        if (google) res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        return res.end(workspace ? installPage(loginPage.html) : loginPage.html);
      }
      if (!active && google && ['/shared/', '/shared/saved.html'].includes(req.url) && req.headers['sec-fetch-mode'] === 'navigate') {
        return res.writeHead(303, { Location: '/' }).end();
      }
      if (!active) throw new Rejected(identity ? 403 : 401);
      if (req.url === '/shared/offline-ui.mjs') {
        res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
        return res.end(workspace ? "export { hostedDays as createOfflineDay } from './device-days.mjs';"
          : 'export function createOfflineDay() { return {}; }');
      }
      return await planner.handler(req, res);
    } catch (error) {
      if (!res.destroyed) res.writeHead(error instanceof Rejected ? error.status : 503).end();
    }
  }

  return Object.freeze({ handler, plans: planner.plans });
}
