// This adapter runs behind the trusted application boundary. Never pass a
// client-supplied role, transaction callback, snapshot replacement or clock.
import { retainItineraries } from './itineraries.mjs';
import { historyPage, revisionActivity } from './activity.mjs';
import { openTaskCount } from '../src/domain/checklist.mjs';
import { invalidate } from './manifest.mjs';
import { requireFields, validateId } from '../src/domain/validation.mjs';
import { addExpense, addVisit, planningOf } from '../src/domain/trips.mjs';
import { approach } from '../src/domain/today.mjs';
import { normalizeMode } from '../src/domain/transport.mjs';
import { legKey } from '../src/domain/route-data.mjs';
import { confirmVisit, editVisit, moveVisit, undoRoute, visitWarnings } from '../src/domain/visits.mjs';
import { approveProposal, previewProposal, undoProposal } from '../src/domain/proposals.mjs';
import { approveDelay, delayReport, delaySettings } from './shared-delay.mjs';
import { approvalScheduleAllowed, editableVisit, reviewSchedule, scheduleBlockers } from './shared-itinerary.mjs';
import { activeReservation } from '../src/domain/reserved-stops.mjs';
import { allocationsOf, groupBalances, ledgerSummary, recordSettlement, reverseSettlement, reviewSharedExpense } from '../src/domain/ledger.mjs';
import { forecast, paymentTargets } from '../src/domain/forecast.mjs';
import { tripLegs } from '../src/domain/routes.mjs';
import { pendingVisits } from '../src/domain/visits.mjs';
import { checkTrip, digest, guestPlanningView, joinTrip, sharedCopy, splitTrip } from './records.mjs';

function check(valid, message = 'Invalid shared operation.') {
  if (!valid) throw new TypeError(message);
}

export function baseOf({ revision, currentVersionId, routeRevision, factsRevision }) {
  return { revision, currentVersionId, routeRevision, factsRevision };
}

function marker(trip) {
  const value = { tripId: trip.tripId, schemaVersion: 1, ...baseOf(trip) };
  if (trip.selectedScenario) {
    value.activeScenarioId = trip.selectedScenario.scenarioId;
    value.activeScenarioRevisionId = trip.selectedScenario.revisionId;
  }
  return value;
}

export async function readSharedPlan({ tx, trip }) {
  const header = await tx.get(trip);
  const snapshot = await tx.get(trip.collection('parts'));
  const parts = new Map(snapshot.docs.map(doc => [doc.id, doc.data()]));
  const value = joinTrip(parts);
  check(value.tripId === trip.id && digest(marker(value)) === digest(header.data()), 'Inconsistent trip marker.');
  return { parts, value };
}

// Keep the owner's picker in sync with writes from both the planner and
// shared view. The public revision marker must never contain this data.
export function tripSummary(value) {
  const { tripId, title, destinations, startDate, endDate, revision, days } = value;
  const { stage, timeWindow, archived } = planningOf(value);
  const summary = { tripId, title, destinations, startDate, endDate, revision, openTasks: openTaskCount(value), planning: { stage, timeWindow, archived },
    days: days.map(({ dayId, date, offset }) => ({ dayId, date, offset })) };
  // Leave room in the registry for the 32 KiB log, 48 KiB recovery history,
  // 12 KiB group poll, owner and
  // Firestore's per-document overhead, including unusually long trips.
  check(Buffer.byteLength(JSON.stringify(summary)) <= 950000, 'Trip summary exceeds the shared storage limit.');
  return summary;
}

export function writeSharedPlan(scope, next, old, operation, sourceHash = null) {
  const { tx, trip } = scope;
  const parts = splitTrip(next);
  const previous = old?.parts ?? new Map();
  const changed = [];
  for (const [key, row] of parts) {
    if (previous.has(key) && digest(row) === digest(previous.get(key))) continue;
    changed.push([key, row]);
  }
  const removed = [...previous.keys()].filter(key => !parts.has(key));
  check(changed.length + removed.length <= 480 && Buffer.byteLength(JSON.stringify(changed)) <= 8000000,
    'This change exceeds the shared transaction limit.');
  const activity = revisionActivity(scope, next, old?.value, operation);
  invalidate(scope, 'trips');
  const collection = trip.collection('parts');
  for (const [key, row] of changed) tx.set(collection.doc(key), row);
  for (const key of removed) tx.delete(collection.doc(key));
  if (!old) {
    scope.initialRegistry.activity = activity;
    tx.create(trip, marker(next));
  } else {
    tx.set(trip, marker(next));
    // A private planner save ends guest undo even when there is no new
    // history entry. Keep both fields in the same registry transaction.
    const registry = { summary: tripSummary(next), guestUndoRevision: scope.keepGuestUndo ? next.revision : null };
    const itineraries = retainItineraries(scope, old.value, next);
    if (itineraries !== scope.itineraries && (scope.itineraries !== undefined || itineraries !== '[]')) {
      registry.itineraries = itineraries;
    }
    if (scope.appliedGroupPoll) registry.groupPoll = scope.appliedGroupPoll;
    if (activity !== scope.activity) registry.activity = activity;
    tx.update(scope.db.collection('tripAccess').doc(trip.id), registry);
  }
  if (!old || old.value.currentVersionId !== next.currentVersionId) {
    tx.create(trip.collection('versions').doc(next.currentVersionId), {
      ...baseOf(next), parentVersionId: old?.value.currentVersionId ?? null, operation, sourceHash,
    });
  }
  return { trip: next, role: scope.role, replayed: false };
}

