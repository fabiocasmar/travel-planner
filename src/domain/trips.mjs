import { validateReconciliation } from './receipts.mjs';
import { validateTasks } from './checklist.mjs';
import { validateRouteData } from './route-data.mjs';
import { netExpenses, validateReservations } from './reserved-stops.mjs';
import { paymentTargets, validateForecastSettings } from './forecast.mjs';
import { normalizeMode } from './transport.mjs';
import { requiredText, requireFields, validateId } from './validation.mjs';

const currencies = new Set(Intl.supportedValuesOf('currency'));
const dayMs = 86_400_000;
export const stages = Object.freeze(['Dreaming', 'Exploring', 'Planning', 'Preparing', 'Traveling', 'Completed']);
const newId = () => crypto.randomUUID();
const nonnegative = n => Number.isSafeInteger(n) && n >= 0;

function check(condition, message = 'Invalid trip data.') {
  if (!condition) throw new TypeError(message);
}

function label(value, limit = 150) {
  check(typeof value === 'string' && value.length <= limit, 'Invalid or oversized text field.');
  return value.trim();
}

// UTC is only the arithmetic frame for local calendar labels, never a visit time.
function midnight(value) {
  const time = Date.parse(value + 'T00:00:00Z');
  check(typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && value >= '0001' && Number.isFinite(time) && dateAt(time, 0) === value, 'Choose a valid calendar date.');
  return time;
}

function dateAt(start, offset) {
  if (start === undefined) return '';
  return new Date(start + offset * dayMs).toISOString().slice(0, 10);
}

export function endDateFor(startDate, length) {
  check(nonnegative(length) && length > 0 && length <= 36600, 'Add an end date or choose an approximate length.');
  return dateAt(midnight(startDate), length - 1);
}

function calendar(startDate, endDate, relativeDays = 0) {
  if (startDate === '' && endDate === '') {
    check(nonnegative(relativeDays) && relativeDays <= 36600, 'Choose a valid number of days.');
    return { length: relativeDays };
  }
  check(startDate && endDate, 'Choose both dates or leave both blank.');
  const start = midnight(startDate);
  const length = 1 + (midnight(endDate) - start) / dayMs;
  check(length >= 1, 'The return date cannot precede the start date.');
  check(length <= 36600, 'Choose a shorter date range.');
  return { start, length };
}

export function planningOf(trip) {
  return trip?.planning ?? {
    stage: trip?.startDate ? 'Planning' : 'Dreaming',
    timeWindow: '', notes: '', archived: false,
  };
}

export { parseAmount } from './money.mjs';

function present(record, optional) {
  return optional.filter(key => Object.hasOwn(record, key));
}

function validateVisit(visit, currency) {
  requireFields(visit, ['visitId', 'placeId', 'name', 'location', 'city', 'timeZone', 'mode',
    ...present(visit, ['time', 'durationMinutes', 'fixed', 'estimateMinor', 'note'])]);
  if ('time' in visit) check(typeof visit.time === 'string' && (!visit.time || /^([01]\d|2[0-3]):[0-5]\d$/.test(visit.time)),
    'Enter a valid local time.');
  if (visit.durationMinutes != null) check(Number.isInteger(visit.durationMinutes)
    && visit.durationMinutes > 0 && visit.durationMinutes <= 1440, 'Duration must be 1–1440 minutes.');
  if ('fixed' in visit) check(typeof visit.fixed === 'boolean');
  if (visit.fixed) check(visit.time && visit.durationMinutes, 'Set the time and duration of a fixed activity.');
  if (visit.estimateMinor != null) check(currency && nonnegative(visit.estimateMinor), 'Enter a valid estimate.');
  if ('note' in visit) label(visit.note, 2000);
  requiredText(visit.name, 200);
  label(visit.location, 300);
  label(visit.city);
  label(visit.mode, 60);
  const zone = label(visit.timeZone, 100);
  if (zone) {
    check(!/^[+-]/.test(zone), 'Choose a named time zone.');
    try {
      new Intl.DateTimeFormat('en', { timeZone: zone });
    } catch {
      throw new TypeError('Choose a valid time zone.');
    }
  }
}

