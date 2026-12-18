// All state belongs to one verified member, client and shared trip. No raw
// credential, browser session, local library or copy of a trip is stored here.
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { createGrant } from '../src/domain/mcp-grant.mjs';
import { previewProposal } from '../src/domain/proposals.mjs';
import { canonical, requireFields, validateId } from '../src/domain/validation.mjs';
import { applySharedRequest, baseOf, canUseReservationTiming, readSharedPlan } from './plans.mjs';
import { digest, guestPlanningView } from './records.mjs';

const minute = 60000;
const read = 'get_trip_context';
const preview = 'preview_trip_changes';
const submit = 'submit_trip_proposal';

function check(ok) {
  if (!ok) throw new Error('Assistant access unavailable.');
}

async function readGrant(scope, clientId) {
  const { tx, trip, uid } = scope;
  const ref = trip.collection('assistantGrants').doc(digest([uid, clientId]));
  const record = (await tx.get(ref)).data() ?? {};
  return { ...scope, ref, record, clientId };
}

// The owner planner can end access without selecting a shared trip or
// contacting the delegated endpoint. Only return an opaque reference for
// this exact grant. A replacement in another tab needs a new status check.
function ownerReference({ role, record, uid, trip, clientId, membershipVersion, now }) {
  const { active } = record;
  return role === 'owner' && record.ownerUid === uid && active
    && active.member === membershipVersion && active.expires > now()
    ? digest([uid, trip.id, membershipVersion, clientId, active.id]) : null;
}

export async function ownerGrant(scope, clientId, expected) {
  const ctx = await readGrant(scope, clientId);
  const grant = ownerReference(ctx);
  if (expected === undefined) {
    // The membership check already read the trip revision. Avoid loading
    // the full plan for absent, expired or superseded grants.
    const active = ctx.record.active;
    if (!grant || scope.tripRevision !== active.base?.revision) return { grant: null };
    ctx.value = (await readSharedPlan(scope)).value;
    return { grant: valid(ctx, active) ? grant : null };
  }
  // A plan edit can end access while the owner is looking at this grant.
  // Let the owner remove that exact record without reading the new plan.
  if (!grant || expected !== grant) return null;
  scope.tx.delete(ctx.ref);
  return { revoked: true };
}

async function open(scope, clientId) {
  const grant = await readGrant(scope, clientId);
  const { value } = await readSharedPlan(scope);
  return { ...grant, value };
}

function replayApproval(ctx, input, validate = check) {
  const { approved, ownerUid } = ctx.record;
  validate((ctx.role === 'owner' || ctx.role === 'editor') && ownerUid === ctx.uid
    && approved && approved.member === ctx.membershipVersion && approved.expires > ctx.now()
    && approved.hash === digest(input));
  return { replayed: true, revision: approved.revision };
}

function permitted(ctx, fields) {
  // Proposal timing can depend on a protected reservation. A guest without
  // those rights may still share the ordinary itinerary in read-only mode.
  return (!fields.costs || ctx.permissions.spending)
    && (!fields.proposals || (ctx.role !== 'viewer'
      && canUseReservationTiming(ctx.value, ctx.permissions.reservations)));
}

function authorized(ctx, item) {
  return item && ctx.record.ownerUid === ctx.uid && item.expires > ctx.now()
    && item.member === ctx.membershipVersion && permitted(ctx, item.fields);
}

function samePlan(ctx, item) {
  return digest(baseOf(ctx.value)) === digest(item.base);
}

function valid(ctx, item) {
  return authorized(ctx, item) && samePlan(ctx, item);
}

function persist(ctx, record) {
  // A TTL policy on purgeAt is optional housekeeping. Expiry is enforced on
  // every request independently of deletion by Firestore.
  const expires = Math.max(record.active?.expires ?? 0, record.draft?.expires ?? 0, record.approved?.expires ?? 0);
  ctx.tx.set(ctx.ref, { ...record, ownerUid: ctx.uid, purgeAt: new Date(expires) });
}

