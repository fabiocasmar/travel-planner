// The private registry is already read for authorization and updated on
// every revision. A bounded string keeps the log out of Firestore's nested
// indexes, the public marker, trip backups and the offline day.
import { randomUUID } from 'node:crypto';
import { canonical, requireFields } from '../src/domain/validation.mjs';

const maxEntries = 50;
const maxBytes = 32768;
const pageSize = 8;
const topics = {
  trip: 'itinerary', visit: 'itinerary', visitRecord: 'itinerary',
  payment: 'spending', estimate: 'spending', settlement: 'spending',
  reservationRecord: 'reservations', access: 'private', details: 'private',
};
const ownerOnly = new Set(['settlement', 'details', 'access']);
const actions = [
  'created', 'shared', 'restored', 'added', 'removed', 'edited', 'moved', 'completed',
  'reversed', 'approved', 'undone', 'rescheduled', 'invited', 'joined', 'revoked', 'linked', 'unlinked',
];
const positive = value => Number.isSafeInteger(value) && value > 0;
const validKey = value => typeof value === 'string' && /^[a-f0-9-]{36}$/.test(value);

function check(value) {
  if (!value) throw new TypeError('Invalid activity history.');
}

// Read only the versioned vocabulary. Reject unexpected properties even
// on private entries before returning any rows or using their cursors.
function read(activity) {
  if (activity === undefined) return [];
  check(typeof activity === 'string' && Buffer.byteLength(activity) <= maxBytes);
  const entries = JSON.parse(activity);
  check(Array.isArray(entries) && entries.length <= maxEntries);
  for (const row of entries) {
    requireFields(row, ['key', 'revision', 'at', 'author', 'changes']);
    check(validKey(row.key) && (row.revision === null || positive(row.revision))
      && Number.isSafeInteger(row.at) && row.at >= 0 && row.at <= 8640000000000000
      && ['owner', 'editor', 'viewer'].includes(row.author));
    check(Array.isArray(row.changes) && row.changes.length);
    for (const detail of row.changes) {
      const fields = ['number', 'day', 'count'].filter(field => Object.hasOwn(detail, field));
      requireFields(detail, ['item', 'operation', ...fields]);
      check(typeof detail.item === 'string' && Object.hasOwn(topics, detail.item)
        && actions.includes(detail.operation) && fields.every(field => positive(detail[field])));
    }
  }
  return entries;
}

function append({ activity, role, now = Date.now }, revision, changes) {
  // Ordering follows serialized commits, including ties and clock skew.
  // Opaque row keys reveal no count of hidden permission or payment events.
  const entries = [{ key: randomUUID(), revision, author: role, at: now(), changes },
    ...read(activity).slice(0, maxEntries - 1)];
  let encoded = JSON.stringify(entries);
  while (Buffer.byteLength(encoded) > maxBytes && entries.length > 1) {
    entries.pop();
    encoded = JSON.stringify(entries);
  }
  read(encoded);
  return encoded;
}

export function recordAccess(scope, operation) {
  // A malformed record must never prevent revocation or a downgrade.
  // Discard only an unreadable log on an authorized access change.
  try { read(scope.activity); }
  catch (error) {
    if (!(error instanceof TypeError || error instanceof SyntaxError)) throw error;
    scope = { ...scope, activity: undefined };
  }
  const activity = append(scope, null, [{ item: 'access', operation }]);
  scope.tx.update(scope.db.collection('tripAccess').doc(scope.trip.id), { activity });
}

const changed = (before, after, fields) =>
  fields.some(key => before[key] !== after[key] && canonical(before[key] ?? null) !== canonical(after[key] ?? null));

function visits(trip) {
  const rows = [];
  for (const day of trip.days) {
    for (const [index, visit] of day.visits.entries()) {
      rows.push({ ...visit, day: day.offset + 1, number: index + 1 });
    }
  }
  for (const [index, visit] of (trip.pendingVisits ?? []).entries()) {
    rows.push({ ...visit, number: index + 1 });
  }
  return rows;
}