export const sharedFund = 'shared-fund';
const expenseFields = ['expenseId', 'dayId', 'description', 'amountMinor', 'payerId', 'budgetOwnerId', 'date'];
export const expenseCategories = ['Activities', 'Meals', 'Transport', 'Other'];
const extraExpenseFields = ['category', 'allocations', 'beneficiaryIds', 'reimburse', 'plannedItemId', 'isDeposit', 'depositId'];

export function allocationsOf(expense) {
  return expense.allocations ?? [{ budgetOwnerId: expense.budgetOwnerId, amountMinor: expense.amountMinor }];
}

export function trackedDebts(expenses) {
  const debts = [];
  for (const expense of expenses) {
    if (!expense.reimburse) continue;
    for (const { budgetOwnerId, amountMinor } of allocationsOf(expense)) {
      if (budgetOwnerId !== expense.payerId && amountMinor) {
        debts.push({ fromId: budgetOwnerId, toId: expense.payerId, amountMinor });
      }
    }
  }
  return debts;
}

// A positive balance is money to receive. Accumulate exactly before
// narrowing so a valid large payment can be offset by a repayment.
export function balanceAccounts(trip, debts) {
  const byId = new Map(trip.participants.map(({ id }) => [id, 0n]));
  function transfer({ fromId, toId, amountMinor }, sign) {
    const amount = BigInt(amountMinor) * sign;
    byId.set(fromId, byId.get(fromId) - amount);
    byId.set(toId, byId.get(toId) + amount);
  }
  for (const debt of debts) transfer(debt, 1n);
  for (const item of trip.settlements ?? []) if (!item.reversed) transfer(item, -1n);
  return Array.from(byId, ([id, minor]) => {
    const balanceMinor = Number(minor);
    check(Number.isSafeInteger(balanceMinor), 'Balance is too large.');
    return { id, balanceMinor };
  });
}

function validatePayment(expense, people) {
  const validOwner = id => people.has(id) || id === sharedFund;
  if ('category' in expense) check(expenseCategories.includes(expense.category), 'Choose an expense category.');
  check(validOwner(expense.payerId), 'Choose a valid payer.');
  if (Object.hasOwn(expense, 'allocations')) {
    check(Array.isArray(expense.allocations) && expense.allocations.length, 'Choose at least one budget.');
    const owner = expense.allocations.length === 1 ? expense.allocations[0].budgetOwnerId : null;
    check(expense.budgetOwnerId === owner);
  }
  const owners = new Set();
  let allocated = 0;
  for (const part of allocationsOf(expense)) {
    requireFields(part, ['budgetOwnerId', 'amountMinor']);
    check(validOwner(part.budgetOwnerId) && !owners.has(part.budgetOwnerId) && nonnegative(part.amountMinor),
      'Each share needs a unique budget and a valid amount.');
    owners.add(part.budgetOwnerId);
    allocated += part.amountMinor;
  }
  check(allocated === expense.amountMinor, 'Shares must add up to the payment amount.');
  if (Object.hasOwn(expense, 'beneficiaryIds')) {
    const ids = expense.beneficiaryIds;
    check(Array.isArray(ids) && ids.length && new Set(ids).size === ids.length && ids.every(id => people.has(id)),
      'Choose valid travelers for this purchase.');
  }
  for (const key of ['isDeposit', 'reimburse']) {
    if (Object.hasOwn(expense, key)) check(typeof expense[key] === 'boolean');
  }
  if (expense.reimburse) {
    check(expense.payerId !== sharedFund && !owners.has(sharedFund),
      'Shared funds do not create personal debts.');
  }
}

