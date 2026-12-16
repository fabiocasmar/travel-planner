import { normalizeMode } from './transport.mjs';
import { requiredText, requireFields, validateId } from './validation.mjs';

const currencies = new Set(Intl.supportedValuesOf('currency'));
const dayMs = 86_400_000;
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
  return new Date(start + offset * dayMs).toISOString().slice(0, 10);
}

function calendar(startDate, endDate) {
  if (startDate === '' && endDate === '') return { length: 0 };
  check(startDate && endDate, 'Choose both dates or leave both blank.');
  const start = midnight(startDate);
  const length = 1 + (midnight(endDate) - start) / dayMs;
  check(length >= 1, 'The return date cannot precede the start date.');
  check(length <= 36600, 'Choose a shorter date range.');
  return { start, length };
}

export function parseAmount(text, currency) {
  check(currencies.has(currency), 'Select a currency before entering an amount.');
  const format = new Intl.NumberFormat('en', { style: 'currency', currency });
  const digits = format.resolvedOptions().maximumFractionDigits;
  const value = label(text, 40);
  const [whole, fraction = ''] = value.split('.');
  check(/^\d+(?:\.\d+)?$/.test(value) && fraction.length <= digits,
    `Enter a nonnegative amount with up to ${digits} decimal places.`);
  const minor = Number(whole + fraction.padEnd(digits, '0'));
  check(nonnegative(minor), 'Amount is too large.');
  return minor;
}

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
    requireFields(undo, ['versionId', 'routeRevision', 'visitId', 'dayId', 'index', 'previous']);
    check(undo.versionId === trip.currentVersionId && undo.routeRevision === trip.routeRevision);
    check(visits.has(undo.visitId) && nonnegative(undo.index));
    check(undo.dayId === null || dayIds.has(undo.dayId));
    if (undo.previous !== null) {
      validateVisit(undo.previous, trip.currency);
      check(undo.previous.visitId === undo.visitId && undo.previous.placeId === visits.get(undo.visitId).placeId);
    }
  }
}

// A backup must pass exactly the same checks as a write from the local editor.
export function validateTrip(trip) {
  requireFields(trip, [
    'tripId', 'revision', 'title', 'destinations', 'startDate', 'endDate', 'currency', 'budgetMinor',
    'participants', 'days', 'expenses', 'currentVersionId', 'routeRevision', 'factsRevision',
    ...present(trip, ['visitFacts', 'pendingVisits', 'routeUndo']),
  ]);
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
    requireFields(person, ['id', 'name']);
    people.add(register(person.id));
    label(person.name, 100);
  }
  const { start, length } = calendar(trip.startDate, trip.endDate);
  check(Array.isArray(trip.days) && trip.days.length === length);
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
  for (const id of places) register(id);
  check(Array.isArray(trip.expenses));
  for (const expense of trip.expenses) {
    requireFields(expense, ['expenseId', 'dayId', 'description', 'amountMinor', 'payerId', 'budgetOwnerId', 'date']);
    register(expense.expenseId);
    check(dayIds.has(expense.dayId));
    requiredText(expense.description, 300);
    check(trip.currency && nonnegative(expense.amountMinor) && expense.amountMinor > 0,
      'Choose a currency and enter a positive expense.');
    check(people.has(expense.payerId) && people.has(expense.budgetOwnerId),
      'An expense refers to a traveler who is missing.');
    midnight(expense.date);
  }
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
  if (undo) trip.routeUndo = { ...undo, versionId: trip.currentVersionId, routeRevision: trip.routeRevision };
}