// Compare by stable IDs, but store only historical ordinals. A bulk edit
// groups equivalent operations using the first affected item and a count.
function differences(before, next, operation, reviewedVisitId) {
  const groups = new Map();
  function add(item, action, number, day) {
    const key = item + '/' + action;
    const prior = groups.get(key);
    if (prior) prior.count = (prior.count ?? 1) + 1;
    else groups.set(key, { item, operation: action, ...(number && { number }), ...(day && { day }) });
  }
  const routeAction = { approve: 'approved', approveDelay: 'approved', undo: 'undone',
    reschedule: 'rescheduled', restoreItinerary: 'restored' }[operation];
  if (changed(before, next, ['title', 'startDate', 'endDate']) || before.days.length !== next.days.length) {
    add('trip', 'edited');
  }
  let privateEdit = changed(before, next, ['planning', 'destinations', 'checklist', 'budgetMinor', 'forecastSettings',
    'wrapUp', 'reconciliation', 'participants', 'currency', 'selectedScenario']);
  const prior = new Map(visits(before).map(row => [row.visitId, row]));
  const facts = new Map((before.visitFacts ?? []).map(row => [row.visitId, row]));
  const updated = new Map((next.visitFacts ?? []).map(row => [row.visitId, row]));
  const sameDay = [];
  for (const row of visits(next)) {
    const fact = facts.get(row.visitId);
    const confirmed = updated.get(row.visitId);
    if (confirmed && !fact) add('visit', 'completed', row.number, row.day);
    else if (fact && !confirmed) add('visitRecord', 'removed', row.number, row.day);
    else if (fact) {
      if (fact.actualDate !== confirmed.actualDate) add('visitRecord', 'edited', row.number, row.day);
      if (fact.note !== confirmed.note) privateEdit = true;
    }
    const old = prior.get(row.visitId);
    prior.delete(row.visitId);
    if (!old) {
      add('visit', routeAction ?? 'added', row.number, row.day);
      continue;
    }
    if (old.day !== row.day) add('visit', routeAction ?? 'moved', row.number, row.day);
    else if (changed(old, row, ['name', 'location', 'city', 'timeZone', 'time', 'durationMinutes', 'mode', 'fixed'])) {
      add('visit', routeAction ?? 'edited', row.number, row.day);
    } else if (old.number !== row.number) sameDay.push(row);
    if (old.note !== row.note) privateEdit = true;
    if (old.estimateMinor !== row.estimateMinor) add('estimate', routeAction ?? 'edited', row.number, row.day);
  }
  for (const row of prior.values()) add('visit', routeAction ?? 'removed', row.number, row.day);
  // Adding or removing a stop also shifts the remaining ordinal positions.
  if (sameDay.length && ![...groups.values()].some(change => change.item === 'visit')) {
    const target = reviewedVisitId ?? next.routeUndo?.visitId ?? (operation === 'undo' && before.routeUndo?.visitId);
    const moved = sameDay.find(item => item.visitId === target);
    // Without an explicit target a bulk reorder can only identify the
    // set of changed positions. Count them together instead of guessing.
    for (const row of moved ? [moved] : sameDay) add('visit', routeAction ?? 'moved', row.number, row.day);
  }

  function compare(field, id, item, visible) {
    const old = new Map((before[field] ?? []).map((value, index) => [value[id], { value, number: index + 1 }]));
    for (const [index, value] of (next[field] ?? []).entries()) {
      const row = old.get(value[id]);
      old.delete(value[id]);
      if (!row) add(item, 'added', index + 1);
      else if (changed(row.value, value, visible)) add(item, field === 'settlements' ? 'reversed' : 'edited', index + 1);
      else if (canonical(row.value) !== canonical(value)) privateEdit = true;
    }
    for (const row of old.values()) add(item, 'removed', row.number);
  }
  compare('expenses', 'expenseId', 'payment', ['dayId', 'description', 'amountMinor', 'date', 'payerId',
    'allocations', 'budgetOwnerId', 'beneficiaryIds', 'reimburse']);
  compare('reservations', 'reservationId', 'reservationRecord', ['dayId', 'visitId', 'status', 'date', 'time', 'timeZone']);
  compare('settlements', 'settlementId', 'settlement', ['reversed']);
  if (!groups.size || privateEdit) add('details', 'edited');
  return [...groups.values()];
}

export function revisionActivity(scope, next, previous, operation) {
  const initial = operation === 'migration' ? 'shared' : operation === 'restore' ? 'restored' : 'created';
  const changes = previous ? differences(previous, next, operation, scope.reviewedVisitId) : [{ item: 'trip', operation: initial }];
  return append(scope, next.revision, changes);
}

export function historyPage(scope, input) {
  requireFields(input, ['topic', 'before']);
  const { topic, before } = input;
  check(['all', 'itinerary', 'spending', 'reservations', 'private'].includes(topic));
  check(before === null || validKey(before));
  const owner = scope.role === 'owner';
  const available = ['all', 'itinerary'];
  for (const key of ['spending', 'reservations']) {
    if (owner || scope.permissions[key] === true) available.push(key);
  }
  if (owner) available.push('private');
  const entries = [];
  let found = before === null;
  let last = null;
  for (const { key, revision, at, author, changes } of read(scope.activity)) {
    const visible = changes.filter(({ item }) => (owner || !ownerOnly.has(item)) && available.includes(topics[item])
      && (topic === 'all' || topic === topics[item]));
    if (!visible.length) continue;
    if (!found) {
      found = key === before;
      continue;
    }
    if (entries.length === pageSize) return { topics: available, entries, next: last };
    entries.push({ revision, at, author, changes: visible });
    last = key;
  }
  if (!found) throw new Error('Trip history changed. Reload the latest entries.');
  return { topics: available, entries, next: null };
}