function validateVisitHistory(trip, visits, dayIds) {
  if ('visitFacts' in trip) {
    check(Array.isArray(trip.visitFacts));
    const completed = new Set();
    for (const fact of trip.visitFacts) {
      requireFields(fact, ['visitId', 'actualDate', 'plannedDate', 'note']);
      check(visits.has(fact.visitId) && !completed.has(fact.visitId));
      completed.add(fact.visitId);
      midnight(fact.actualDate);
      if (fact.plannedDate !== '') midnight(fact.plannedDate);
      label(fact.note, 2000);
    }
  }
  if ('routeUndo' in trip) {
    const undo = trip.routeUndo;
    requireFields(undo, ['versionId', 'routeRevision', 'visitId', 'dayId', 'index', 'previous',
      ...present(undo, ['previousRouteData'])]);
    check(undo.versionId === trip.currentVersionId && undo.routeRevision === trip.routeRevision);
    check(visits.has(undo.visitId) && nonnegative(undo.index));
    check(undo.dayId === null || dayIds.has(undo.dayId));
    if (Object.hasOwn(undo, 'previousRouteData')) {
      check(undo.previous !== null);
      if (undo.previousRouteData !== null) {
        validateRouteData({ routeData: undo.previousRouteData, currency: trip.currency }, dayIds, visits);
      }
    }
    if (undo.previous !== null) {
      validateVisit(undo.previous, trip.currency);
      check(undo.previous.visitId === undo.visitId && undo.previous.placeId === visits.get(undo.visitId).placeId);
    }
  }
}

function validateProposalHistory(trip) {
  const keys = new Set();
  if ('proposalReceipts' in trip) {
    check(Array.isArray(trip.proposalReceipts));
    for (const receipt of trip.proposalReceipts) {
      requireFields(receipt, ['key', 'digest', 'versionId', 'routeRevision']);
      check(!keys.has(validateId(receipt.key)));
      keys.add(receipt.key);
      validateId(receipt.versionId);
      check(typeof receipt.digest === 'string' && /^[a-f0-9]{64}$/.test(receipt.digest));
      check(nonnegative(receipt.routeRevision) && receipt.routeRevision <= trip.routeRevision);
    }
  }
  if (!('proposalUndo' in trip)) return;
  const undo = trip.proposalUndo;
  requireFields(undo, ['parentVersionId', 'versionId', 'routeRevision', 'previous']);
  check(!trip.routeUndo && undo.versionId === trip.currentVersionId && undo.routeRevision === trip.routeRevision);
  check(trip.proposalReceipts?.some(receipt => receipt.versionId === undo.versionId &&
    receipt.routeRevision === undo.routeRevision));
  check(validateId(undo.parentVersionId) !== undo.versionId);
  const prior = undo.previous;
  requireFields(prior, ['days', ...present(prior, ['pendingVisits', 'routeData'])]);
  // Reuse the versioned trip validator without nesting history, payments or
  // references that might have been added after the previous route.
  const previous = createTripForValidation(trip);
  validateTrip({ ...previous, currentVersionId: undo.parentVersionId, ...prior });
  check(prior.days.every((day, index) => day.dayId === trip.days[index]?.dayId));
  const current = new Map([...trip.days.flatMap(day => day.visits), ...(trip.pendingVisits ?? [])]
    .map(visit => [visit.visitId, visit]));
  for (const visit of [...prior.days.flatMap(day => day.visits), ...(prior.pendingVisits ?? [])]) {
    check(current.get(visit.visitId)?.placeId === visit.placeId);
  }
  const locked = route => [
    ...route.days.flatMap(day => day.visits.filter(v => v.fixed).map(v => [day.dayId, v])),
    ...(route.pendingVisits ?? []).filter(v => v.fixed).map(v => [null, v]),
  ].map(([dayId, visit]) => [dayId, Object.entries(visit).sort(([a], [b]) => a.localeCompare(b))]);
  check(JSON.stringify(locked(prior)) === JSON.stringify(locked(trip)));
}

function createTripForValidation(trip) {
  const { tripId, title, destinations, startDate, endDate, currency, participants } = trip;
  return { tripId, title, destinations, startDate, endDate, currency, participants,
    revision: 0, routeRevision: 0, factsRevision: 0, expenses: [], budgetMinor: null };
}

