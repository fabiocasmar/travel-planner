// The private registry is already read for authorization and updated on
// every revision. A bounded string keeps the log out of Firestore's nested
// indexes, the public marker, trip backups and the offline day.
import { randomUUID } from 'node:crypto';
import { canonical, requireFields } from '../src/domain/validation.mjs';

const maxEntries = 50;
// Budget the visible portions of a mixed revision separately. The total
// stays within the registry's original 32 KiB allowance.
const limits = { itinerary: 9216, spending: 9216, reservations: 9216, private: 5120 };
const maxBytes = 32768;
const maxStoredRows = maxEntries * Object.keys(limits).length;
const pageSize = 8;
const topics = {
  trip: 'itinerary', visit: 'itinerary', visitRecord: 'itinerary',
  payment: 'spending', estimate: 'spending', settlement: 'spending',
  reservationRecord: 'reservations', access: 'private', details: 'private', history: 'private',
};
const ownerOnly = new Set(['settlement', 'details', 'access', 'history']);
const actions = [
  'created', 'shared', 'restored', 'added', 'removed', 'edited', 'moved', 'completed',
  'reversed', 'approved', 'undone', 'rescheduled', 'invited', 'joined', 'revoked', 'linked', 'unlinked',
];
const positive = value => Number.isSafeInteger(value) && value > 0;
const validKey = value => typeof value === 'string' && /^[a-f0-9-]{36}$/.test(value);

function check(value) {
  if (!value) throw new TypeError('Invalid activity history.');
}

// Reads reject untrusted data. An authorized mutation can recover known
// changes from an older or newer log, without copying unknown fields.
function read(activity, repair = false) {
  if (activity === undefined) return { entries: [], omitted: false };
  let omitted = false;
  function validated(work) {
    try { return work(); }
    catch (error) {
      if (!repair || !(error instanceof TypeError || error instanceof SyntaxError)) throw error;
      omitted = true;
      return undefined;
    }
  }
  const rows = validated(() => {
    check(typeof activity === 'string' && Buffer.byteLength(activity) <= maxBytes);
    const data = JSON.parse(activity);
    check(Array.isArray(data) && (repair || data.length <= maxStoredRows));
    return data;
  });
  const entries = [];
  const keys = new Set();
  for (const row of rows ?? []) {
    const valid = validated(() => {
      requireFields(row, ['key', 'revision', 'at', 'author', 'changes']);
      check(validKey(row.key) && !keys.has(row.key) && (row.revision === null || positive(row.revision))
        && Number.isSafeInteger(row.at) && row.at >= 0 && row.at <= 8640000000000000
        && ['owner', 'editor', 'viewer'].includes(row.author));
      check(Array.isArray(row.changes) && row.changes.length);
      return true;
    });
    if (!valid) continue;
    const changes = row.changes.filter(detail => validated(() => {
      const fields = ['number', 'day', 'count'].filter(field => Object.hasOwn(detail, field));
      requireFields(detail, ['item', 'operation', ...fields]);
      check(typeof detail.item === 'string' && Object.hasOwn(topics, detail.item)
        && fields.every(field => positive(detail[field])));
      check(detail.item === 'history' ? detail.operation === 'omitted' : actions.includes(detail.operation));
      return true;
    }));
    if (!changes.length) continue;
    keys.add(row.key);
    entries.push({ ...row, changes });
  }
  return { entries, omitted };
}

// Settlements appear under Spending for the owner, but must never
// compete for retention with payments visible to spending guests.
const visibility = ({ item }) => ownerOnly.has(item) ? 'private' : topics[item];

function retained(entries) {
  const remaining = new Map(Object.entries(limits).map(([name, bytes]) =>
    [name, { bytes: bytes - 1, rows: maxEntries }]));
  const result = [];
  for (const entry of entries) {
    const groups = Map.groupBy(entry.changes, visibility);
    for (const [name, changes] of groups) {
      const budget = remaining.get(name);
      // Charge the complete header and array separator independently.
      // A private detail must never change the cost of a visible row.
      const cost = Buffer.byteLength(JSON.stringify({ ...entry, changes })) + 1;
      if (!budget.rows || cost > budget.bytes) {
        budget.rows = 0;
        groups.delete(name);
      } else {
        budget.bytes -= cost;
        budget.rows--;
      }
    }
    if (groups.size) {
      const changes = entry.changes.filter(change => groups.has(visibility(change)));
      result.push({ ...entry, changes });
    }
  }
  return result;
}

