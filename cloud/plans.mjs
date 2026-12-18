// This adapter runs behind the trusted application boundary. Never pass a
// client-supplied role, transaction callback, snapshot replacement or clock.
import { openTaskCount } from '../src/domain/checklist.mjs';
import { invalidate } from './manifest.mjs';
import { requireFields, validateId } from '../src/domain/validation.mjs';
import { addExpense, addVisit, planningOf } from '../src/domain/trips.mjs';
import { confirmVisit, editVisit, moveVisit, undoRoute, visitWarnings } from '../src/domain/visits.mjs';
import { approveProposal, previewProposal, undoProposal } from '../src/domain/proposals.mjs';
import { approveDelay, delayReport } from './shared-delay.mjs';
import { checkTrip, digest, joinTrip, sharedCopy, splitTrip } from './records.mjs';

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
  return { tripId, title, destinations, startDate, endDate, revision, openTasks: openTaskCount(value), planning: { stage, timeWindow, archived },
    days: days.map(({ dayId, date, offset }) => ({ dayId, date, offset })) };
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
  invalidate(scope, 'trips');
  const collection = trip.collection('parts');
  for (const [key, row] of changed) tx.set(collection.doc(key), row);
  for (const key of removed) tx.delete(collection.doc(key));
  if (!old) tx.create(trip, marker(next));
  else {
    tx.set(trip, marker(next));
    tx.update(scope.db.collection('tripAccess').doc(trip.id), { summary: tripSummary(next) });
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

// A guest may undo operations made through the shared editor. Never let
// them roll back a private planner edit, which could restore an earlier
// itinerary or discard the owner's private notes.
async function canUndo({ tx, trip, role }, value) {
  if (role === 'owner' || (!value.routeUndo && !value.proposalUndo)) return true;
  const version = await tx.get(trip.collection('versions').doc(value.currentVersionId));
  return ['move', 'edit', 'add', 'approveDelay', 'approve'].includes(version.get('operation'));
}

function hideUndo(value) {
  const copy = { ...value };
  delete copy.routeUndo;
  delete copy.proposalUndo;
  return copy;
}

// Only the reviewed day order, warnings and price delta cross the boundary.
// Cash, cutoff dates and the owner's budget stay out of a guest's browser.
function movePreview(impact, revision) {
  const { proposal, replayed, blockers, warnings } = impact;
  if (replayed) return { proposal, replayed };
  const { knownDeltaMinor, deltaMinor, incomplete } = impact.forecast;
  const route = ({ order, visits }) => ({ order, visits: visits.map(({ name }) => ({ name })) });
  return {
    kind: 'shared-move', revision, proposal, replayed, blockers, warnings,
    forecast: { knownDeltaMinor, deltaMinor, incomplete },
    days: impact.days.map(({ offset, before, after }) => ({ offset, before: route(before), after: route(after) })),
  };
}

async function applyOperation(trip, op, scope) {
  switch (op?.type) {
    case 'move':
      fields(op, ['visitId', 'dayId'], ['index', 'confirmed']);
      return moveVisit(trip, op.visitId, op.dayId, { index: op.index, confirmed: op.confirmed });
    case 'edit':
      fields(op, ['visitId', 'changes'], ['confirmed']);
      validateVisitInput(op.changes);
      return editVisit(trip, op.visitId, op.changes, { confirmed: op.confirmed });
    case 'add': {
      fields(op, ['dayId', 'visit'], ['confirmed']);
      validateVisitInput(op.visit);
      const next = addVisit(trip, op.dayId, op.visit);
      const visit = next.days.find(day => day.dayId === op.dayId).visits.at(-1);
      const warning = visitWarnings(trip, op.dayId, visit);
      check(!warning || op.confirmed === true, warning);
      return next;
    }
    case 'complete':
      fields(op, ['visitId', 'actualDate']);
      return confirmVisit(trip, op.visitId, { actualDate: op.actualDate });
    case 'expense':
      fields(op, ['dayId', 'expense']);
      check(Object.keys(op.expense).every(k => ['expenseId', 'description', 'amountMinor', 'date', 'payerId',
        'budgetOwnerId', 'category', 'allocations', 'beneficiaryIds', 'reimburse', 'plannedItemId',
        'isDeposit', 'depositId'].includes(k)));
      validateId(op.expense.expenseId);
      if ('date' in op.expense) check(typeof op.expense.date === 'string');
      if ('payerId' in op.expense) validateId(op.expense.payerId);
      if ('allocations' in op.expense) {
        check(Array.isArray(op.expense.allocations) && op.expense.allocations.length);
        const owner = op.expense.allocations.length === 1 ? op.expense.allocations[0].budgetOwnerId : null;
        if ('budgetOwnerId' in op.expense) check(op.expense.budgetOwnerId === owner);
      } else if ('budgetOwnerId' in op.expense) validateId(op.expense.budgetOwnerId);
      return addExpense(trip, op.dayId, op.expense);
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
        const impact = await previewProposal(trip, preview.proposal, options);
        check(digest(movePreview(impact, trip.revision)) === digest(preview), 'Trip changed. Review a fresh preview.');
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

export function createCloudTrips(access) {
  if (!access) return null;

  // Approvals and payments can contend even with different receipt keys.
  // Sequence writes to the same trip revision on this host. Each request
  // opens its own transaction, checking membership and receipts afresh.
  const pendingWrites = new Map();
  async function submitChange(slot, submit) {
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
        if (![10, 409, 6].includes(error?.code)) throw error;
        return await submit(error);
      }
    } finally {
      turn.resolve();
      if (pendingWrites.get(slot) === turn.promise) pendingWrites.delete(slot);
    }
  }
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

    async load(token, id) {
      return access.withTrip(token, id, 'read', async scope => {
        const { value } = await readSharedPlan(scope);
        return { trip: await canUndo(scope, value) ? value : hideUndo(value), role: scope.role };
      });
    },

    async preview(token, id, proposal) {
      return access.withTrip(token, id, 'read', async scope => {
        check(scope.role !== 'viewer', 'Trip access denied.');
        const { value } = await readSharedPlan(scope);
        const impact = await previewProposal(value, proposal, { canEdit: true, now: Date.now() });
        return proposal.operations.length === 1 && proposal.operations[0].type === 'moveVisit'
          ? movePreview(impact, value.revision) : impact;
      });
    },

    async delay(token, id, input, expectedScope) {
      requireFields(input, ['base', 'query']);
      return access.withTrip(token, id, 'read', async scope => {
        check(scope.role !== 'viewer' && expectedScope === digest([scope.uid, id, scope.membershipVersion]),
          'Trip access denied.');
        const { value } = await readSharedPlan(scope);
        check(digest(input.base) === digest(baseOf(value)), 'Shared trip changed. Review the latest plan.');
        return delayReport(value, input.query, scope);
      });
    },

    async apply(token, id, input, expectedScope) {
      const request = structuredClone(input);
      const submit = contention => access.withTrip(token, id, contention ? 'read' : 'edit', scope => {
        const { uid, membershipVersion } = scope;
        check(expectedScope === undefined || expectedScope === digest([uid, id, membershipVersion]), 'Trip access denied.');
        return applySharedRequest(scope, request, contention);
      });
      if (!Number.isSafeInteger(request?.base?.revision) || typeof request.key !== 'string') return submit();
      return submitChange(digest([id, request.base.revision]), submit);
    },
  };
}