// A backup must pass exactly the same checks as a write from the local editor.
export function validateTrip(trip) {
  requireFields(trip, [
    'tripId', 'revision', 'title', 'destinations', 'startDate', 'endDate', 'currency', 'budgetMinor',
    'participants', 'days', 'expenses', 'currentVersionId', 'routeRevision', 'factsRevision',
    ...present(trip, ['visitFacts', 'pendingVisits', 'routeUndo', 'planning', 'forecastSettings', 'routeData', 'proposalUndo', 'proposalReceipts', 'reservations', 'checklist', 'wrapUp', 'selectedScenario', 'reconciliation', 'settlements']),
  ]);
  if (Object.hasOwn(trip, 'selectedScenario')) {
    requireFields(trip.selectedScenario, ['scenarioId', 'revisionId']);
    validateId(trip.selectedScenario.scenarioId);
    validateId(trip.selectedScenario.revisionId);
  }
  // Version 1 backups written before idea planning have no planning record.
  if (Object.hasOwn(trip, 'planning')) {
    requireFields(trip.planning, ['stage', 'timeWindow', 'notes', 'archived']);
    check(stages.includes(trip.planning.stage) && typeof trip.planning.archived === 'boolean');
    label(trip.planning.timeWindow, 200);
    label(trip.planning.notes, 4000);
  }
  if ('wrapUp' in trip) {
    requireFields(trip.wrapUp, ['reflection']);
    label(trip.wrapUp.reflection, 4000);
  }
  const ids = new Set();
  function register(id) {
    check(!ids.has(validateId(id)), 'Duplicate trip record ID.');
    ids.add(id);
    return id;
  }
  register(trip.tripId);
  register(trip.currentVersionId);
  check([trip.revision, trip.routeRevision, trip.factsRevision].every(nonnegative));
  requiredText(trip.title, 200);
  check(Array.isArray(trip.destinations));
  for (const destination of trip.destinations) requiredText(destination, 150);
  check(trip.currency === '' || currencies.has(trip.currency), 'Select a valid currency.');
  check(trip.budgetMinor === null || (trip.currency && nonnegative(trip.budgetMinor)),
    'Choose a currency and enter a valid budget.');

  check(Array.isArray(trip.participants) && trip.participants.length);
  const people = new Set();
  for (const person of trip.participants) {
    const hasBudget = Object.hasOwn(person, 'budgetMinor');
    requireFields(person, hasBudget ? ['id', 'name', 'budgetMinor'] : ['id', 'name']);
    check(!hasBudget || (trip.currency && nonnegative(person.budgetMinor)), 'Enter a valid personal budget.');
    check(person.id !== sharedFund);
    people.add(register(person.id));
    label(person.name, 100);
  }
  check(Array.isArray(trip.days));
  const { start, length } = calendar(trip.startDate, trip.endDate, trip.days.length);
  check(trip.days.length === length);
  const dayIds = new Set();
  const places = new Set();
  const visits = new Map();
  function registerVisit(visit) {
    validateVisit(visit, trip.currency);
    visits.set(register(visit.visitId), visit);
    places.add(validateId(visit.placeId));
  }
  for (const [offset, day] of trip.days.entries()) {
    requireFields(day, ['dayId', 'offset', 'date', 'visits']);
    dayIds.add(register(day.dayId));
    check(day.offset === offset && day.date === dateAt(start, offset) && Array.isArray(day.visits));
    for (const visit of day.visits) registerVisit(visit);
  }
  if ('pendingVisits' in trip) {
    check(Array.isArray(trip.pendingVisits));
    for (const visit of trip.pendingVisits) registerVisit(visit);
  }
  validateVisitHistory(trip, visits, dayIds);
  if ('routeData' in trip) validateRouteData(trip, dayIds, visits);
  for (const id of places) register(id);
  check(Array.isArray(trip.expenses));
  const payments = new Map(trip.expenses.map(item => [item.expenseId, item]));
  const appliedDeposits = new Set();
  let spent = 0;
  for (const expense of trip.expenses) {
    requireFields(expense, [...expenseFields, ...extraExpenseFields.filter(key => Object.hasOwn(expense, key))]);
    register(expense.expenseId);
    check(dayIds.has(expense.dayId) && trip.startDate, 'Choose trip dates before recording a payment.');
    requiredText(expense.description, 300);
    check(trip.currency && nonnegative(expense.amountMinor) && expense.amountMinor > 0,
      'Choose a currency and enter a positive expense.');
    spent += expense.amountMinor;
    check(nonnegative(spent), 'Total spending is too large.');
    validatePayment(expense, people);
    if (Object.hasOwn(expense, 'plannedItemId')) {
      check(visits.has(expense.plannedItemId), 'Keep the activity linked to this payment or unlink it first.');
    }
    if (Object.hasOwn(expense, 'depositId')) {
      const deposit = payments.get(expense.depositId);
      check(!expense.isDeposit && deposit?.isDeposit === true && !appliedDeposits.has(expense.depositId),
        'Choose an existing deposit that has not been applied.');
      check(!deposit.plannedItemId || !expense.plannedItemId || deposit.plannedItemId === expense.plannedItemId,
        'Link the payment and its deposit to the same activity.');
      appliedDeposits.add(expense.depositId);
    }
    midnight(expense.date);
  }
  if ('reservations' in trip) {
    check(Array.isArray(trip.reservations));
    if (trip.reservations.length) validateReservations(trip, {
      register, midnight, dayIds, visits, people, payments, targets: paymentTargets(trip),
    });
  }
  if ('settlements' in trip) {
    check(Array.isArray(trip.settlements));
    // Later refunds and corrected expenses can change the direction of a
    // balance. Validate historical records independently of today's debts.
    for (const item of trip.settlements) {
      requireFields(item, ['settlementId', 'currency', 'fromId', 'toId', 'amountMinor', 'reversed']);
      register(item.settlementId);
      check(people.has(item.fromId) && people.has(item.toId) && item.fromId !== item.toId,
        'Keep both travelers linked to this settlement.');
      check(trip.currency && item.currency === trip.currency && nonnegative(item.amountMinor)
        && item.amountMinor > 0 && typeof item.reversed === 'boolean', 'Check the settlement amount and currency.');
    }
    balanceAccounts(trip, trackedDebts(netExpenses(trip)));
  }
  validateReconciliation(trip, { register, midnight, dayIds, people, payments, sharedFund });
  validateTasks(trip, register);
  validateForecastSettings(trip);
  validateProposalHistory(trip);
  return trip;
}