// Reconstruct the local grant using a server-only random seed. Aliases survive
// a cold start, while each preview has an independent set of candidate IDs.
function session(ctx, grant, offerId) {
  let index = 0;
  const issue = (kind, id) => createHmac('sha256', grant.seed)
    .update(JSON.stringify(kind ? [kind, id] : ['preview', offerId, ++index])).digest('base64url');
  // Consent and every tool call share one projection, even when rebuilding
  // the offer in another worker. Callers cannot supply a different trip.
  const visible = guestPlanningView(ctx.value, ctx.permissions);
  const local = createGrant(visible, grant.fields, ctx.now, issue);
  return { context: local.context, pending: local.pending, visible, invoke: call => local.invoke(visible, call) };
}

async function restore(ctx, grant, offer, submission) {
  check(offer && offer.expires > ctx.now() && valid(ctx, grant));
  const local = session(ctx, grant, offer.id);
  const recomputed = await local.invoke({ name: preview, args: JSON.parse(offer.request) });
  check(digest(recomputed) === offer.hash);
  await local.invoke({ name: submit, args: submission });
  const proposal = local.pending();
  check(proposal);
  // Approval always validates the original trip, including private records.
  const options = { now: ctx.now(), canEdit: true };
  const impact = await previewProposal(ctx.value, proposal, options);
  check(!impact.replayed && !impact.blockers.length && !impact.expense && !impact.adjustment);
  // Canceled bookings still affect the owner's forecast. A limited guest
  // reviewing the offer must see the same estimates as the delegated tool.
  const review = () => local.visible === ctx.value ? impact : previewProposal(local.visible, proposal, options);
  return { impact, review };
}

export async function delegatedCall(scope, claims, call) {
  const ctx = await open(scope, claims.client_id);
  const grant = ctx.record.active;
  const expires = claims.exp * 1000;
  const live = () => expires > ctx.now() && valid(ctx, grant);
  check(live() && grant.id === claims.grant_id);
  const propose = claims.scope.split(' ').includes('trip:propose');
  check(!propose || grant.fields.proposals);
  if (!call) return;
  if (call.name !== read && !propose) throw Object.assign(new Error(), { code: 'scope' });
  try {
    return await runTool(ctx, grant, call, live, expires);
  } catch {
    throw Object.assign(new Error(), { code: 'tool' });
  }
}

async function runTool(ctx, grant, call, live, expires) {
  const { name, args } = call;
  if (name === read) return session(ctx, grant).invoke(call);
  check(grant.fields.proposals && ctx.role !== 'viewer');
  if (name === preview) {
    check(!grant.pending || grant.offer.expires <= ctx.now());
    const id = randomUUID();
    const result = await session(ctx, grant, id).invoke(call);
    check(live());
    delete grant.pending;
    // Store only the bounded, validated client request and an impact hash.
    // Recompute the planner's private recovery data instead of persisting it.
    grant.offer = { id, request: canonical(args), hash: digest(result),
      expires: Math.min(expires, grant.expires, ctx.now() + 2 * minute) };
    persist(ctx, ctx.record);
    return result;
  }

  check(name === submit);
  requireFields(args, ['baseRevision', 'candidateId', 'idempotencyKey']);
  const key = digest(validateId(args.idempotencyKey));
  const prior = grant.receipts.find(item => item.key === key);
  if (prior) {
    check(prior.hash === digest(args));
    if (prior.status === 'pending') check(grant.pending?.key === key && grant.offer.expires > ctx.now());
    return { status: prior.status };
  }
  check(!grant.pending && grant.receipts.length < 32);
  const { impact } = await restore(ctx, grant, grant.offer, args);
  check(live() && grant.offer.expires > ctx.now());
  grant.offer.expires = Math.min(grant.offer.expires, expires);
  grant.pending = { id: randomUUID(), key, submission: args, impactDigest: digest(impact) };
  grant.receipts.push({ key, hash: digest(args), status: 'pending' });
  persist(ctx, ctx.record);
  return { status: 'pending' };
}

