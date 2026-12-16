import { createBriefRequest, offlineBrief, proposalFromBrief } from './brief.mjs';
import { activeReservation } from './reserved-stops.mjs';
import { makeProposal, previewProposal } from './proposals.mjs';
import { searchRecovery } from './recovery.mjs';
import { canonical, requireFields, validateId } from './validation.mjs';
import { pendingVisits, upcomingVisits } from './visits.mjs';

const minute = 60000;
const nonce = () => crypto.randomUUID();

function check(value) {
  if (!value) throw new Error('Request unavailable.');
}

function fields(value, required, optional = []) {
  requireFields(value, [...required, ...optional.filter(key => Object.hasOwn(value, key))]);
}

// A client can describe a new place, never send a private note, contact, link,
// identity, confirmation or operator setting as part of a change.
function publicText(value) {
  check(typeof value === 'string' && !/[\x00-\x1f@]|https?:|www\.|(?:\d[\s().+-]*){9,}/i.test(value)
    && !/\b(?:booking|reservation|confirmation|pnr|passport|receipt|ticket|password)\b/i.test(value));
}

function scopedOperations(operations, resolve, costs) {
  check(Array.isArray(operations) && operations.length > 0 && operations.length <= 50);
  return operations.map(raw => {
    const op = { ...raw };
    check(['extendDays', 'addVisit', 'editVisit', 'moveVisit', 'postponeVisit'].includes(op.type));
    if ('visitId' in op) op.visitId = resolve(op.visitId);
    if ('dayId' in op) op.dayId = resolve(op.dayId);
    const input = op.visit ?? op.changes;
    if (input) {
      for (const key of ['name', 'location', 'city', 'mode', 'timeZone', 'time']) {
        if (key in input) publicText(input[key]);
      }
      check(costs || (input.estimateMinor == null && input.fareMinor == null));
    }
    return op;
  });
}

function shortest(trip, query, now) {
  const report = searchRecovery(trip, query.visitId, { ...query, now });
  const [best] = report.verified;
  return {
    options: report.verified.filter(item => item.extraTravelMinutes === best.extraTravelMinutes),
    unresolved: report.unresolved, needsAdjustment: report.adjustments.length > 0,
  };
}