export function createTrip(input) {
  return updateTrip({
    tripId: newId(), revision: 0, title: '', destinations: [], startDate: '', endDate: '',
    currency: '', budgetMinor: null, participants: [{ id: newId(), name: '' }], days: [], expenses: [],
    currentVersionId: newId(), routeRevision: 0, factsRevision: 0,
  }, input);
}

export function advanceRoute(trip, undo) {
  trip.currentVersionId = newId();
  trip.routeRevision++;
  delete trip.routeUndo;
  delete trip.proposalUndo;
  if (undo) trip.routeUndo = { ...undo, versionId: trip.currentVersionId, routeRevision: trip.routeRevision };
}

// The editor submits names. Once money is linked, preserve existing IDs on a
// reorder and never guess which person was removed during a simultaneous rename.
function updateParticipants(trip, input) {
  const old = trip.participants;
  const names = (input.length ? input : ['']).map(name => label(name, 100));
  const byPosition = () => names.map((name, i) => ({ ...old[i], id: old[i]?.id ?? newId(), name }));
  if (!trip.expenses.length && !trip.settlements?.length && !trip.reconciliation?.length && !trip.reservations?.length && !trip.checklist?.some(t => t.ownerId) && old.every(person => person.budgetMinor == null)) return byPosition();

  const key = name => name.trim().normalize().toLowerCase();
  const before = old.map(person => key(person.name));
  const after = names.map(key);
  const current = new Map(old.map((person, i) => [before[i], person]));
  const kept = new Set(after);
  const sameLength = before.length === after.length;
  if (sameLength && after.every((name, i) => name === before[i])) return byPosition();

  const distinct = 'Give travelers distinct names in their current order before changing the group.';
  check(kept.size === names.length, distinct);
  if (sameLength && after.every((name, i) => name === before[i] || !current.has(name))) return byPosition();
  check(current.size === old.length, distinct);
  check(before.every(name => kept.has(name)) || after.every(name => current.has(name)),
    'Save name changes in the current order before adding, removing or reordering travelers.');

  const removed = new Set(old.filter((_, i) => !kept.has(before[i])).map(person => person.id));
  check(!old.some(person => removed.has(person.id) && person.budgetMinor != null),
    'Clear personal budgets before removing those travelers.');
  for (const expense of trip.expenses) {
    check(!removed.has(expense.payerId) && !expense.beneficiaryIds?.some(id => removed.has(id))
      && !allocationsOf(expense).some(part => removed.has(part.budgetOwnerId)),
    'Keep travelers linked to payments. Edit the payer, shares and beneficiaries before removing anyone.');
  }
  return names.map((name, i) => ({ ...(current.get(after[i]) ?? { id: newId() }), name }));
}