// Native traveler review receives a visual diff. No raw operations, receipt
// keys, actor identities or credentials are returned to the planner client.
function describe(impact, pending, { spending }) {
  const stops = route => (route?.visits ?? []).map((visit, index) => {
    const { name, city, location, time, timeZone, mode, durationMinutes, fixed, estimateMinor, meal } = visit;
    const leg = route.legs.find(item => item.toId === visit.visitId);
    return { name, city, location, time, timeZone, mode, durationMinutes, fixed, meal,
      rest: route.timeline[index].breakMinutes, travel: leg?.minutes ?? null,
      ...(spending && { estimateMinor, fare: leg?.estimateMinor ?? null }) };
  });
  return {
    pendingId: pending.id, impactDigest: pending.impactDigest,
    days: impact.days.map(day => ({ offset: day.offset, date: day.date, before: stops(day.before), after: stops(day.after) })),
    warnings: impact.warnings, ...(spending && { incomplete: impact.forecast.incomplete, deltaMinor: impact.forecast.deltaMinor }),
  };
}

// A browser can have several grants and switch the active trip in another
// tab. Pair the OAuth form with the grant seen by the owner. This short
// check cannot authorize anything without the same signed-in session.
function pairingCode(grant) {
  return digest([grant.id, grant.seed]).slice(0, 8).toUpperCase();
}