function append({ activity, role, now = Date.now }, revision, changes) {
  // Ordering follows serialized commits, including ties and clock skew.
  const prior = read(activity, true);
  if (prior.omitted) changes = [...changes, { item: 'history', operation: 'omitted' }];
  const entry = { key: randomUUID(), revision, author: role, at: now(), changes };
  const entries = retained([entry, ...prior.entries]);
  check(entries[0]?.changes.length === changes.length);
  const encoded = JSON.stringify(entries);
  read(encoded);
  return encoded;
}

export function recordAccess(scope, operation) {
  const activity = append(scope, null, [{ item: 'access', operation }]);
  scope.tx.update(scope.db.collection('tripAccess').doc(scope.trip.id), { activity });
}

// Older records omit optional booleans that project to false. Compare
// their displayed values so normalizing a record never consumes history.
const comparable = (row, key) => key === 'fixed' || key === 'reimburse' ? Boolean(row[key]) : row[key] ?? null;
const changed = (before, after, fields) =>
  fields.some(key => before[key] !== after[key]
    && canonical(comparable(before, key)) !== canonical(comparable(after, key)));

// Treat fields outside the item projection as private, including fields
// added by future planners. Never store their names or values in the log.
function privateChange(before, after, classified) {
  const fields = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const key of classified) fields.delete(key);
  return changed(before, after, [...fields]);
}

const tripFields = ['title', 'startDate', 'endDate'];
const visitFields = ['name', 'location', 'city', 'timeZone', 'time', 'durationMinutes', 'mode', 'fixed'];
const pendingFields = ['name'];
const classifiedPending = [...pendingFields, 'dayId', 'day', 'number', 'visitId'];
const classifiedVisit = [...visitFields, 'dayId', 'day', 'number', 'visitId', 'estimateMinor'];
const classifiedTrip = [...tripFields, 'days', 'pendingVisits', 'visitFacts', 'expenses', 'reservations', 'settlements',
  'tripId', 'revision', 'routeRevision', 'factsRevision', 'currentVersionId', 'routeUndo', 'proposalUndo', 'proposalReceipts'];