function fields(op, required, optional = []) {
  requireFields(op, ['type', ...required, ...optional.filter(k => Object.hasOwn(op, k))]);
  for (const key of ['confirmed', 'confirmExpense', 'confirmAdjustment']) {
    if (key in op) check(typeof op[key] === 'boolean');
  }
  for (const key of ['dayId', 'visitId']) if (key in op) validateId(op[key]);
  if ('index' in op) check(Number.isSafeInteger(op.index) && op.index >= 0);
}

function validateVisitInput(input) {
  const labels = ['name', 'location', 'city', 'timeZone', 'mode', 'time'];
  const keys = [...labels, 'durationMinutes', 'fixed', 'estimateMinor'];
  check(input && typeof input === 'object' && !Array.isArray(input) && Object.keys(input).length > 0);
  check(Object.keys(input).every(key => keys.includes(key)));
  for (const key of labels) if (key in input) check(typeof input[key] === 'string');
  if ('fixed' in input) check(typeof input.fixed === 'boolean');
}

// Compare the stored inputs by identity, independent of route order. A
// known zero differs from a missing estimate. Equal totals can hide a change
// to two different visits. The directed leg key includes day, ends and mode.
function routePrices(route) {
  const prices = new Map();
  for (const visit of [...route.days.flatMap(day => day.visits), ...(route.pendingVisits ?? [])]) {
    if (visit.estimateMinor != null) prices.set(visit.visitId, visit.estimateMinor);
  }
  for (const leg of route.routeData?.legs ?? []) {
    if (leg.estimateMinor != null) prices.set(legKey(leg), leg.estimateMinor);
  }
  return prices;
}

function sameRoutePrices(before, after) {
  const current = routePrices(before), next = routePrices(after);
  if (current.size !== next.size) return false;
  for (const [id, amount] of current) if (next.get(id) !== amount) return false;
  return true;
}

function onlyRestoresName(value) {
  const undo = value.routeUndo;
  if (!undo?.previous || value.proposalUndo) return false;
  const day = value.days.find(day => day.dayId === undo.dayId);
  const visit = day?.visits[undo.index];
  return visit?.visitId === undo.visitId
    && digest({ ...visit, name: undo.previous.name }) === digest(undo.previous)
    && digest(value.routeData ?? null) === digest(undo.previousRouteData ?? null);
}

// A guest may undo the latest shared edit, never an owner planner
// snapshot that could also restore notes or unrelated itinerary fields.
async function guestUndoSource({ tx, trip, guestUndoRevision }, value) {
  if (!value.routeUndo && !value.proposalUndo) return null;
  if (guestUndoRevision !== undefined && guestUndoRevision !== value.revision) return null;
  const version = await tx.get(trip.collection('versions').doc(value.currentVersionId));
  // A legacy record proves its originating edit only at the exact saved
  // revision. A gap could include a private planner write or an older host.
  if (guestUndoRevision === undefined && version.get('revision') !== value.revision) return null;
  const operation = version.get('operation');
  return ['move', 'edit', 'reschedule', 'add', 'approveDelay', 'approve'].includes(operation) ? operation : null;
}

// A delay can change just the departure. Include route settings, legs
// and venue details when identifying days touched by a bulk approval.
function approvalDays(trip) {
  const days = new Map(trip.days.map(day => [day.dayId, { day, details: [] }]));
  const visits = new Map(), locked = new Map();
  const protectedIds = new Set((trip.visitFacts ?? []).map(row => row.visitId));
  for (const row of trip.reservations ?? []) if (row.status === 'confirmed') protectedIds.add(row.visitId);
  for (const { dayId, visits: items } of [...trip.days, { dayId: null, visits: trip.pendingVisits ?? [] }]) {
    for (const visit of items) {
      visits.set(visit.visitId, dayId);
      if (visit.fixed || protectedIds.has(visit.visitId)) locked.set(visit.visitId, { dayId, visit });
    }
  }
  for (const row of [...(trip.routeData?.days ?? []), ...(trip.routeData?.legs ?? [])]) {
    days.get(row.dayId)?.details.push(row);
  }
  for (const row of trip.routeData?.stops ?? []) days.get(visits.get(row.visitId))?.details.push(row);
  return { days, locked };
}

function canUndoApproval(value, permissions) {
  // Check the prior prices before an expense link can retain an added
  // visit in the pending list. Validate the actual inverse with all facts.
  if (!permissions.spending && !sameRoutePrices(value, value.proposalUndo.previous)) return false;
  const next = undoProposal(value, { canEdit: true });
  const current = approvalDays(value), restored = approvalDays(next);
  // A later completion can lock an approved stop. Restoring a skipped
  // neighbor may shift its position but must leave the stop and day intact.
  if (current.locked.size !== restored.locked.size) return false;
  for (const [id, prior] of current.locked) {
    if (!restored.locked.has(id) || digest(prior) !== digest(restored.locked.get(id))) return false;
  }
  const affected = new Set();
  for (const id of new Set([...current.days.keys(), ...restored.days.keys()])) {
    const before = current.days.get(id), after = restored.days.get(id);
    if (before && after && digest(before) === digest(after)) continue;
    if (before && !canUseReservationTiming(value, permissions.reservations, before.day)) return false;
    if (after && !canUseReservationTiming(next, permissions.reservations, after.day)) return false;
    affected.add(id);
  }
  return approvalScheduleAllowed(value, next, affected, permissions);
}

