import { createHash } from 'node:crypto';
import { toBackup, validateTrip } from '../src/domain/trips.mjs';
import { canonical, requireFields } from '../src/domain/validation.mjs';
import { tripLegs } from '../src/domain/routes.mjs';
import { forecast } from '../src/domain/forecast.mjs';

// Stable across Firestore's map key ordering. Values must be ordinary JSON.
export function digest(value) {
  return createHash('sha256').update(canonical(value)).digest('hex');
}

export function checkTrip(value) {
  const trip = validateTrip(value);
  if (trip.currency) forecast(trip, { legs: tripLegs(trip) });
  return trip;
}

// Comparisons and delegated previews use the same valid planning copy.
// A private reminder cannot outlive its booking in that copy. Approval
// still checks the complete, original trip.
export function guestPlanningView(trip, permissions) {
  return permissions.reservations || !trip.reservations?.length
    ? trip : { ...trip, reservations: [], checklist: [] };
}

// Initial sharing is an explicit copy. Undo history, personal checklists and
// local records do not start a new collaboration. Never mutate the source.
export function sharedCopy(trip) {
  const copy = toBackup(trip).trip;
  for (const key of ['routeUndo', 'proposalUndo', 'proposalReceipts', 'wrapUp', 'checklist', 'reconciliation']) delete copy[key];
  if (copy.forecastSettings) {
    copy.forecastSettings.cashAvailableMinor = null;
    copy.forecastSettings.cutoffDate = '';
  }
  if (copy.planning) copy.planning.notes = '';
  for (const v of [...copy.days.flatMap(d => d.visits), ...(copy.pendingVisits ?? [])]) {
    if ('note' in v) v.note = '';
  }
  for (const fact of copy.visitFacts ?? []) fact.note = '';
  copy.revision = 1;
  return checkTrip(copy);
}

// Only these typed arrays can be expanded into separate records. A committed
// undo snapshot uses the same day partitions as the active route.
const fields = [
  ['day', 'days', 'dayId'], ['pending', 'pendingVisits', 'visitId'],
  ['expense', 'expenses', 'expenseId'], ['settlement', 'settlements', 'settlementId'], ['fact', 'visitFacts', 'visitId'],
  ['reserved', 'reservations', 'reservationId'], ['receipt', 'proposalReceipts', 'key'],
  ['commitment', 'forecastSettings.items', 'itemId'],
  ['earlierDay', 'proposalUndo.previous.days', 'dayId'],
  ['earlierPending', 'proposalUndo.previous.pendingVisits', 'visitId'],
];
for (const [prefix, path] of [['plan', 'routeData'], ['prior', 'proposalUndo.previous.routeData'],
  ['manual', 'routeUndo.previousRouteData']]) {
  for (const [name, id] of [['days', 'dayId'], ['stops', 'visitId'], ['legs', null]]) {
    fields.push([prefix + name, path + '.' + name, id]);
  }
}

function field(root, path) {
  const keys = path.split('.');
  const key = keys.pop();
  const parent = keys.reduce((value, name) => value?.[name], root);
  return [parent, key];
}

function check(value) {
  if (!value) throw new TypeError('Inconsistent shared records.');
}

function rowId(kind, id, value, index) {
  return kind + '-' + (id ? value[id] : index);
}

export function splitTrip(value) {
  const trip = structuredClone(checkTrip(value));
  const parts = new Map();
  const counts = {};
  for (const [kind, path, id] of fields) {
    const [parent, key] = field(trip, path);
    if (!parent || !Object.hasOwn(parent, key)) continue;
    const items = parent[key];
    counts[kind] = items.length;
    parent[key] = [];
    for (const [index, item] of items.entries()) {
      const name = rowId(kind, id, item, index);
      check(!parts.has(name));
      parts.set(name, { kind, index, value: item });
    }
  }
  parts.set('core', { trip, counts });
  for (const row of parts.values()) {
    if (Buffer.byteLength(JSON.stringify(row)) > 800000) throw new TypeError('Split the trip into smaller days.');
  }
  return parts;
}

export function joinTrip(parts) {
  const core = structuredClone(parts.get('core'));
  requireFields(core, ['trip', 'counts']);
  const { trip, counts } = core;
  const groups = new Map();
  for (const [kind, path, id] of fields) {
    const [parent, key] = field(trip, path);
    if (!parent || !Object.hasOwn(parent, key)) continue;
    check(Array.isArray(parent[key]) && parent[key].length === 0);
    check(Number.isSafeInteger(counts[kind]) && counts[kind] >= 0 && counts[kind] < parts.size);
    groups.set(kind, { items: parent[key], id });
  }
  requireFields(counts, [...groups.keys()]);
  for (const [name, row] of parts) {
    if (name === 'core') continue;
    requireFields(row, ['kind', 'index', 'value']);
    const { kind, index, value } = row;
    const group = groups.get(kind);
    check(group && Number.isSafeInteger(index) && index >= 0 && index < counts[kind]);
    check(!Object.hasOwn(group.items, index) && name === rowId(kind, group.id, value, index));
    group.items[index] = structuredClone(value);
  }
  for (const [kind, { items }] of groups) check(Object.keys(items).length === counts[kind]);
  return checkTrip(trip);
}