export function updateTrip(trip, input) {
  const next = structuredClone(trip);
  if (input.destinations !== undefined) next.destinations = input.destinations.map(d => requiredText(d, 150));
  for (const field of ['startDate', 'endDate', 'currency', 'budgetMinor']) {
    if (input[field] !== undefined) next[field] = input[field];
  }
  next.title = label(input.title ?? trip.title, 200) || next.destinations.join(', ');
  check(next.title, 'Add a trip title or destination.');
  check(!trip.reservations?.length || next.currency === trip.currency, 'Keep the currency used for reservations.');
  check(!trip.reconciliation?.length || next.currency === trip.currency, 'Keep the currency used for receipts.');
  check(!trip.expenses.length || next.currency === trip.currency, 'Keep the currency used for existing expenses.');
  if (trip.participants.some(person => person.budgetMinor != null)) {
    check(next.currency === trip.currency, 'Clear personal budgets before changing currency.');
  }
  if (next.currency !== trip.currency) {
    const routes = [trip.routeData, trip.routeUndo?.previousRouteData];
    check(!routes.some(data => data?.legs.some(leg => leg.estimateMinor != null)),
      'Keep the currency used for travel estimates.');
    const estimates = [...trip.days.flatMap(day => day.visits), ...(trip.pendingVisits ?? []), trip.routeUndo?.previous];
    check(!estimates.some(visit => visit?.estimateMinor != null), 'Keep the currency used for activity estimates.');
  }
  if (input.participants !== undefined) next.participants = updateParticipants(trip, input.participants);

  if (input.planning !== undefined) next.planning = structuredClone(input.planning);
  const { start, length } = calendar(next.startDate, next.endDate,
    input.relativeDays === undefined ? trip.days.length : input.relativeDays);
  const paidDays = new Set(trip.expenses.map(item => item.dayId));
  const lost = trip.days.slice(length).filter(day => day.visits.length || paidDays.has(day.dayId));
  if (lost.length) {
    const days = lost.map(day => day.offset + 1).join(', ');
    const fixed = lost.flatMap(day => day.visits.filter(v => v.fixed).map(v => v.name));
    const warning = fixed.length ? ' Fixed stops include ' + fixed.join(', ') + '.' : '';
    throw new TypeError('Shortening would remove activities or expenses on day(s) ' + days +
      '.' + warning + ' Keep these days or move the affected items first.');
  }
  next.days = Array.from({ length }, (_, offset) => ({
    dayId: trip.days[offset]?.dayId ?? newId(), offset, date: dateAt(start, offset),
    visits: next.days[offset]?.visits ?? [],
  }));
  if (next.routeData && length < trip.days.length) {
    const kept = new Set(next.days.map(day => day.dayId));
    for (const key of ['days', 'legs']) next.routeData[key] = next.routeData[key].filter(item => kept.has(item.dayId));
  }
  if (trip.title && (trip.days.length !== length || trip.startDate !== next.startDate || trip.endDate !== next.endDate
      || JSON.stringify(trip.destinations) !== JSON.stringify(next.destinations))) advanceRoute(next);
  return validateTrip(next);
}