function canUndo({ role, permissions }, value, operation) {
  if (role === 'owner' || (!value.routeUndo && !value.proposalUndo)) return true;
  if (role !== 'editor' || !operation || !undoKeepsSchedule(value, permissions)) return false;
  try {
    if (value.proposalUndo) return canUndoApproval(value, permissions);
    const { visitId, dayId, previous } = value.routeUndo;
    // Apply the same visible locks as a forward rename to every inverse,
    // including removal of an activity added by the owner.
    const { day: source } = editableVisit(guestPlanningView(value, permissions), visitId);
    if (!previous) return !activeReservation(value, visitId) && (permissions.spending || !routePrices(value).has(visitId));
    // Legacy snapshots might invalidate directed fares on restoration.
    const next = undoRoute(value);
    if (!permissions.spending && !sameRoutePrices(value, next)) return false;
    // A name-only inverse leaves every existing route conflict unchanged.
    if (operation === 'edit' && onlyRestoresName(value)) return true;
    const destination = value.days.find(day => day.dayId === dayId);
    if (!destination || previous.fixed || ![source, destination].every(day =>
      canUseReservationTiming(value, permissions.reservations, day))) return false;
    const day = next.days.find(row => row.dayId === dayId);
    const visit = day.visits.find(row => row.visitId === visitId);
    return !scheduleBlockers(value, next, source, day, visit, permissions).size;
  } catch {
    // A stale or invalid inverse must never disclose the underlying reason.
    return false;
  }
}

// Renaming a venue can implicitly remove walking times, including on
// routes without a fare. Check protected timing after every operation.
function protectedDays(plan) {
  return plan.days.filter(day => !canUseReservationTiming(plan, false, day)).map(day => {
    const ids = new Set(day.visits.map(v => v.visitId));
    return {
      day: { ...day, visits: day.visits.map(({ name, ...visit }) => visit) },
      rules: plan.routeData?.days.filter(row => row.dayId === day.dayId) ?? [],
      legs: plan.routeData?.legs.filter(row => row.dayId === day.dayId) ?? [],
      stops: plan.routeData?.stops.filter(row => ids.has(row.visitId)) ?? [],
    };
  });
}

// Undo is another schedule change. Check the actual inverse on both
// versions, including moved stops, day settings and transfer details.
function undoKeepsSchedule(value, permissions) {
  if (canUseReservationTiming(value, permissions.reservations) || (!value.routeUndo && !value.proposalUndo)) return true;
  try {
    const next = value.proposalUndo ? undoProposal(value, { canEdit: true }) : undoRoute(value);
    return digest(protectedDays(value)) === digest(protectedDays(next));
  } catch {
    return false;
  }
}

async function visibleUndo(scope, value) {
  if (scope.role === 'owner') return value;
  return canUndo(scope, value, await guestUndoSource(scope, value)) ? value : hideUndo(value);
}

function hideUndo(value) {
  const copy = { ...value };
  delete copy.routeUndo;
  delete copy.proposalUndo;
  return copy;
}

// A delegated proposal can span the whole trip. A delay targets one day,
// including any visit moved onto that day after it was booked.
export function canUseReservationTiming(trip, bookings, day) {
  return bookings || !trip.reservations?.some(row => row.status === 'confirmed'
    && (!day || row.dayId === day.dayId || day.visits.some(visit => visit.visitId === row.visitId)));
}

// The editor still has itinerary access. Reject the affected operation
// without revealing a hidden amount or treating the membership as revoked.
function checkProtectedDetails(allowed, message = 'This change affects protected details.') {
  if (!allowed) throw Object.assign(new TypeError(message),
    { status: 422, code: 'protected' });
}

// Moving even an unbooked stop recalculates the schedule on both days.
// Gate those inputs before computing any impact, including on approval.
function checkMoveAccess(trip, scope, move) {
  if (scope.role === 'owner' || scope.permissions.reservations || !move) return;
  for (const day of trip.days) {
    if (day.dayId === move.dayId || day.visits.some(v => v.visitId === move.visitId)) {
      checkProtectedDetails(canUseReservationTiming(trip, false, day));
    }
  }
}

function checkVisitAccess(trip, scope, operation, fields) {
  // Even a name-only addition changes the schedule. Renaming an
  // existing stop leaves timing intact.
  if (operation.type === 'add' || Object.keys(fields).some(key => key !== 'name' && key !== 'estimateMinor')) {
    checkMoveAccess(trip, scope, operation);
  }
}

function checkDelayAccess(trip, permissions, query) {
  const day = trip.days.find(day => day.dayId === query?.dayId);
  check(day, 'Choose a day on this trip.');
  checkProtectedDetails(canUseReservationTiming(trip, permissions.reservations, day));
}