// The tab owns every grant and alias. No raw trip IDs, visit labels, coordinates,
// free-text warnings, payment rows, profiles or proposal payloads leave it.
export function createGrant(trip, { dates, times, costs, proposals }, clock = Date.now, issue = nonce) {
  const expires = clock() + 15 * minute;
  const baseRevision = issue('base');
  const aliases = new Map(), originals = new Map(), offers = new Map(), receipts = new Map();
  let revoked = false, inbox = null;
  const active = latest => !revoked && clock() < expires && latest?.tripId === trip.tripId
    && latest.revision === trip.revision && latest.currentVersionId === trip.currentVersionId
    && latest.routeRevision === trip.routeRevision && latest.factsRevision === trip.factsRevision;
  function alias(id) {
    const token = issue('alias', id);
    aliases.set(id, token);
    originals.set(token, id);
    return token;
  }
  function resolve(id) {
    check(originals.has(id));
    return originals.get(id);
  }
  function stop(visit) {
    return {
      visitId: alias(visit.visitId), fixed: Boolean(visit.fixed || activeReservation(trip, visit.visitId)),
      ...(times && { time: visit.time || null, durationMinutes: visit.durationMinutes ?? null }),
      ...(costs && { estimateMinor: visit.estimateMinor ?? null }),
    };
  }
  const context = {
    baseRevision, access: proposals ? 'proposal' : 'read',
    ...(costs && { currency: trip.currency || null }),
    days: trip.days.map(day => ({
      dayId: alias(day.dayId), offset: day.offset, ...(dates && { date: day.date || null }),
      visits: upcomingVisits(trip, day).map(stop),
    })),
    pending: pendingVisits(trip).map(stop),
  };

  function offer(proposal, query) {
    const candidateId = issue();
    if (offers.size >= 64) offers.delete(offers.keys().next().value);
    offers.set(candidateId, { proposal, query, expires: clock() + 2 * minute });
    return candidateId;
  }

  function valid(item, latest) {
    if (!active(latest) || !item || item.expires <= clock()) return false;
    if (!item.query) return true;
    const original = item.proposal.operations[0].candidate;
    return shortest(latest, item.query, clock()).options.some(choice =>
      choice.candidateId === original.candidateId && canonical(choice) === canonical(original));
  }

  function recover(latest, recovery) {
    fields(recovery, ['visitId'], ['breakMinutes', 'preference']);
    const query = { ...recovery, visitId: resolve(recovery.visitId) };
    const { options, unresolved, needsAdjustment } = shortest(latest, query, clock());
    const candidates = options.slice(0, 16).map(candidate => {
      const proposal = makeProposal(latest, [{ type: 'recoverVisit', candidate }], issue());
      return {
        candidateId: offer(proposal, query), dayId: aliases.get(candidate.dayId),
        previousId: aliases.get(candidate.previousId) ?? null, nextId: aliases.get(candidate.nextId) ?? null,
        ...(times && {
          extraTravelMinutes: candidate.extraTravelMinutes, extraWalkingMinutes: candidate.extraWalkingMinutes,
          extraElapsedMinutes: candidate.extraElapsedMinutes, slackMinutes: candidate.slackMinutes,
        }),
        ...(costs && { deltaMinor: candidate.forecast.deltaMinor, incomplete: candidate.forecast.incomplete }),
      };
    });
    return { candidates, unresolved, needsAdjustment, truncated: candidates.length < options.length };
  }

  async function preview(latest, args) {
    const types = ['brief', 'operations', 'recovery'].filter(key => Object.hasOwn(args, key));
    check(types.length === 1);
    requireFields(args, ['baseRevision', ...types]);
    if (types[0] === 'recovery') return recover(latest, args.recovery);
    let proposal;
    if (types[0] === 'brief') {
      const brief = args.brief;
      fields(brief, ['text'], ['refinement', 'days']);
      publicText(brief.text);
      if ('refinement' in brief) publicText(brief.refinement);
      const request = createBriefRequest(latest, { brief: brief.text, refinement: brief.refinement, days: brief.days });
      proposal = proposalFromBrief(latest, request, offlineBrief(request), issue());
    } else {
      proposal = makeProposal(latest, scopedOperations(args.operations, resolve, costs), issue());
    }
    const result = await previewProposal(latest, proposal, { now: clock(), canEdit: true });
    check(active(latest) && !result.replayed);
    if (result.blockers.length) return { candidates: [], blocked: true };
    const order = route => route?.order.map(id => aliases.get(id) ?? 'new') ?? [];
    const days = result.days.map(({ offset, before, after }) => ({
      offset, before: order(before), after: order(after), status: after.status,
      ...(times && { travelMinutes: after.travelMinutes, walkingMinutes: after.walkingMinutes,
        slackMinutes: after.slackMinutes }),
    }));
    return { candidates: [{
      candidateId: offer(proposal), days, unverified: result.warnings.length > 0,
      ...(costs && { deltaMinor: result.forecast.deltaMinor, incomplete: result.forecast.incomplete }),
    }] };
  }

  async function invoke(latest, { name, args }) {
    check(active(latest));
    if (name === 'get_trip_context') {
      requireFields(args, []);
      return structuredClone(context);
    }
    check(proposals && args.baseRevision === baseRevision);
    if (name === 'preview_trip_changes') return preview(latest, args);
    check(name === 'submit_trip_proposal');
    requireFields(args, ['baseRevision', 'candidateId', 'idempotencyKey']);
    const key = validateId(args.idempotencyKey);
    const previous = receipts.get(key);
    if (previous) {
      check(previous.candidateId === args.candidateId && (previous.status !== 'pending' || valid(previous, latest)));
      return { status: previous.status };
    }
    const item = offers.get(args.candidateId);
    if (inbox && !valid(inbox, latest)) inbox = null;
    check(!inbox && receipts.size < 64 && valid(item, latest));
    const fresh = await previewProposal(latest, item.proposal, { now: clock(), canEdit: true });
    check(!fresh.replayed && !fresh.blockers.length && !inbox && valid(item, latest));
    inbox = { ...item, candidateId: args.candidateId, status: 'pending' };
    offers.delete(args.candidateId);
    receipts.set(key, inbox);
    return { status: 'pending' };
  }

  return {
    invoke, active, context,
    pending: () => valid(inbox, trip) ? inbox.proposal : null,
    allowed: (proposal, latest) => inbox?.proposal === proposal && valid(inbox, latest),
    decide(proposal, status) {
      if (!inbox || inbox.proposal !== proposal) return;
      inbox.status = status;
      inbox = null;
    },
    revoke() {
      revoked = true;
      inbox = null;
      offers.clear();
      receipts.clear();
    },
  };
}