export function updateTrip(trip, input) {
  const next = structuredClone(trip);
  if (input.destinations !== undefined) next.destinations = input.destinations.map(d => requiredText(d, 150));
  for (const field of ['startDate', 'endDate', 'currency', 'budgetMinor']) {
    if (input[field] !== undefined) next[field] = input[field];
  }
  next.title = label(input.title ?? trip.title, 200) || next.destinations.join(', ');
  check(next.title, 'Add a trip title or destination.');
  check(!trip.expenses.length || next.currency === trip.currency, 'Keep the currency used for existing expenses.');
  if (next.currency !== trip.currency) {
    const estimates = [...trip.days.flatMap(day => day.visits), ...(trip.pendingVisits ?? []), trip.routeUndo?.previous];
    check(!estimates.some(visit => visit?.estimateMinor != null), 'Keep the currency used for activity estimates.');
  }
  if (input.participants !== undefined) {
    next.participants = (input.participants.length ? input.participants : ['']).map((name, index) => ({
      id: trip.participants[index]?.id ?? newId(), name: label(name, 100),
    }));
  }

  const { start, length } = calendar(next.startDate, next.endDate);
  const paidDays = new Set(trip.expenses.map(item => item.dayId));
  check(!trip.days.slice(length).some(day => day.visits.length || paidDays.has(day.dayId)),
    'Shortening the trip would remove activities or expenses. Keep those days in the date range.');
  next.days = Array.from({ length }, (_, offset) => ({
    dayId: trip.days[offset]?.dayId ?? newId(), offset, date: dateAt(start, offset),
    visits: next.days[offset]?.visits ?? [],
  }));
  if (trip.title && (trip.startDate !== next.startDate || trip.endDate !== next.endDate
      || JSON.stringify(trip.destinations) !== JSON.stringify(next.destinations))) advanceRoute(next);
  return validateTrip(next);
}

function findDay(trip, dayId) {
  const day = trip.days.find(item => item.dayId === dayId);
  check(day, 'Select a day in this trip.');
  return day;
}

export function addVisit(trip, dayId, input) {
  const next = structuredClone(trip);
  const { visits } = findDay(next, dayId);
  visits.push({
    visitId: newId(), placeId: input.placeId ?? newId(), name: requiredText(input.name, 200),
    location: label(input.location ?? '', 300), city: label(input.city ?? ''),
    timeZone: label(input.timeZone ?? '', 100), mode: normalizeMode(label(input.mode ?? '', 60)),
    time: input.time ?? '', durationMinutes: input.durationMinutes ?? null, fixed: input.fixed ?? false,
    estimateMinor: input.estimateMinor ?? null, note: label(input.note ?? '', 2000),
  });
  advanceRoute(next, { visitId: visits.at(-1).visitId, dayId, index: visits.length - 1, previous: null });
  return validateTrip(next);
}

export function changeTravelMode(trip, visitId, mode) {
  const next = structuredClone(trip);
  const visit = next.days.flatMap(day => day.visits).find(stop => stop.visitId === visitId);
  check(visit, 'Choose a visit in this trip.');
  visit.mode = normalizeMode(label(mode, 60));
  advanceRoute(next);
  return validateTrip(next);
}

export function addExpense(trip, dayId, input) {
  const next = structuredClone(trip);
  const day = findDay(next, dayId);
  next.expenses.push({
    expenseId: newId(), dayId, description: requiredText(input.description, 300), amountMinor: input.amountMinor,
    payerId: input.payerId ?? trip.participants[0].id, budgetOwnerId: input.budgetOwnerId ?? trip.participants[0].id,
    date: input.date ?? day.date,
  });
  return validateTrip(next);
}

export function toBackup(trip) {
  return { kind: 'trip-backup', schemaVersion: 1, trip: structuredClone(validateTrip(trip)) };
}

export function fromBackup(envelope) {
  requireFields(envelope, ['kind', 'schemaVersion', 'trip']);
  check(envelope.kind === 'trip-backup' && envelope.schemaVersion === 1, 'Unsupported trip backup.');
  const trip = structuredClone(validateTrip(envelope.trip));
  for (const day of trip.days) {
    for (const visit of day.visits) visit.mode = normalizeMode(visit.mode);
  }
  trip.revision = 0;
  return trip;
}