// Native approval can consume a pending request atomically with the trip write.
// This is a trusted transaction helper, never an additional MCP tool.
export async function applySharedRequest(scope, input, contention) {
  check(scope.role === 'owner' || scope.role === 'editor', 'Trip access denied.');
  const request = structuredClone(input);
  requireFields(request, ['key', 'base', 'operation']);
  validateId(request.key);
  const hash = digest(request);
  const { tx, trip, role, uid } = scope;
  const receipt = trip.collection('requests').doc(digest([uid, request.key]));
  const previous = await tx.get(receipt);
  // A missing receipt leaves the outcome unconfirmed. Never run an
  // operation in this read-only transaction.
  if (contention && !previous.exists) throw contention;
  const current = await readSharedPlan(scope);
  const undoable = await canUndo(scope, current.value);
  const visible = undoable ? current.value : hideUndo(current.value);
  if (previous.exists) {
    check(previous.get('hash') === hash, 'Request key already used.');
    return { trip: visible, role, replayed: true };
  }
  check(digest(request.base) === digest(baseOf(current.value)), 'Shared trip changed. Review the latest plan.');
  check(undoable || request.operation?.type !== 'undo', 'Undo is unavailable.');
  const next = await applyOperation(current.value, request.operation, scope);
  if (next === current.value) {
    tx.create(receipt, { hash, revision: next.revision, versionId: next.currentVersionId });
    return { trip: next, role, replayed: true };
  }
  next.revision = current.value.revision + 1;
  checkTrip(next);
  const result = writeSharedPlan(scope, next, current, request.operation.type);
  if (!undoable && current.value.currentVersionId === next.currentVersionId) result.trip = hideUndo(next);
  tx.create(receipt, { hash, revision: next.revision, versionId: next.currentVersionId });
  return result;
}
