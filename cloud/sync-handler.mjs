import { groupPoll } from './polls.mjs';
// This handler is mounted explicitly by a trusted host. It never accepts a
// trip ID, Firebase credential or role as a selector from the browser.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { requireFields } from '../src/domain/validation.mjs';
import { sharedView, createCloudTrips, travelerVersion } from './plans.mjs';
import { digest } from './records.mjs';

const workerPath = '/shared/offline-worker.mjs';
// Public imports needed to open a saved day. Optional routes and private
// capabilities belong in the per-host available map, outside this shell.
// Keep the reader's existing module URL and its import-free offline dependency.
const assets = new Map([
  ['/shared/domain/today.mjs', ['../../src/domain/today-plan.mjs', 'text/javascript']],
  ['/shared/ui/today.mjs', ['../../src/ui/today.mjs', 'text/javascript']],
  ['/shared/i18n/language.mjs', ['../../src/i18n/language.mjs', 'text/javascript']],
  ['/shared/i18n/shared.mjs', ['../../src/i18n/shared.mjs', 'text/javascript']],
  ['/shared/i18n/domain.mjs', ['../../src/i18n/domain.mjs', 'text/javascript']],
  ['/shared/ui/print.mjs', ['../../src/ui/print.mjs', 'text/javascript']],
  ['/shared/device-days.mjs', ['device-days.mjs', 'text/javascript']],
  ['/shared/offline.mjs', ['offline.mjs', 'text/javascript']],
  ['/shared/offline-ui.mjs', ['offline-ui.mjs', 'text/javascript']],
  ['/shared/', ['index.html', 'text/html']],
  ['/shared/style.css', ['style.css', 'text/css']],
  ['/shared/start.mjs', ['start.mjs', 'text/javascript']],
  ['/shared/app.mjs', ['app.mjs', 'text/javascript']],
  ['/shared/client.mjs', ['client.mjs', 'text/javascript']],
  ['/shared/payments.mjs', ['payments.mjs', 'text/javascript']],
  ['/shared/itinerary.mjs', ['itinerary.mjs', 'text/javascript']],
  ['/shared/transport.mjs', ['../../src/domain/transport.mjs', 'text/javascript']],
  ['/shared/money.mjs', ['../../src/domain/money.mjs', 'text/javascript']],
]);

const readAsset = file => readFile(new URL('sync/' + file, import.meta.url));

async function offlineWorker(source) {
  // A module-only change must update the worker script too. Integrity
  // checks prevent a deployment mid-install from mixing two releases.
  const files = await Promise.all([...assets].map(async ([path, [file]]) => {
    const hash = createHash('sha256').update(await readAsset(file)).digest('base64');
    return [path, 'sha256-' + hash];
  }));
  const version = digest([source.toString(), files]);
  return 'const shell = ' + JSON.stringify({ version, files }) + ';\n' + source;
}

function check(ok, status = 400) {
  if (!ok) throw Object.assign(new Error('Request rejected.'), { status });
}

async function readRequest(req) {
  check(req.headers['content-type']?.split(';')[0] === 'application/json', 415);
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    check(size <= 1024 * 1024, 413);
    chunks.push(chunk);
  }
  let body;
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { check(false); }
  check(typeof body?.action === 'string');
  requireFields(body, ['action', ...['scope','input'].filter(k => Object.hasOwn(body, k))]);
  return body;
}

// The storage adapter already limits guest records inside its transaction.
function project({ trip, role, replayed = false, traveler, travelerVersion }, scope) {
  return { scope, role, replayed, trip: role === 'owner' ? sharedView(trip, role) : trip,
    ...(travelerVersion && { traveler, travelerVersion }) };
}

function validateMove(proposal) {
  check(proposal?.operations?.length === 1 && proposal.operations[0].type === 'moveVisit');
}

// Keep the phone endpoint narrower than the trusted plan service. Route
// moves must pass through preview, even for an owner.
function validateOperation(op) {
  switch (op?.type) {
    case 'add': requireFields(op.visit, ['name']); break;
    case 'edit': requireFields(op.changes, ['name']); break;
    case 'settlement': requireFields(op, ['type', 'settlement']); break;
    case 'reverseSettlement': requireFields(op, ['type', 'settlementId']); break;
    case 'approveDelay': requireFields(op, ['type', 'query', 'candidateId']); break;
    case 'reschedule':
    case 'complete':
    case 'completeOffline':
    case 'undo': break;
    case 'expense': requireFields(op.expense, ['expenseId', 'description', 'amountMinor']); break;
    case 'approve':
      check(op.preview?.kind === 'shared-move', 409);
      validateMove(op.preview.proposal);
      break;
    default: check(false);
  }
}