// Reimbursements in the shared ledger offset opposite payments between
// the same two people. They never reveal private refunds or settlements.
function netDebts(debts) {
  const pairs = new Map();
  for (const { fromId, toId, amountMinor } of debts) {
    const [a, b] = fromId < toId ? [fromId, toId] : [toId, fromId];
    const key = JSON.stringify([a, b]);
    const net = (pairs.get(key)?.net ?? 0) + (fromId === a ? amountMinor : -amountMinor);
    check(Number.isSafeInteger(net));
    pairs.set(key, { a, b, net });
  }
  return [...pairs.values()].filter(pair => pair.net !== 0).map(({ a, b, net }) => ({
    fromId: net > 0 ? a : b, toId: net > 0 ? b : a, amountMinor: Math.abs(net),
  }));
}

// Paid and forecast totals are gross for everyone. Only the owner can
// see group balances adjusted for private refunds and repayments.
function spendingView(trip, owner) {
  const { currency, selectedScenario } = trip;
  const travelers = travelerChoices(trip.participants);
  const expenses = trip.expenses.map(item => {
    const { expenseId, dayId, description, amountMinor, date, payerId, beneficiaryIds, reimburse } = item;
    return { expenseId, dayId, description, amountMinor, date, payerId, reimburse: Boolean(reimburse),
      allocations: allocationsOf(item).map(({ budgetOwnerId, amountMinor }) => ({ budgetOwnerId, amountMinor })),
      ...(beneficiaryIds && { beneficiaryIds: [...beneficiaryIds] }) };
  });
  const ledger = ledgerSummary({ participants: travelers, expenses });
  // Resolve deposits, reservations and commitments using the owner's
  // records. Only links to public itinerary items enter this calculation.
  // No target IDs are sent in the payment rows above.
  const visible = {
    currency, startDate: trip.startDate, routeData: trip.routeData,
    days: trip.days.map(({ dayId, date, visits }) => ({ dayId, date, visits:
      visits.map(({ visitId, mode, estimateMinor }) => ({ visitId, mode, estimateMinor })) })),
    visitFacts: trip.visitFacts?.map(({ visitId }) => ({ visitId })),
    expenses: trip.expenses.map(({ expenseId, dayId, amountMinor }) => ({ expenseId, dayId, amountMinor })),
  };
  const legs = tripLegs(visible);
  const eligible = new Set([...visible.days.flatMap(day => day.visits.map(visit => visit.visitId)),
    ...legs.map(leg => leg.legId)]);
  const targets = paymentTargets(trip);
  for (const expense of visible.expenses) {
    const target = targets.get(expense.expenseId);
    if (eligible.has(target)) expense.plannedItemId = target;
  }
  const report = forecast(visible, { legs });
  // Guests can estimate obligations from their visible charges only. Even
  // the presence of a private refund or settlement stays out of that view.
  const history = owner && trip.settlements?.length;
  const tracked = expenses.some(item => item.reimburse) || history;
  const balances = tracked && (owner ? groupBalances(trip) : groupBalances({ participants: travelers }, ledger));
  return {
    ...(tracked && { balances }), ...(history && { settlements: trip.settlements }),
    currency, selectedScenario: selectedScenario ?? null, travelers, expenses,
    spending: {
      paidMinor: ledger.spentMinor, knownMinor: report.knownMinor, incomplete: report.incomplete,
      accounts: ledger.participants.map(({ id, paidMinor, spentMinor }) => ({ id, paidMinor, spentMinor })),
      sharedPaidMinor: ledger.sharedPaidMinor, sharedSpentMinor: ledger.sharedSpentMinor, debts: netDebts(ledger.debts),
    },
  };
}

// Only an empty dated day needs a clock independent of its stops.
// Never send the route rule itself, which can contain private addresses.
function emptyDayClock(trip, day) {
  if (!day.date || day.visits.length) return;
  const zone = trip.routeData?.days.find(rule => rule.dayId === day.dayId)?.timeZone;
  if (!zone || typeof zone !== 'string' || zone.length > 100 || /^[+-]/.test(zone)) return;
  try { return { timeZone: new Intl.DateTimeFormat('en', { timeZone: zone }).resolvedOptions().timeZone }; }
  catch { return; }
}

