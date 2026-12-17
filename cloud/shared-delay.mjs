// Compare on the trusted server. The browser receives only the choices it can
// display, never a route snapshot, raw operation or reservation record.
import { compareDelay } from '../src/domain/delay.mjs';
import { approveProposal, makeProposal, previewProposal } from '../src/domain/proposals.mjs';
import { dayRules } from '../src/domain/routes.mjs';
import { activeReservation } from '../src/domain/reserved-stops.mjs';
import { requireFields, validateId } from '../src/domain/validation.mjs';
import { upcomingVisits } from '../src/domain/visits.mjs';
import { digest } from './records.mjs';

export function delaySettings(trip, day) {
  const rules = dayRules(trip, day);
  if (!day.date || !rules.origin) return null;
  const stops = upcomingVisits(trip, day);
  const zone = rules.timeZone || stops[0]?.timeZone;
  const fixed = stops.findIndex(visit => visit.fixed || activeReservation(trip, visit.visitId));
  return zone && fixed > 0 ? { zone, startTime: rules.startTime } : null;
}

function metrics(option) {
  const { durationMinutes, walkingMinutes, travelMinutes, visitMinutes, restMinutes, waitMinutes,
    slackMinutes, latestStart, route } = option;
  return {
    durationMinutes, walkingMinutes, travelMinutes, visitMinutes, restMinutes, waitMinutes, slackMinutes,
    latestStart, stops: route.timeline.map(stop => stop.name), warnings: [...route.blockers, ...route.missing],
  };
}

// A comparison is stateless. Rebuild the same verified choices inside the
// approval transaction. Changing membership, plan or timing invalidates the ID.
function choices(trip, query, scope, now) {
  requireFields(query, ['dayId', 'baseTime', 'delayMinutes']);
  const { dayId, baseTime, delayMinutes } = query;
  validateId(dayId);
  // Cost and recovery calculations can scan other days. Recompute the
  // guest's choices without protected bookings or their private reminders.
  // The selected operation still runs against the complete trip below.
  const visible = scope.permissions.reservations || !trip.reservations?.length
    ? trip : { ...trip, reservations: [], checklist: [] };
  const result = compareDelay(visible, dayId, { baseTime, delayMinutes, now });
  const { startTime, zone, target, targetTime, targetZone, bufferMinutes, dueBy, availableMinutes } = result;
  const summary = { startTime, zone, target, targetTime, targetZone, bufferMinutes, dueBy, availableMinutes,
    original: metrics(result.original) };
  const operations = new Map();
  const options = result.options.map(item => {
    const { kind, pending, route, forecast, operation } = item;
    const details = {
      kind, ...metrics(item), pending: pending.map(stop => stop.name),
      ...(scope.permissions.spending && { incomplete: forecast.incomplete, knownDeltaMinor: forecast.knownDeltaMinor }),
    };
    let candidateId = null;
    if (route.status === 'verified') {
      candidateId = digest(['shared-delay', scope.uid, scope.membershipVersion, scope.role,
        trip.tripId, trip.currentVersionId, trip.revision, query, summary, details, operation]);
      operations.set(candidateId, operation);
    }
    return { ...details, candidateId };
  });
  return { report: { ...summary, options }, operations };
}

export function delayReport(trip, query, scope) {
  return choices(trip, query, scope, scope.now()).report;
}

export async function approveDelay(trip, { query, candidateId }, scope) {
  validateId(candidateId);
  const now = scope.now();
  const operation = choices(trip, query, scope, now).operations.get(candidateId);
  if (!operation) throw new TypeError('The delay options changed. Review a fresh preview.');
  const proposal = makeProposal(trip, [operation], candidateId);
  const review = await previewProposal(trip, proposal, { canEdit: true, now });
  return approveProposal(trip, review, { canEdit: true, now });
}