// A listener can only wake the client. It never forwards raw snapshots.
// End the wait on membership changes, disconnect, or a short session renewal.
function watch(res, { trip, member, membershipVersion, guest }, { revision, role, travelerVersion: stamp }) {
  return new Promise((resolve, reject) => {
    const subscriptions = [];
    function finish(changed, error) {
      clearTimeout(timer);
      res.off('close', closed);
      for (const stop of subscriptions.splice(0)) stop();
      if (error) reject(error);
      else resolve({ changed });
    }
    const closed = () => finish(false);
    const timer = setTimeout(closed, 15000);
    res.once('close', closed);
    if (res.destroyed) return closed();
    try {
      if (stamp) {
        subscriptions.push(guest.onSnapshot(snapshot => {
          if (!snapshot.exists || travelerVersion(snapshot) !== stamp) finish(true);
        }, error => finish(false, error)));
      }
      for (const [ref, field, expected] of [[trip, 'revision', revision], [member, 'role', role]]) {
        subscriptions.push(ref.onSnapshot(snapshot => {
          if (!snapshot.exists || snapshot.get(field) !== expected
              || (ref === member && snapshot.updateTime.seconds + ':' + snapshot.updateTime.nanoseconds !== membershipVersion)) finish(true);
        }, error => finish(false, error)));
      }
    } catch (error) { finish(false, error); }
  });
}

function responseStatus(error) {
  if (error?.code === 'IDENTITY_UNVERIFIED') return 401;
  if (Number.isInteger(error?.status) && error.status >= 400 && error.status < 500) return error.status;
  if (/access denied/i.test(error?.message)) return 403;
  if (/changed|already used|fresh preview|undo is unavailable/i.test(error?.message)) return 409;
  if (/already completed|already postponed/i.test(error?.message)) return 409;
  if (error instanceof TypeError || error instanceof RangeError) return 422;
  return 503;
}