// One allowlist for invitation previews, loads, edits and receipt replays.
// The guest response is deliberately insufficient to reconstruct a backup.
export function sharedView(trip, role, permissions) {
  const { tripId, title, days, visitFacts = [] } = trip;
  const spending = role === 'owner' || permissions?.spending === true;
  const bookings = role === 'owner' || permissions?.reservations === true;
  const names = bookings && new Map([...days.flatMap(day => day.visits), ...(trip.pendingVisits ?? [])]
    .map(visit => [visit.visitId, visit.name]));
  return {
    tripId, title, ...baseOf(trip),
    ...(trip.planning?.stage === 'Completed' && { completed: true }),
    undo: trip.proposalUndo ? 'approval' : trip.routeUndo ? 'edit' : null,
    pendingVisits: pendingVisits(trip).map(visit => visit.name),
    days: days.map(day => ({
      dayId: day.dayId, offset: day.offset, date: day.date, ...emptyDayClock(trip, day),
      ...(role === 'editor' && !canUseReservationTiming(trip, bookings, day) && { scheduleEditable: false }),
      delay: role !== 'viewer' && canUseReservationTiming(trip, bookings, day) ? delaySettings(trip, day) : null,
      visits: day.visits.map(({ visitId, name, location, city, timeZone, time, durationMinutes, mode, fixed }, index) =>
        ({ visitId, name, location, city, timeZone, time, durationMinutes, mode: normalizeMode(mode),
          // Apply the same rule to every stop. A difference in travel estimates
          // must never identify which visit has a private booking buffer.
          ...approach(trip, day, index, { includeBuffer: bookings }),
          fixed: Boolean(fixed || (bookings && activeReservation(trip, visitId))) })),
    })),
    visitFacts: visitFacts.map(({ visitId, actualDate }) => ({ visitId, actualDate })),
    ...(spending && spendingView(trip, role === 'owner')),
    ...(bookings && { reservations: (trip.reservations ?? []).map(({ dayId, visitId, status, date, time, timeZone }) =>
      ({ dayId, visitId, name: names.get(visitId), status, date, time, timeZone })) }),
  };
}

// Only an ordinal and a display label belong beside the trip-local ID.
// An owner may have entered contact information instead of a name.
export function travelerChoices(participants) {
  return participants.map(({ id, name }, index) => ({
    id, number: index + 1,
    name: /@|https?:|mailto:|tel:|www\./i.test(name) || name.replace(/\D/g, '').length >= 7 ? '' : name,
  }));
}

export function travelerVersion(entry) {
  return digest([entry.updateTime.seconds, entry.updateTime.nanoseconds]);
}

// The link is private to this Google invitation. Read it inside the same
// transaction as the plan and before an operation can enqueue any writes.
async function guestLink(scope, googleGuests) {
  if (!googleGuests || scope.role === 'owner') return;
  const row = await scope.tx.get(scope.db.doc('tripAccess/' + scope.trip.id + '/googleGuests/' + scope.uid));
  if (row.get('status') !== 'active' || row.get('role') !== scope.role) return;
  return { id: row.get('participantId'), version: travelerVersion(row) };
}

function linkedTraveler(trip, id) {
  return id ? travelerChoices(trip.participants).find(person => person.id === id) ?? null : null;
}

function forCaller(result, scope, link) {
  if (scope.role === 'owner') return result;
  const trip = sharedView(result.trip, scope.role, scope.permissions);
  if (!link) return { ...result, trip };
  const traveler = linkedTraveler(result.trip, link.id);
  return { ...result, trip, traveler, travelerVersion: link.version };
}

export async function previewGuest(scope, role, permissions, participantId) {
  check(scope.role === 'owner' && ['viewer', 'editor'].includes(role), 'Trip access denied.');
  const { value } = await readSharedPlan(scope);
  const visible = await visibleUndo({ ...scope, role, permissions }, value);
  return { role, trip: sharedView(visible, role, permissions), traveler: linkedTraveler(visible, participantId) };
}

function verifyScope(scope, expected) {
  check(expected === undefined || expected === digest([scope.uid, scope.trip.id, scope.membershipVersion]),
    'Trip access denied.');
}

// Only the reviewed day order, warnings and price delta cross the boundary.
// Cash, cutoff dates and the owner's budget stay out of a guest's browser.
function movePreview(impact, revision, { permissions }) {
  const { proposal, replayed, blockers, warnings } = impact;
  if (replayed) return { proposal, replayed };
  const { knownDeltaMinor, deltaMinor, incomplete } = impact.forecast;
  const route = ({ order, visits }) => ({ order, visits: visits.map(({ name }) => ({ name })) });
  return {
    kind: 'shared-move', revision, proposal, replayed, blockers, warnings,
    ...(permissions.spending && { forecast: { knownDeltaMinor, deltaMinor, incomplete } }),
    days: impact.days.map(({ offset, before, after }) => ({ offset, before: route(before), after: route(after) })),
  };
}

function prepareSchedule(scope, trip, { dayId, visitId, changes }) {
  const source = trip.days.find(day => day.visits.some(visit => visit.visitId === visitId));
  const destination = trip.days.find(day => day.dayId === dayId);
  // Repeated checks against a private booking could reveal its time.
  check(source && destination && [source, destination].every(day =>
    canUseReservationTiming(trip, scope.permissions.reservations, day)), 'Choose an editable activity.');
  const { next, warnings, blockers } = reviewSchedule(trip, { dayId, visitId, changes }, scope.permissions);
  check(scope.permissions.spending || sameRoutePrices(trip, next), 'Choose an editable activity.');
  const review = digest(['shared-schedule', scope.uid, scope.membershipVersion,
    trip.tripId, baseOf(trip), dayId, visitId, changes, warnings, blockers]);
  const operation = blockers.length ? null : { type: 'reschedule', dayId, visitId, changes, review };
  return { next, result: { operation, warnings, blockers } };
}

function paymentReview(scope, trip, dayId, expense, assignment) {
  return digest(['shared-payment', scope.uid, scope.membershipVersion, scope.travelerVersion ?? null,
    trip.tripId, baseOf(trip), dayId, expense, assignment]);
}

