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

function validateVisit(visit) {
  requireFields(visit, ['visitId', 'placeId', 'name', 'location', 'city', 'timeZone', 'mode']);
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

// A backup must pass exactly the same checks as a write from the local editor.
export function validateTrip(trip) {
  requireFields(trip, [
    'tripId', 'revision', 'title', 'destinations', 'startDate', 'endDate', 'currency', 'budgetMinor',
    'participants', 'days', 'expenses', 'currentVersionId', 'routeRevision', 'factsRevision',
    ...(Object.hasOwn(trip, 'planning') ? ['planning'] : []),
  ]);
  // Version 1 backups written before idea planning have no planning record.
  if (Object.hasOwn(trip, 'planning')) {
    requireFields(trip.planning, ['stage', 'timeWindow', 'notes', 'archived']);
    check(stages.includes(trip.planning.stage) && typeof trip.planning.archived === 'boolean');
    label(trip.planning.timeWindow, 200);
    label(trip.planning.notes, 4000);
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
    requireFields(person, ['id', 'name']);
    people.add(register(person.id));
    label(person.name, 100);
  }
  check(Array.isArray(trip.days));
  const { start, length } = calendar(trip.startDate, trip.endDate, trip.days.length);
  check(trip.days.length === length);
  const dayIds = new Set();
  const places = new Set();
  for (const [offset, day] of trip.days.entries()) {
    requireFields(day, ['dayId', 'offset', 'date', 'visits']);
    dayIds.add(register(day.dayId));
    check(day.offset === offset && day.date === dateAt(start, offset) && Array.isArray(day.visits));
    for (const visit of day.visits) {
      validateVisit(visit);
      register(visit.visitId);
      places.add(validateId(visit.placeId));
    }
  }
  for (const id of places) register(id);
  check(Array.isArray(trip.expenses));
  check(trip.startDate || !trip.expenses.length, 'Add dates before recording expenses.');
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

function advanceRoute(trip) {
  trip.currentVersionId = newId();
  trip.routeRevision++;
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
  if (input.participants !== undefined) {
    next.participants = (input.participants.length ? input.participants : ['']).map((name, index) => ({
      id: trip.participants[index]?.id ?? newId(), name: label(name, 100),
    }));
  }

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
  if (trip.title && (trip.days.length !== length || trip.startDate !== next.startDate || trip.endDate !== next.endDate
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
  findDay(next, dayId).visits.push({
    visitId: newId(), placeId: input.placeId ?? newId(), name: requiredText(input.name, 200),
    location: label(input.location ?? '', 300), city: label(input.city ?? ''),
    timeZone: label(input.timeZone ?? '', 100), mode: label(input.mode ?? '', 60),
  });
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
  trip.revision = 0;
  return trip;
}
