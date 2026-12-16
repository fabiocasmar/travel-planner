// This adapter runs behind the trusted application boundary. Never pass a
// client-supplied role, transaction callback, snapshot replacement or clock.
import { requireFields, validateId } from '../src/domain/validation.mjs';
import { addExpense, addVisit } from '../src/domain/trips.mjs';
import { confirmVisit, editVisit, moveVisit, undoRoute } from '../src/domain/visits.mjs';
import { approveProposal, previewProposal, undoProposal } from '../src/domain/proposals.mjs';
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

function write(scope, next, old, operation, sourceHash = null) {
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
  const collection = trip.collection('parts');
  for (const [key, row] of changed) tx.set(collection.doc(key), row);
  for (const key of removed) tx.delete(collection.doc(key));
  if (!old) tx.create(trip, marker(next));
  else tx.set(trip, marker(next));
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
  if ('index' in op) check(Number.isSafeInteger(op.index) && op.index >= 0);
}

async function applyOperation(trip, op) {
  switch (op?.type) {
    case 'move':
      fields(op, ['visitId', 'dayId'], ['index', 'confirmed']);
      validateId(op.dayId);
      return moveVisit(trip, op.visitId, op.dayId, { index: op.index, confirmed: op.confirmed });
    case 'edit':
      fields(op, ['visitId', 'changes'], ['confirmed']);
      check(Object.keys(op.changes).every(k =>
        ['name', 'location', 'city', 'timeZone', 'mode', 'time', 'durationMinutes', 'fixed', 'estimateMinor'].includes(k)));
      return editVisit(trip, op.visitId, op.changes, { confirmed: op.confirmed });
    case 'add':
      fields(op, ['dayId', 'visit']);
      check(Object.keys(op.visit).every(k =>
        ['name', 'location', 'city', 'timeZone', 'mode', 'time', 'durationMinutes', 'fixed', 'estimateMinor'].includes(k)));
      return addVisit(trip, op.dayId, op.visit);
    case 'complete':
      fields(op, ['visitId', 'actualDate']);
      return confirmVisit(trip, op.visitId, { actualDate: op.actualDate });
    case 'expense':
      fields(op, ['dayId', 'expense']);
      check(Object.keys(op.expense).every(k => ['expenseId', 'description', 'amountMinor', 'date', 'payerId',
        'budgetOwnerId', 'category', 'allocations', 'beneficiaryIds', 'reimburse', 'plannedItemId',
        'isDeposit', 'depositId'].includes(k)));
      validateId(op.expense.expenseId);
      return addExpense(trip, op.dayId, op.expense);
    case 'approve':
      fields(op, ['preview'], ['confirmExpense', 'confirmAdjustment']);
      return approveProposal(trip, op.preview, {
        now: Date.now(), canEdit: true, confirmExpense: op.confirmExpense, confirmAdjustment: op.confirmAdjustment,
      });
    case 'undo':
      fields(op, []);
      return trip.proposalUndo ? undoProposal(trip, { canEdit: true }) : undoRoute(trip);
    default:
      throw new TypeError('Unknown shared operation.');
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
        return write(scope, copy, null, 'migration', fingerprint);
      }, async scope => {
        const initial = await scope.tx.get(scope.trip.collection('versions').doc(copy.currentVersionId));
        check(initial.get('sourceHash') === fingerprint, 'This trip already exists.');
        return { trip: (await readSharedPlan(scope)).value, role: scope.role, replayed: true };
      });
    },

    async load(token, id) {
      return access.withTrip(token, id, 'read', async scope =>
        ({ trip: (await readSharedPlan(scope)).value, role: scope.role }));
    },

    async preview(token, id, proposal) {
      return access.withTrip(token, id, 'read', async scope => {
        check(scope.role !== 'viewer', 'Trip access denied.');
        return previewProposal((await readSharedPlan(scope)).value, proposal, { canEdit: true, now: Date.now() });
      });
    },

    async apply(token, id, input) {
      const request = structuredClone(input);
      requireFields(request, ['key', 'base', 'operation']);
      validateId(request.key);
      const hash = digest(request);
      return access.withTrip(token, id, 'edit', async scope => {
        const { tx, trip, role, uid } = scope;
        const receipt = trip.collection('requests').doc(digest([uid, request.key]));
        const previous = await tx.get(receipt);
        const current = await readSharedPlan(scope);
        if (previous.exists) {
          check(previous.get('hash') === hash, 'Request key already used.');
          return { trip: current.value, role, replayed: true };
        }
        check(digest(request.base) === digest(baseOf(current.value)), 'Shared trip changed. Review the latest plan.');
        const next = await applyOperation(current.value, request.operation);
        if (next === current.value) return { trip: next, role, replayed: true };
        next.revision = current.value.revision + 1;
        checkTrip(next);
        const result = write(scope, next, current, request.operation.type);
        tx.create(receipt, { hash, revision: next.revision, versionId: next.currentVersionId });
        return result;
      });
    },
  };
}