async function applyOperation(trip, op, scope) {
  switch (op?.type) {
    case 'reschedule': {
      fields(op, ['visitId', 'dayId', 'changes', 'review', 'confirmed']);
      const { next, result } = prepareSchedule(scope, trip, op);
      check(result.operation && op.confirmed === true && result.operation.review === op.review,
        'Schedule changed. Review a fresh preview.');
      return next;
    }
    case 'move':
      fields(op, ['visitId', 'dayId'], ['index', 'confirmed']);
      checkMoveAccess(trip, scope, op);
      return moveVisit(trip, op.visitId, op.dayId, { index: op.index, confirmed: op.confirmed });
    case 'edit':
      fields(op, ['visitId', 'changes'], ['confirmed']);
      validateVisitInput(op.changes);
      checkVisitAccess(trip, scope, op, op.changes);
      // Guest edits here are name-only. Match the visible lock state
      // so renaming cannot distinguish a hidden booking. Apply the edit
      // to the original trip to preserve the booking and fare checks.
      if (scope.role !== 'owner') editableVisit(guestPlanningView(trip, scope.permissions), op.visitId);
      return editVisit(trip, op.visitId, op.changes, { confirmed: op.confirmed });
    case 'add': {
      fields(op, ['dayId', 'visit'], ['confirmed']);
      validateVisitInput(op.visit);
      checkVisitAccess(trip, scope, op, op.visit);
      const next = addVisit(trip, op.dayId, op.visit);
      const visit = next.days.find(day => day.dayId === op.dayId).visits.at(-1);
      const warning = visitWarnings(trip, op.dayId, visit);
      check(!warning || op.confirmed === true, warning);
      return next;
    }
    case 'completeOffline': {
      fields(op, ['completions']);
      check(Array.isArray(op.completions) && op.completions.length > 0 && op.completions.length <= 30);
      const seen = new Set(trip.visitFacts?.map(fact => fact.visitId));
      let next = trip;
      for (const entry of op.completions) {
        requireFields(entry, ['visitId', 'actualDate']);
        const { visitId, actualDate } = entry;
        check(!seen.has(visitId) && trip.days.some(day => day.date && day.visits.some(v => v.visitId === visitId)));
        seen.add(visitId);
        next = confirmVisit(next, visitId, { actualDate });
      }
      return next;
    }
    case 'complete':
      fields(op, ['visitId', 'actualDate']);
      return confirmVisit(trip, op.visitId, { actualDate: op.actualDate });
    case 'settlement':
      fields(op, ['settlement']);
      return recordSettlement(trip, op.settlement);
    case 'reverseSettlement':
      fields(op, ['settlementId']);
      return reverseSettlement(trip, op.settlementId);
    case 'expense': {
      fields(op, ['dayId', 'expense', 'assignment', 'review']);
      const { dayId, expense, assignment } = op;
      requireFields(expense, ['expenseId', 'description', 'amountMinor']);
      requireFields(assignment, ['payerId', 'allocations', 'reimburse',
        ...(Object.hasOwn(assignment, 'beneficiaryIds') ? ['beneficiaryIds'] : [])]);
      validateId(expense.expenseId);
      validateId(assignment.payerId);
      check(Array.isArray(assignment.allocations) && assignment.allocations.length);
      check(op.review === paymentReview(scope, trip, dayId, expense, assignment),
        'Payment changed. Review the latest trip.');
      return addExpense(trip, dayId, { ...expense, ...assignment });
    }
    case 'approveDelay':
      fields(op, ['query', 'candidateId']);
      return approveDelay(trip, op, scope);
    case 'approve': {
      fields(op, ['preview'], ['confirmExpense', 'confirmAdjustment']);
      const options = { now: Date.now(), canEdit: true,
        confirmExpense: op.confirmExpense, confirmAdjustment: op.confirmAdjustment };
      let { preview } = op;
      // Trusted MCP callers already hold the full preview. Browser approvals
      // must reproduce the same visible impact in this transaction.
      if (preview?.kind === 'shared-move') {
        checkMoveAccess(trip, scope, preview.proposal?.operations?.[0]);
        const impact = await previewProposal(trip, preview.proposal, options);
        check(digest(movePreview(impact, trip.revision, scope)) === digest(preview), 'Trip changed. Review a fresh preview.');
        preview = impact;
      }
      return approveProposal(trip, preview, options);
    }
    case 'undo':
      fields(op, []);
      return trip.proposalUndo ? undoProposal(trip, { canEdit: true }) : undoRoute(trip);
    default:
      throw new TypeError('Unknown shared operation.');
  }
}

// Share only the order of writes within the same server access adapter.
// Every queued request must still check current membership and its own
// receipt. Ordinary planner saves have no receipt to verify after a race.
const revisionQueues = new WeakMap();