function visits(trip) {
  const rows = [];
  for (const day of trip.days) {
    for (const [index, visit] of day.visits.entries()) {
      rows.push({ ...visit, dayId: day.dayId, day: day.offset + 1, number: index + 1 });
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
  // An approved destination is already recorded as a trip edit. A
  // manual change of destinations stays private to the owner.
  const pollDestination = operation === 'applyPoll' && changed(before, next, ['destinations']);
  if (changed(before, next, tripFields) || pollDestination
      || before.days.length !== next.days.length
      || before.days.some((day, index) => day.dayId !== next.days[index].dayId)) {
    add('trip', 'edited');
  }
  let privateEdit = privateChange(before, next, pollDestination ? [...classifiedTrip, 'destinations'] : classifiedTrip);
  const original = visits(before);
  const prior = new Map(original.map(row => [row.visitId, row]));
  const facts = new Map((before.visitFacts ?? []).map(row => [row.visitId, row]));
  const updated = new Map((next.visitFacts ?? []).map(row => [row.visitId, row]));
  const retained = new Map(), described = new Set();
  for (const row of visits(next)) {
    const fact = facts.get(row.visitId);
    const confirmed = updated.get(row.visitId);
    if (confirmed && !fact) add('visit', 'completed', row.number, row.day);
    else if (fact && !confirmed) add('visitRecord', 'removed', row.number, row.day);
    else if (fact) {
      if (fact.actualDate !== confirmed.actualDate) add('visitRecord', 'edited', row.number, row.day);
      privateEdit ||= privateChange(fact, confirmed, ['visitId', 'actualDate']);
    }
    const old = prior.get(row.visitId);
    prior.delete(row.visitId);
    if (!old) {
      add('visit', routeAction ?? 'added', row.number, row.day);
      if (row.estimateMinor != null && row.day) add('estimate', routeAction ?? 'added', row.number, row.day);
      continue;
    }
    const moved = old.dayId !== row.dayId;
    if (moved) add('visit', routeAction ?? 'moved', row.number, row.day);
    else retained.set(row.visitId, row);
    // A reviewed route operation describes the whole change once. A planner
    // save can both move a stop across days and edit visible fields.
    // Pending exposes names and order only. A move through Pending must
    // not disclose a hidden time or price change on the same revision.
    const scheduled = old.day && row.day;
    if (!(moved && routeAction) && changed(old, row, scheduled ? visitFields : pendingFields)) {
      add('visit', routeAction ?? 'edited', row.number, row.day);
      if (routeAction) described.add(row.visitId);
    }
    privateEdit ||= privateChange(old, row, scheduled ? classifiedVisit : classifiedPending);
    if (scheduled && (old.estimateMinor ?? null) !== (row.estimateMinor ?? null)) {
      add('estimate', routeAction ?? 'edited', row.number, row.day);
    }
  }
  for (const row of prior.values()) {
    add('visit', routeAction ?? 'removed', row.number, row.day);
    if (row.estimateMinor != null && row.day) add('estimate', routeAction ?? 'removed', row.number, row.day);
  }
  // Compare relative order within each retained day. A calendar edit
  // can shift the day number without moving any of its stops.
  const previousOrder = Map.groupBy(original.filter(row => retained.has(row.visitId)), row => row.dayId);
  const sameDay = [];
  for (const [dayId, rows] of Map.groupBy(retained.values(), row => row.dayId)) {
    const previous = previousOrder.get(dayId);
    for (const [i, row] of rows.entries()) {
      if (previous[i].visitId !== row.visitId) sameDay.push(row);
    }
  }
  if (sameDay.length) {
    // An old inverse can outlive unrelated planner edits. Only the
    // operation that created or consumed it identifies a single stop.
    let target;
    if (operation === 'approve') target = reviewedVisitId;
    if (operation === 'move') target = next.routeUndo?.visitId;
    if (operation === 'undo' && !before.proposalUndo) target = before.routeUndo?.visitId;
    const moved = sameDay.find(item => item.visitId === target);
    // Without an explicit target a bulk reorder can only identify the
    // set of changed positions. Count them together instead of guessing.
    for (const row of moved ? [moved] : sameDay) {
      if (!described.has(row.visitId)) add('visit', routeAction ?? 'moved', row.number, row.day);
    }
  }

  function compare(field, id, item, visible) {
    const old = new Map((before[field] ?? []).map((value, index) => [value[id], { value, number: index + 1 }]));
    for (const [index, value] of (next[field] ?? []).entries()) {
      const row = old.get(value[id]);
      old.delete(value[id]);
      if (!row) add(item, 'added', index + 1);
      else {
        if (changed(row.value, value, visible)) add(item, field === 'settlements' ? 'reversed' : 'edited', index + 1);
        privateEdit ||= privateChange(row.value, value, [id, ...visible]);
      }
    }
    for (const row of old.values()) add(item, 'removed', row.number);
  }
  compare('expenses', 'expenseId', 'payment', ['dayId', 'description', 'amountMinor', 'date', 'payerId',
    'allocations', 'budgetOwnerId', 'beneficiaryIds', 'reimburse']);
  compare('reservations', 'reservationId', 'reservationRecord', ['dayId', 'visitId', 'status', 'date', 'time', 'timeZone']);
  compare('settlements', 'settlementId', 'settlement', ['reversed']);
  if (privateEdit) add('details', 'edited');
  return [...groups.values()];
}

export function revisionActivity(scope, next, previous, operation) {
  const initial = operation === 'migration' ? 'shared' : operation === 'restore' ? 'restored' : 'created';
  const changes = previous ? differences(previous, next, operation, scope.reviewedVisitId) : [{ item: 'trip', operation: initial }];
  if (scope.clearedLinks) {
    changes.push({ item: 'access', operation: 'unlinked', ...(scope.clearedLinks > 1 && { count: scope.clearedLinks }) });
  }
  // An unchanged save can still advance the revision or replace undo
  // metadata. Preserve the exact log, including cursors and old entries.
  return changes.length ? append(scope, next.revision, changes) : scope.activity;
}

export function historyPage(scope, input) {
  requireFields(input, ['topic', 'before']);
  const { topic, before } = input;
  check(['all', 'itinerary', 'spending', 'reservations', 'private'].includes(topic));
  check(before === null || validKey(before));
  const owner = scope.role === 'owner';
  const available = ['all', 'itinerary'];
  // Recheck the current spending grant on every page, including older
  // events recorded before sharing balances required explicit approval.
  if (owner || (scope.permissions.spending === true && scope.permissions.spendingVersion === 2)) available.push('spending');
  if (owner || scope.permissions.reservations === true) available.push('reservations');
  if (owner) available.push('private');
  const entries = [];
  let found = before === null;
  let last = null, matches = 0;
  // Apply the same budgets on legacy reads before the first upgraded
  // mutation. Limit each filter only after checking current permissions.
  for (const { key, revision, at, author, changes } of retained(read(scope.activity).entries)) {
    const visible = changes.filter(({ item }) => (owner || !ownerOnly.has(item)) && available.includes(topics[item])
      && (topic === 'all' || topic === topics[item]));
    if (!visible.length) continue;
    if (++matches > maxEntries) break;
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