export function travelerActions(access, clients) {
  function choose(clientId) {
    check(clients.includes(clientId));
  }

  // Only a trusted authorization server can call this after authenticating the
  // traveler and binding the registered OAuth client. No ID token is exported.
  async function authorization({ token, tripId, clientId, pairing }) {
    choose(clientId);
    return access.withTrip(token, tripId, 'read', async scope => {
      const ctx = await open(scope, clientId);
      const grant = ctx.record.active;
      check(valid(ctx, grant));
      if (grant.personal || pairing !== undefined) {
        check(grant.personal && ctx.role === 'owner' && pairing === pairingCode(grant));
      }
      return { sub: ctx.uid, trip_id: tripId, client_id: clientId, grant_id: grant.id,
        scope: grant.fields.proposals ? 'trip:read trip:propose' : 'trip:read' };
    });
  }

  async function extension({ token, tripId, input, guide }) {
    const { action, clientId } = input;
    const guided = guide !== undefined;
    const enforce = (condition, status = 403, code) => {
      if (!condition) throw Object.assign(new Error('Assistant access unavailable.'), { status, code });
    };
    const reviewCheck = guided ? ok => enforce(ok, 409) : check;
    const verify = scope => {
      if (guided) enforce(scope.role === 'owner' && guide === digest([scope.uid, tripId, scope.membershipVersion]));
    };
    if (action === 'clients') {
      requireFields(input, ['action']);
      return access.withTrip(token, tripId, 'read', scope => {
        verify(scope);
        return { clients, ...(guided && { guided: true }) };
      });
    }
    if (guided) enforce(clients.includes(clientId));
    choose(clientId);
    const fields = (...names) => requireFields(input, ['action', 'clientId', ...names]);
    if (action === 'approve') {
      fields('pendingId', 'impactDigest', 'key');
      validateId(input.key);
    }
    const permission = ['review', 'approve', 'decline'].includes(action) ? 'edit' : 'consent';
    return access.withTrip(token, tripId, permission, async scope => {
      verify(scope);
      const ctx = await readGrant(scope, clientId);
      const { record, now, tx, ref } = ctx;
      const { active, draft, approved } = record;
      if (action === 'approve' && approved) return replayApproval(ctx, input, reviewCheck);
      ctx.value = (await readSharedPlan(scope)).value;
      if (action === 'revoke') {
        if (guided) {
          // The owner may have replaced the displayed grant in another tab.
          // An absent record is not confirmation of a successful deletion.
          enforce(typeof input.grant === 'string' && input.grant === ownerReference(ctx), 409);
          fields('grant');
        } else fields();
        tx.delete(ref);
        return { revoked: true };
      }
      if (action === 'status') {
        fields();
        const enabled = Boolean(valid(ctx, active));
        // Eligibility for a new grant is separate from the active grant's scope.
        const proposalsAllowed = permitted(ctx, { costs: false, proposals: true });
        return { enabled, proposalsAllowed, expires: enabled ? active.expires : null, proposals: Boolean(enabled && active.fields.proposals),
          pending: Boolean(enabled && active.pending && active.offer.expires > now()),
          ...(guided && { serverTime: now(), fields: enabled ? active.fields : null,
            grant: enabled ? ownerReference(ctx) : null,
            pairing: enabled && active.personal ? pairingCode(active) : null,
            pendingExpires: enabled && active.pending ? active.offer.expires : null }) };
      }
      if (action === 'preview') {
        fields('fields', ...(guided ? ['personal', 'itinerary', 'tripId', 'revision'] : []));
        if (guided) {
          enforce(input.personal === true && input.itinerary === true && input.tripId === tripId);
          enforce(input.revision === ctx.value.revision, 409, 'revision');
        }
        requireFields(input.fields, ['dates', 'times', 'costs', 'proposals']);
        check(Object.values(input.fields).every(value => typeof value === 'boolean'));
        if (!permitted(ctx, input.fields)) {
          throw Object.assign(new Error('Assistant access unavailable.'), { status: 422, code: 'protected' });
        }
        const selection = { id: randomUUID(), member: ctx.membershipVersion, base: baseOf(ctx.value),
          ...(guided && { personal: true }),
          seed: randomBytes(32).toString('hex'), fields: input.fields, expires: now() + 2 * minute };
        persist(ctx, { ...record, draft: selection });
        return { consentId: selection.id, context: session(ctx, selection).context,
          ...(guided && { serverTime: now(), expires: selection.expires }) };
      }
      if (action === 'grant') {
        fields('consentId');
        if (guided) {
          // Only the currently authorized preview can reveal a revision
          // conflict. A replaced or expired preview needs fresh consent.
          enforce(draft?.personal && draft.id === input.consentId && authorized(ctx, draft), 409, 'consent');
          enforce(samePlan(ctx, draft), 409, 'revision');
        } else check(valid(ctx, draft) && draft.id === input.consentId);
        const grant = { ...draft, id: randomUUID(), expires: now() + 15 * minute, receipts: [] };
        persist(ctx, { active: grant });
        return { expires: grant.expires };
      }
      const canReview = authorized(ctx, active) && active.fields.proposals && active.pending;
      if (guided) enforce(canReview && active.personal && active.offer?.expires > now(), 409);
      else check(canReview);
      const { pending, offer } = active;
      if (!samePlan(ctx, active)) {
        // Only a matching, unexpired native approval can reveal a revision conflict.
        reviewCheck(action === 'approve' && input.pendingId === pending.id &&
          input.impactDigest === pending.impactDigest && offer?.expires > now());
        throw Object.assign(new Error('Shared trip changed.'), { status: 409 });
      }
      if (action === 'decline') {
        fields('pendingId');
        reviewCheck(input.pendingId === pending.id);
        active.receipts.find(item => item.key === pending.key).status = 'declined';
        delete active.offer;
        delete active.pending;
        persist(ctx, record);
        return { declined: true };
      }
      // Reconstruction is local and precedes every write. A failed check
      // here is definitive, unlike a transaction or transport failure.
      const { impact, review } = await restore(ctx, active, offer, pending.submission).catch(error => {
        if (guided) enforce(false, 409);
        throw error;
      });
      reviewCheck(digest(impact) === pending.impactDigest && offer.expires > now());
      if (action === 'review') {
        fields();
        return { ...describe(await review(), pending, ctx.permissions),
          ...(guided && { serverTime: now(), expires: offer.expires }) };
      }
      reviewCheck(action === 'approve' && input.pendingId === pending.id && input.impactDigest === pending.impactDigest);
      const result = await applySharedRequest(scope, {
        key: input.key, base: active.base, operation: { type: 'approve', preview: impact },
      });
      reviewCheck(valid(ctx, active) && offer.expires > now());
      persist(ctx, { approved: { hash: digest(input), member: ctx.membershipVersion,
        expires: active.expires, revision: result.trip.revision } });
      return { revision: result.trip.revision, replayed: result.replayed };
    }).catch(error => {
      // A competing worker may have committed while this transaction closed.
      // Reauthenticate and read the receipt once. Never submit a second write.
      if (action !== 'approve' || error.code !== 3 || error.details !== 'Transaction is invalid or closed.') throw error;
      return access.withTrip(token, tripId, 'read', async scope => {
        verify(scope);
        return replayApproval(await readGrant(scope, clientId), input);
      });
    });
  }
  return { authorization, extension };
}