export async function submitRevision(access, id, revision, submit, { verifyReceipt = false } = {}) {
  if (!revisionQueues.has(access)) revisionQueues.set(access, new Map());
  const pendingWrites = revisionQueues.get(access);
  const slot = digest([id, revision]);
  const prior = pendingWrites.get(slot);
  const turn = Promise.withResolvers();
  pendingWrites.set(slot, turn.promise);
  try {
    await prior;
    try {
      return await submit();
    } catch (error) {
      // Another host can still win. After an aborted transaction or
      // a create collision, check the receipt without another write.
      if (!verifyReceipt || ![10, 409, 6].includes(error?.code)) throw error;
      return await submit(error);
    }
  } finally {
    turn.resolve();
    if (pendingWrites.get(slot) === turn.promise) pendingWrites.delete(slot);
  }
}

export function createCloudTrips(access) {
  if (!access) return null;
  return {
    async migrate(token, input) {
      const copy = sharedCopy(input);
      const fingerprint = digest(copy);
      return access.createTrip(token, copy.tripId, async scope => {
        for (const name of ['parts', 'versions', 'requests']) {
          check((await scope.tx.get(scope.trip.collection(name).limit(1))).empty, 'Trip storage already in use.');
        }
        return writeSharedPlan(scope, copy, null, 'migration', fingerprint);
      }, async scope => {
        const initial = await scope.tx.get(scope.trip.collection('versions').doc(copy.currentVersionId));
        check(initial.get('sourceHash') === fingerprint, 'This trip already exists.');
        return { trip: (await readSharedPlan(scope)).value, role: scope.role, replayed: true };
      });
    },

    async load(token, id, expectedScope, googleGuests = false) {
      return access.withTrip(token, id, 'read', async scope => {
        verifyScope(scope, expectedScope);
        const { value } = await readSharedPlan(scope);
        const link = await guestLink(scope, googleGuests);
        return forCaller({ trip: await visibleUndo(scope, value), role: scope.role }, scope, link);
      });
    },

    async history(token, id, input, expectedScope) {
      return access.withTrip(token, id, 'read', scope => {
        verifyScope(scope, expectedScope);
        return historyPage(scope, input);
      });
    },

    async preview(token, id, proposal, expectedScope) {
      return access.withTrip(token, id, 'read', async scope => {
        verifyScope(scope, expectedScope);
        check(scope.role !== 'viewer', 'Trip access denied.');
        check(scope.role === 'owner' || (proposal?.operations?.length === 1
          && proposal.operations[0]?.type === 'moveVisit'), 'Trip access denied.');
        const { value } = await readSharedPlan(scope);
        checkMoveAccess(value, scope, proposal?.operations?.[0]);
        const impact = await previewProposal(value, proposal, { canEdit: true, now: Date.now() });
        return proposal.operations.length === 1 && proposal.operations[0].type === 'moveVisit'
          ? movePreview(impact, value.revision, scope) : impact;
      });
    },

    async delay(token, id, input, expectedScope) {
      requireFields(input, ['base', 'query']);
      return access.withTrip(token, id, 'read', async scope => {
        check(scope.role !== 'viewer' && expectedScope === digest([scope.uid, id, scope.membershipVersion]),
          'Trip access denied.');
        const { value } = await readSharedPlan(scope);
        check(digest(input.base) === digest(baseOf(value)), 'Shared trip changed. Review the latest plan.');
        checkDelayAccess(value, scope.permissions, input.query);
        return delayReport(value, input.query, scope);
      });
    },

    async reviewSchedule(token, id, input, expectedScope) {
      return access.withTrip(token, id, 'read', async scope => {
        verifyScope(scope, expectedScope);
        check(scope.role !== 'viewer', 'Trip access denied.');
        requireFields(input, ['base', 'dayId', 'visitId', 'changes']);
        const { value } = await readSharedPlan(scope);
        check(digest(input.base) === digest(baseOf(value)), 'Shared trip changed. Review the latest plan.');
        return prepareSchedule(scope, value, input).result;
      });
    },

    async reviewExpense(token, id, input, expectedScope, googleGuests = false) {
      return access.withTrip(token, id, 'read', async scope => {
        verifyScope(scope, expectedScope);
        check(scope.role !== 'viewer' && scope.permissions.spending, 'Trip access denied.');
        requireFields(input, ['base', 'dayId', 'expense', 'travelerVersion']);
        const { value } = await readSharedPlan(scope);
        const link = await guestLink(scope, googleGuests);
        check(digest(input.base) === digest(baseOf(value)) && input.travelerVersion === (link?.version ?? null),
          'Trip or traveler changed. Review the latest plan.');
        const { dayId } = input;
        const { expenseId, description, amountMinor, ...assignment } = reviewSharedExpense(value, dayId, input.expense);
        const expense = { expenseId, description, amountMinor };
        const review = paymentReview({ ...scope, travelerVersion: link?.version }, value, dayId, expense, assignment);
        return { operation: { type: 'expense', dayId, expense, assignment, review } };
      });
    },

    async apply(token, id, input, expectedScope, googleGuests = false) {
      const request = structuredClone(input);
      const submit = contention => access.withTrip(token, id, contention ? 'read' : 'edit', async scope => {
        verifyScope(scope, expectedScope);
        if (scope.role !== 'owner' && request?.operation?.type === 'approve') {
          check(request.operation.preview?.kind === 'shared-move'
            && request.operation.preview.proposal?.operations?.length === 1
            && request.operation.preview.proposal.operations[0]?.type === 'moveVisit', 'Trip access denied.');
        }
        const link = await guestLink(scope, googleGuests);
        return forCaller(await applySharedRequest({ ...scope, travelerVersion: link?.version }, request, contention), scope, link);
      });
      if (!Number.isSafeInteger(request?.base?.revision) || typeof request.key !== 'string') return submit();
      return submitRevision(access, id, request.base.revision, submit, { verifyReceipt: true });
    },
  };
}

