import { activeReservation, reservationConflict } from './reserved-stops.mjs';
import { delaySnapshot, disruptionSnapshot, validateDelayOperation, validateDisruptionOperation } from './delay.mjs';
import { compareForecast } from './forecast.mjs';
import { ledgerSummary } from './ledger.mjs';
import { recoverySnapshot } from './recovery.mjs';
import { knownMode, mergeData } from './route-data.mjs';
import { dayRules, stopRules, tripLegs, validateRoute } from './routes.mjs';
import { normalizeMode } from './transport.mjs';
import { addExpense, advanceRoute, createVisit, updateTrip, validateTrip } from './trips.mjs';
import { canonical, requireFields, requiredText, validateId } from './validation.mjs';
import { editVisit, moveVisit, postponeVisit, upcomingVisits } from './visits.mjs';

function check(condition, message = 'Invalid proposal.') {
  if (!condition) throw new TypeError(message);
}

function freeze(value) {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

async function digestOf(proposal) {
  const data = new TextEncoder().encode(canonical(proposal));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
}

function fields(record, mandatory, optional = []) {
  requireFields(record, [...mandatory, ...optional.filter(key => Object.hasOwn(record, key))]);
}

const editable = ['name', 'location', 'city', 'mode', 'timeZone', 'time', 'durationMinutes', 'estimateMinor', 'meal'];
const nonnegative = n => Number.isSafeInteger(n) && n >= 0;

function visitFields(input, creating) {
  const transfer = ['travelMinutes', 'walkingMinutes', 'fareMinor'];
  fields(input, creating ? ['name'] : [], creating ? [...editable.slice(1), 'breakMinutes', ...transfer] : editable);
  if (transfer.some(field => field in input)) {
    const mode = normalizeMode(input.mode);
    check(knownMode(mode) && nonnegative(input.travelMinutes) && input.travelMinutes <= 1440,
      'Enter a known travel mode and duration.');
    if (input.walkingMinutes != null) {
      check(nonnegative(input.walkingMinutes) && input.walkingMinutes <= input.travelMinutes);
      check(mode !== 'walking' || input.walkingMinutes === input.travelMinutes);
    }
    if (input.fareMinor != null) check(nonnegative(input.fareMinor));
  }
  check(Object.keys(input).length > 0);
  if ('name' in input) requiredText(input.name, 200);
  for (const key of ['location', 'city', 'mode', 'timeZone', 'time']) {
    if (key in input) check(typeof input[key] === 'string');
  }
  if ('meal' in input) check(typeof input.meal === 'boolean');
  if ('breakMinutes' in input) check(nonnegative(input.breakMinutes) && input.breakMinutes <= 1440);
  if (input.estimateMinor !== null && 'estimateMinor' in input) check(nonnegative(input.estimateMinor));
  if (input.durationMinutes !== null && 'durationMinutes' in input) {
    check(nonnegative(input.durationMinutes) && input.durationMinutes > 0 && input.durationMinutes <= 1440);
  }
}

function validateOperation(op, count) {
  switch (op.type) {
    case 'moveVisit':
      fields(op, ['type', 'visitId', 'dayId'], ['index']);
      validateId(op.visitId);
      validateId(op.dayId);
      if ('index' in op) check(nonnegative(op.index));
      break;
    case 'editVisit':
      fields(op, ['type', 'visitId', 'changes']);
      validateId(op.visitId);
      visitFields(op.changes, false);
      break;
    case 'postponeVisit':
      fields(op, ['type', 'visitId']);
      validateId(op.visitId);
      break;
    case 'extendDays':
      fields(op, ['type', 'count']);
      check(nonnegative(op.count) && op.count > 0 && op.count <= 366, 'Split this plan into smaller proposals.');
      break;
    case 'addVisit':
      fields(op, ['type', 'offset', 'visit']);
      check(nonnegative(op.offset));
      visitFields(op.visit, true);
      break;
    case 'recordExpense':
      fields(op, ['type', 'dayId', 'description', 'amountMinor', 'payerId', 'budgetOwnerId', 'date']);
      check(count === 1, 'Review each expense separately.');
      validateId(op.dayId);
      validateId(op.payerId);
      validateId(op.budgetOwnerId);
      requiredText(op.description, 300);
      check(nonnegative(op.amountMinor) && op.amountMinor > 0 && typeof op.date === 'string');
      break;
    case 'replanDay':
      check(count === 1, 'Review this route and its optional move together.');
      validateDisruptionOperation(op);
      break;
    case 'delayChoice':
      check(count === 1, 'Review this route and its optional move together.');
      validateDelayOperation(op);
      break;
    case 'recoverVisit':
      fields(op, ['type', 'candidate']);
      check(count === 1, 'Review each recovery separately.');
      // recoverySnapshot checks the entire candidate against the local search.
      validateId(op.candidate.visitId);
      validateId(op.candidate.dayId);
      break;
    default:
      throw new TypeError('Unknown proposal operation.');
  }
}

export const maxReviewOperations = 200;

function readProposal(proposal) {
  check(Array.isArray(proposal?.operations) && proposal.operations.length <= maxReviewOperations,
    'Review up to 200 operations at a time.');
  const copy = structuredClone(proposal);
  fields(copy, ['schemaVersion', 'tripId', 'parentVersionId', 'routeRevision', 'factsRevision', 'idempotencyKey', 'operations']);
  check(copy.schemaVersion === 1 && nonnegative(copy.routeRevision) && nonnegative(copy.factsRevision));
  validateId(copy.tripId);
  validateId(copy.parentVersionId);
  validateId(copy.idempotencyKey);
  check(Array.isArray(copy.operations) && copy.operations.length > 0);
  for (const op of copy.operations) validateOperation(op, copy.operations.length);
  return freeze(copy);
}

export function makeProposal(trip, operations, idempotencyKey) {
  return readProposal({
    schemaVersion: 1, tripId: trip.tripId, parentVersionId: trip.currentVersionId,
    routeRevision: trip.routeRevision, factsRevision: trip.factsRevision, idempotencyKey, operations,
  });
}

function routeOnly(trip) {
  const route = { days: trip.days };
  if (trip.pendingVisits) route.pendingVisits = trip.pendingVisits;
  if (trip.routeData) route.routeData = trip.routeData;
  return structuredClone(route);
}

function expenseImpact(next, op) {
  const report = ledgerSummary(next);
  const owner = report.participants.find(person => person.id === op.budgetOwnerId);
  const duplicates = next.expenses.slice(0, -1).filter(item => item.amountMinor === op.amountMinor &&
    (item.date === op.date || item.description.toLowerCase() === op.description.toLowerCase()));
  return {
    ...op, currency: next.currency, duplicates: duplicates.map(item => item.expenseId),
    remainingMinor: owner ? owner.remainingMinor : report.remainingMinor,
    spentMinor: owner ? owner.spentMinor : report.sharedSpentMinor,
  };
}

function applyOperations(trip, proposal, digest, now, disruption) {
  let next = structuredClone(trip);
  const blockers = [], touched = new Set();
  let expense = null, adjustment = null;
  for (const [index, op] of proposal.operations.entries()) {
    if (op.type === 'recordExpense') {
      next = addExpense(next, op.dayId, { ...op, expenseId: 'expense-' + digest });
      expense = expenseImpact(next, op);
      touched.add(op.dayId);
      continue;
    }
    if (op.type === 'replanDay') {
      next = disruptionSnapshot(next, op, disruption, now);
      touched.add(op.dayId);
      continue;
    }
    if (op.type === 'delayChoice') {
      next = delaySnapshot(next, op, now);
      touched.add(op.dayId);
      if (op.move) touched.add(op.move.dayId);
      continue;
    }
    if (op.type === 'recoverVisit') {
      if (activeReservation(next, op.candidate.visitId) ||
        activeReservation(next, op.candidate.adjustment?.visitId)) {
        blockers.push('A confirmed reservation prevents this change.');
        continue;
      }
      // Projection only. Approval separately requires consent to any adjustment.
      next = recoverySnapshot(next, op.candidate, { now, confirmAdjustment: true });
      adjustment = op.candidate.adjustment ?? null;
      touched.add(op.candidate.dayId);
      continue;
    }
    if (op.type === 'extendDays') {
      check(!next.startDate && op.count >= next.days.length, 'Only extend an undated itinerary.');
      const initial = next.days.length;
      next = updateTrip(next, { relativeDays: op.count });
      for (const day of next.days.slice(initial)) {
        day.dayId = 'day-' + digest + '-' + day.offset;
        touched.add(day.dayId);
      }
      continue;
    }
    if (op.type === 'addVisit') {
      const day = next.days[op.offset];
      check(day, 'Choose an existing day.');
      // Stable generated keys make repeated previews and approval comparable.
      const suffix = digest + '-' + index;
      const visit = { ...createVisit(op.visit), visitId: 'visit-' + suffix, placeId: 'place-' + suffix };
      if (op.visit.travelMinutes != null) {
        const from = upcomingVisits(next, day).at(-1);
        check(from || dayRules(next, day).origin, 'A transfer needs a previous stop or starting location.');
        next.routeData = mergeData(next.routeData, { legs: [{
          dayId: day.dayId, fromId: from?.visitId ?? null, toId: visit.visitId, mode: visit.mode,
          minutes: op.visit.travelMinutes, walkingMinutes: op.visit.walkingMinutes ?? null,
          estimateMinor: op.visit.fareMinor ?? null,
        }] });
      }
      day.visits.push(visit);
      touched.add(day.dayId);
      if (op.visit.meal || op.visit.breakMinutes) {
        next.routeData = mergeData(next.routeData, { stops: [{
          visitId: visit.visitId, meal: op.visit.meal ?? false, breakMinutes: op.visit.breakMinutes ?? 0,
        }] });
      }
      continue;
    }
    const source = next.days.find(day => day.visits.some(visit => visit.visitId === op.visitId));
    check(source, 'Choose an active visit from this trip.');
    const visit = source.visits.find(item => item.visitId === op.visitId);
    touched.add(source.dayId);
    if (op.type === 'moveVisit') {
      check(next.days.some(day => day.dayId === op.dayId), 'Choose a day from this trip.');
      touched.add(op.dayId);
    }
    if (activeReservation(next, visit.visitId)) {
      blockers.push('A confirmed reservation prevents this change.');
      continue;
    }
    if (visit.fixed || next.visitFacts?.some(fact => fact.visitId === visit.visitId)) {
      blockers.push(visit.name + (visit.fixed ? ' is fixed.' : ' is already complete.'));
      continue;
    }
    if (op.type === 'moveVisit') {
      next = moveVisit(next, visit.visitId, op.dayId, { index: op.index, confirmed: true });
    } else if (op.type === 'postponeVisit') {
      next = postponeVisit(next, visit.visitId);
    } else {
      const { meal, ...patch } = op.changes;
      if ('mode' in patch) patch.mode = normalizeMode(patch.mode);
      next = editVisit(next, visit.visitId, patch, { confirmed: true });
      if (meal != null) next.routeData = mergeData(next.routeData, { stops: [{ visitId: visit.visitId, meal }] });
    }
  }
  validateTrip(next);
  return { next, touched, blockers, expense, adjustment };
}

function routeView(trip, day, now, startTime) {
  if (!day) return null;
  const active = upcomingVisits(trip, day);
  const zone = dayRules(trip, day).timeZone || active[0]?.timeZone;
  let local;
  if (!startTime && day.date && zone) {
    const format = new Intl.DateTimeFormat('en', {
      timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hourCycle: 'h23', hour: '2-digit', minute: '2-digit',
    });
    const p = Object.fromEntries(format.formatToParts(now).map(part => [part.type, part.value]));
    if (day.date === [p.year, p.month, p.day].join('-')) local = p.hour + ':' + p.minute;
  }
  const visits = active.map(visit => Object.fromEntries([
    ...editable.slice(0, -1).map(field => [field, visit[field] ?? null]), ['visitId', visit.visitId],
    ['fixed', Boolean(visit.fixed)], ['meal', stopRules(trip, visit.visitId).meal],
  ]));
  const route = validateRoute(trip, day, startTime ? { startTime } : { now: local });
  for (const row of route.timeline) row.durationMinutes ??= null;
  return { ...route, visits };
}

async function evaluate(trip, input, { now, canEdit, disruption }) {
  check(canEdit === true, 'Only an authorized traveler can review this change.');
  const proposal = readProposal(input);
  check(proposal.tripId === trip.tripId, 'Proposal belongs to another trip.');
  const digest = await digestOf(proposal);
  const receipt = trip.proposalReceipts?.find(item => item.key === proposal.idempotencyKey);
  if (receipt) {
    check(receipt.digest === digest, 'This key was already used for a different proposal.');
    return { preview: freeze({ proposal, replayed: true, receipt: { ...receipt } }) };
  }
  check(proposal.parentVersionId === trip.currentVersionId && proposal.routeRevision === trip.routeRevision
    && proposal.factsRevision === trip.factsRevision, 'Trip changed. Review a new proposal.');
  check(Number.isFinite(now), 'Supply the current time.');
  const { next, touched, blockers, expense, adjustment } = applyOperations(trip, proposal, digest, now, disruption);
  // Both route comparisons already use the proposed departure. Anchor the
  // original route to that same time on its own day. Keep live validation
  // for the actual operation, the result and any other affected day.
  const departure = proposal.operations.find(op => op.type === 'delayChoice' || op.type === 'replanDay');
  const days = [], warnings = [];
  for (const day of next.days) {
    if (!touched.has(day.dayId)) continue;
    const before = routeView(trip, trip.days[day.offset], now,
      day.dayId === departure?.dayId ? departure.startTime : undefined);
    const after = routeView(next, day, now);
    days.push({ dayId: day.dayId, offset: day.offset, date: day.date, before, after });
    if (!expense) {
      blockers.push(...after.blockers);
      warnings.push(...after.missing);
    }
  }
  const forecast = compareForecast(trip, next, { beforeLegs: tripLegs(trip), afterLegs: tripLegs(next) });
  // New relative days have no prior forecast row. Normalize missing values so
  // a preview survives a JSON round trip before the traveler approves it.
  for (const row of forecast.days) row.before ??= null;
  // The local storage revision covers payer and allocation edits outside the route.
  const preview = freeze({ proposal, digest, paymentRevision: expense ? trip.revision : null, replayed: false, days, forecast, blockers, warnings, expense, adjustment });
  return { preview, next };
}

export async function previewProposal(trip, proposal, options = {}) {
  return (await evaluate(trip, proposal, options)).preview;
}

export async function approveProposal(trip, preview, options = {}) {
  const { preview: fresh, next } = await evaluate(trip, preview.proposal, options);
  if (fresh.replayed) return trip;
  check(canonical(fresh) === canonical(preview), 'The impact changed. Review a fresh preview.');
  check(!fresh.blockers.length, 'Resolve the route conflicts before approval.');
  if (fresh.expense) {
    check(options.confirmExpense === true, 'Confirm the expense separately.');
  } else {
    check(!fresh.adjustment || options.confirmAdjustment === true, 'Confirm the shorter visit separately.');
    // Intermediate editor transitions were never committed. Publish one version.
    next.routeRevision = trip.routeRevision;
    advanceRoute(next);
    next.proposalUndo = {
      parentVersionId: trip.currentVersionId, versionId: next.currentVersionId,
      routeRevision: next.routeRevision, previous: routeOnly(trip),
    };
  }
  next.proposalReceipts ??= [];
  next.proposalReceipts.push({
    key: fresh.proposal.idempotencyKey, digest: fresh.digest,
    versionId: next.currentVersionId, routeRevision: next.routeRevision,
  });
  return validateTrip(next);
}

export function undoProposal(trip, { canEdit } = {}) {
  const undo = trip.proposalUndo;
  check(canEdit === true, 'Only an authorized traveler can undo this change.');
  check(undo && undo.versionId === trip.currentVersionId && undo.routeRevision === trip.routeRevision,
    'The itinerary changed. Undo is unavailable.');
  const next = structuredClone(trip);
  delete next.routeData;
  delete next.pendingVisits;
  Object.assign(next, structuredClone(undo.previous));
  // Later facts and expense links may reference a visit introduced by the
  // proposal. Keep it available off the route rather than orphaning the record.
  const visits = t => [...t.days.flatMap(day => day.visits), ...(t.pendingVisits ?? [])];
  const retained = new Set(visits(next).map(visit => visit.visitId));
  const referenced = new Set([
    ...(trip.visitFacts ?? []).map(fact => fact.visitId),
    ...(trip.reservations ?? []).map(record => record.visitId),
    ...trip.expenses.map(item => item.plannedItemId),
    ...(trip.forecastSettings?.items ?? []).filter(item => item.kind === 'visit').map(item => item.itemId),
  ]);
  for (const visit of visits(trip)) {
    if (referenced.has(visit.visitId) && !retained.has(visit.visitId)) {
      next.pendingVisits ??= [];
      next.pendingVisits.push(structuredClone(visit));
    }
  }
  // A reservation may have been confirmed since approval without changing
  // the route revision. Undo must not displace that new commitment.
  for (const record of trip.reservations ?? []) {
    check(reservationConflict(trip, record) || !reservationConflict(next, record),
      'Undo would conflict with a confirmed reservation. Review it first.');
  }
  advanceRoute(next);
  return validateTrip(next);
}