export function createSyncHandler({ origin, access, plans = createCloudTrips(access), session, signOut, extensions = {}, ownerChatOnly = false, hostedReader = false }) {
  const host = new URL(origin);
  check(origin === host.origin && (host.protocol === 'https:' ||
    (host.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(host.hostname))));
  check(access && plans && typeof session === 'function');
  const features = ['privateFiles', 'remoteMcp'].filter(name => typeof extensions[name] === 'function');
  const canInvite = typeof extensions.invitations === 'function';
  const available = new Map(assets);
  available.set('/shared/polls.mjs', ['polls.mjs', 'text/javascript']);
  // Only explicit multi-day consent installs these reader files. Keep
  // them outside the baseline shared interface and its one-day cache.
  available.set('/shared/saved.html', ['saved.html', 'text/html']);
  available.set('/shared/saved.mjs', ['saved.mjs', 'text/javascript']);
  available.set('/shared/activity.mjs', ['activity.mjs', 'text/javascript']);
  available.set(workerPath, ['offline-worker.mjs', 'text/javascript']);
  if (canInvite) available.set('/shared/invitations.mjs', ['invitations.mjs', 'text/javascript']);
  if (features.includes('remoteMcp')) {
    available.set('/shared/remote-chat.mjs', ['remote-chat.mjs', 'text/javascript']);
  }
  if (features.includes('privateFiles')) {
    available.set('/shared/integrations/private-files.mjs', ['../../src/integrations/private-files.mjs', 'text/javascript']);
    available.set('/shared/ui/controls.mjs', ['../../src/ui/controls.mjs', 'text/javascript']);
  }

  async function authorize(req, expected) {
    const identity = await session(req);
    check(identity?.token && identity.tripId, 401);
    const { token, tripId } = identity;
    return access.withTrip(token, tripId, 'read', ({ uid, db, trip, role, membershipVersion, tripRevision, offlineOrigin }) => {
      check(identity.membershipVersion === undefined || identity.membershipVersion === membershipVersion, 401);
      const scope = digest([uid, tripId, membershipVersion]);
      check(expected === undefined || expected === scope, 403);
      const registry = db.collection('tripAccess').doc(tripId);
      const continuity = hostedReader && offlineOrigin ? digest([uid, tripId, offlineOrigin]) : null;
      return { token, tripId, role, scope, trip, tripRevision, membershipVersion, continuity, member: registry.collection('members').doc(uid),
        guest: canInvite && role !== 'owner' ? registry.collection('googleGuests').doc(uid) : null };
    });
  }

  async function dispatch(req, res) {
    const { action, input, scope: expected } = await readRequest(req);
    const context = await authorize(req, expected);
    check(action === 'load' || typeof expected === 'string', 403);
    if (action === 'signOut') {
      check(typeof signOut === 'function', 501);
      await signOut(req, res);
      return { ended: true };
    }
    const { token, tripId, scope, role, continuity } = context;
    const reader = continuity ? { continuity } : {};
    const visible = canInvite && role === 'owner' ? [...features, 'invitations']
      : ownerChatOnly && role !== 'owner' ? features.filter(name => name !== 'remoteMcp') : features;
    switch (action) {
      case 'load':
        return { ...project(await plans.load(token, tripId, scope, canInvite), scope), ...reader, features: visible };
      case 'poll':
        return groupPoll(access, { token, tripId, scope }, input);
      case 'history':
        return plans.history(token, tripId, input, scope);
      case 'watch': {
        const linked = input && Object.hasOwn(input, 'travelerVersion');
        requireFields(input, ['revision', 'role', ...(linked ? ['travelerVersion'] : [])]);
        if (linked) check(context.guest && typeof input.travelerVersion === 'string'
          && /^[a-f0-9]{64}$/.test(input.travelerVersion));
        // Both required authorization reads already include the trip marker.
        // A delayed or lost listener callback must not hide an intervening edit.
        const changed = current => current.role !== input.role
          || (Number.isSafeInteger(current.tripRevision) && current.tripRevision !== input.revision);
        if (changed(context)) return { changed: true };
        const hint = await watch(res, context, input);
        if (res.destroyed) return hint;
        const fresh = await authorize(req, scope);
        return { changed: hint.changed || changed(fresh) };
      }
      case 'reviewSchedule':
        check(role !== 'viewer', 403);
        return plans.reviewSchedule(token, tripId, input, scope);
      case 'reviewExpense':
        check(role !== 'viewer', 403);
        return plans.reviewExpense(token, tripId, input, scope, canInvite);
      case 'delay':
        check(role !== 'viewer', 403);
        return plans.delay(token, tripId, input, scope);
      case 'preview':
        check(role !== 'viewer', 403);
        validateMove(input);
        return plans.preview(token, tripId, input, scope);
      case 'apply':
        check(role !== 'viewer', 403);
        validateOperation(input?.operation);
        return { ...project(await plans.apply(token, tripId, input, scope, canInvite), scope), ...reader, features: visible };
      case 'extension':
        requireFields(input, ['name', 'input']);
        if (input.name === 'remoteMcp' && ownerChatOnly) check(role === 'owner', 403);
        if (input.name === 'invitations') check(canInvite && role === 'owner', 403);
        check(typeof input.name === 'string' && Object.hasOwn(extensions, input.name)
          && typeof extensions[input.name] === 'function', 404);
        // This is a server-selected policy. The client cannot turn off
        // owner-only checks or supply its own membership digest.
        const guide = input.name === 'remoteMcp' && ownerChatOnly ? scope : undefined;
        return extensions[input.name]({ token, tripId, input: input.input, access, plans, guide });
      default: check(false);
    }
  }

  return async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    try {
      check(req.headers.host === host.host, 403);
      if (req.method === 'GET' && available.has(req.url)) {
        const [file, type] = available.get(req.url);
        const data = await readAsset(file);
        res.setHeader('Content-Type', type + '; charset=utf-8');
        if (req.url === workerPath) return res.end(await offlineWorker(data));
        // The same protected HTML is stored at opt-in. A hard reload
        // may bypass the worker and must still check the right host.
        res.end(hostedReader && file === 'saved.html'
          ? data.toString().replace('<html lang="en">', '<html lang="en" data-reader-host="planner">')
          : data);
        return;
      }
      check(req.url === '/shared/api' && req.method === 'POST', 404);
      check(req.headers.origin === origin, 403);
      const result = await dispatch(req, res);
      if (!res.destroyed) res.end(JSON.stringify(result));
    } catch (error) {
      if (!res.destroyed) {
        res.statusCode = responseStatus(error);
        if (ownerChatOnly && res.statusCode === 409 && ['consent', 'revision'].includes(error.code)) {
          return res.end(JSON.stringify({ reason: error.code }));
        }
        if ([409, 422].includes(res.statusCode) && error.code === 'OFFLINE_NOT_COMMITTED') {
          return res.end(JSON.stringify({ reason: 'uncommitted' }));
        }
        res.end(res.statusCode === 422 && error.code === 'protected' ? JSON.stringify({ reason: 'protected' }) : '{}');
      }
    }
  };
}