// Native approval can consume a pending request atomically with the trip write.
// This is a trusted transaction helper, never an additional MCP tool.
export async function applySharedRequest(scope, input, contention) {
  check(scope.role === 'owner' || scope.role === 'editor', 'Trip access denied.');
  const request = structuredClone(input);
  requireFields(request, ['key', 'base', 'operation']);
  const { type, visit, changes } = request.operation ?? {};
  if (type === 'settlement' || type === 'reverseSettlement') check(scope.role === 'owner', 'Trip access denied.');
  if (type === 'expense' || (type === 'add' && Object.hasOwn(visit ?? {}, 'estimateMinor'))
      || (type === 'edit' && Object.hasOwn(changes ?? {}, 'estimateMinor'))) {
    check(scope.permissions.spending, 'Trip access denied.');
  }
  // Keep the service boundary as narrow as the phone endpoint, including
  // replays. A guest schedule patch needs a fresh reviewed operation.
  if (scope.role !== 'owner') {
    if (type === 'edit' || type === 'add') {
      // Enforce the same narrow shape before checking receipts, independent
      // of which days have private reservations.
      try { requireFields(type === 'edit' ? changes : visit, ['name']); }
      catch (error) { throw Object.assign(error, { status: 422, code: 'protected' }); }
    }
    check(type !== 'move', 'Review a move before saving.');
  }
  validateId(request.key);
  const hash = digest(type === 'reschedule' ? [request, scope.membershipVersion] : request);
  const { tx, trip, role, uid } = scope;
  const receipt = trip.collection('requests').doc(digest([uid, request.key]));
  const previous = await tx.get(receipt);
  // A missing receipt leaves the outcome unconfirmed. Never run an
  // operation in this read-only transaction.
  if (contention && !previous.exists) throw contention;
  const current = await readSharedPlan(scope);
  const source = await guestUndoSource(scope, current.value);
  const undoable = canUndo(scope, current.value, source);
  const visible = undoable ? current.value : hideUndo(current.value);
  if (previous.exists) {
    check(previous.get('hash') === hash, 'Request key already used.');
    return { trip: visible, role, replayed: true };
  }
  let next;
  try {
    check(digest(request.base) === digest(baseOf(current.value)), 'Shared trip changed. Review the latest plan.');
    // Timing depends on the current day. A later booking cannot invalidate
    // a matching receipt or turn a revision conflict into a lost session.
    if (type === 'approveDelay') checkDelayAccess(current.value, scope.permissions, request.operation.query);
    if (!undoable && type === 'undo') {
      // An expired inverse is a conflict, regardless of which private fields
      // changed. Only a live inverse can be refused for a protected day.
      if (source) checkProtectedDetails(undoKeepsSchedule(current.value, scope.permissions), 'Undo is unavailable.');
      throw new TypeError('Undo is unavailable.');
    }
    next = await applyOperation(current.value, request.operation, scope);
  } catch (error) {
    // Only after checking for a receipt and before queuing any writes can
    // we tell an offline client that this exact batch may be reviewed again.
    if (type === 'completeOffline' && (error instanceof TypeError || error instanceof RangeError)) {
      error.code = 'OFFLINE_NOT_COMMITTED';
    }
    throw error;
  }
  if (next === current.value) {
    tx.create(receipt, { hash, revision: next.revision, versionId: next.currentVersionId });
    return { trip: visible, role, replayed: true };
  }
  // A venue edit can remove a priced transfer even without a price field
  // in the request. Check the actual effect before queuing any writes.
  if (!scope.permissions.spending) checkProtectedDetails(sameRoutePrices(current.value, next));
  if (scope.role !== 'owner' && !scope.permissions.reservations) {
    checkProtectedDetails(digest(protectedDays(current.value)) === digest(protectedDays(next)));
  }
  next.revision = current.value.revision + 1;
  checkTrip(next);
  // A same-day move can shift several stops. Keep only the reviewed
  // target for matching positions in memory after validating the proposal.
  const edits = type === 'approve' ? request.operation.preview.proposal.operations : [];
  const reviewedVisitId = edits.length === 1 && edits[0].type === 'moveVisit' ? edits[0].visitId : undefined;
  // Project the new version with the same checks used by load and replay.
  // Its operation is already known, so this requires no read after a write.
  const origin = current.value.currentVersionId === next.currentVersionId ? source : type;
  const showUndo = canUndo(scope, next, origin);
  const keepGuestUndo = Boolean(origin && (next.routeUndo || next.proposalUndo));
  const result = writeSharedPlan({ ...scope, reviewedVisitId, keepGuestUndo }, next, current, type);
  if (!showUndo) result.trip = hideUndo(next);
  tx.create(receipt, { hash, revision: next.revision, versionId: next.currentVersionId });
  return result;
}