function findDay(trip, dayId) {
  const day = trip.days.find(item => item.dayId === dayId);
  check(day, 'Select a day in this trip.');
  return day;
}

export function createVisit(input) {
  return {
    visitId: newId(), placeId: input.placeId ?? newId(), name: requiredText(input.name, 200),
    location: label(input.location ?? '', 300), city: label(input.city ?? ''),
    timeZone: label(input.timeZone ?? '', 100), mode: normalizeMode(label(input.mode ?? '', 60)),
    time: input.time ?? '', durationMinutes: input.durationMinutes ?? null, fixed: input.fixed ?? false,
    estimateMinor: input.estimateMinor ?? null, note: label(input.note ?? '', 2000),
  };
}

export function addVisit(trip, dayId, input, visitId) {
  const next = structuredClone(trip);
  const { visits } = findDay(next, dayId);
  const visit = createVisit(input);
  if (visitId) visit.visitId = validateId(visitId);
  visits.push(visit);
  advanceRoute(next, { visitId: visits.at(-1).visitId, dayId, index: visits.length - 1, previous: null });
  return validateTrip(next);
}

function payment(trip, dayId, input) {
  const day = findDay(trip, dayId);
  const record = {
    expenseId: input.expenseId ?? newId(), dayId, description: requiredText(input.description, 300),
    amountMinor: input.amountMinor, payerId: input.payerId ?? trip.participants[0].id,
    budgetOwnerId: input.budgetOwnerId ?? trip.participants[0].id, date: input.date ?? day.date,
  };
  for (const key of extraExpenseFields) {
    if (input[key] !== undefined) record[key] = structuredClone(input[key]);
  }
  if (record.allocations) {
    record.budgetOwnerId = record.allocations.length === 1 ? record.allocations[0].budgetOwnerId : null;
  }
  return record;
}

export function addExpense(trip, dayId, input) {
  const record = payment(trip, dayId, input);
  const previous = trip.expenses.find(item => item.expenseId === record.expenseId);
  if (previous) {
    // A retry is identified by the stable payment ID, never by matching amounts.
    const fields = [...expenseFields, ...extraExpenseFields];
    check(JSON.stringify(previous, fields) === JSON.stringify(record, fields),
      'This payment ID was already used. Edit the existing expense to correct it.');
    return trip;
  }
  const next = structuredClone(trip);
  next.expenses.push(record);
  return validateTrip(next);
}

export function correctExpense(trip, expenseId, changes) {
  const next = structuredClone(trip);
  const index = next.expenses.findIndex(item => item.expenseId === expenseId);
  check(index >= 0, 'Choose an existing payment.');
  const original = next.expenses[index];
  next.expenses[index] = payment(next, original.dayId, { ...original, ...changes, expenseId });
  return validateTrip(next);
}

export function toBackup(trip) {
  const copy = structuredClone(validateTrip(trip));
  for (const item of copy.reservations ?? []) {
    item.providerReference = '';
    delete item.cancellationPlanned;
  }
  return { kind: 'trip-backup', schemaVersion: 1, trip: copy };
}

export function fromBackup(envelope) {
  requireFields(envelope, ['kind', 'schemaVersion', 'trip']);
  check(envelope.kind === 'trip-backup' && envelope.schemaVersion === 1, 'Unsupported trip backup.');
  const trip = structuredClone(validateTrip(envelope.trip));
  for (const day of trip.days) {
    for (const visit of day.visits) visit.mode = normalizeMode(visit.mode);
  }
  for (const visit of trip.pendingVisits ?? []) visit.mode = normalizeMode(visit.mode);
  if (trip.routeUndo?.previous) trip.routeUndo.previous.mode = normalizeMode(trip.routeUndo.previous.mode);
  trip.revision = 0;
  return trip;
}
