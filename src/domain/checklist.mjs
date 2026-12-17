import { requireFields, requiredText, validateId } from './validation.mjs';

export const suggestions = [
  ['Review travel documents', 60], ['Plan transport', 30], ['Check accommodation', 21],
  ['Check advance tickets', 14], ['Confirm accessibility needs', 14],
  ['Set up connectivity', 3], ['Pack for the trip', 1],
];

function check(value, message = 'Check the preparation task.') {
  if (!value) throw new TypeError(message);
}

function confirmed(trip) {
  return (trip.reservations ?? []).filter(r => r.status === 'confirmed' && r.deadline);
}

function relative(start, task) {
  if (!start) return null;
  const date = new Date(start + 'T00:00:00Z');
  date.setUTCDate(date.getUTCDate() - task.daysBefore);
  check(date.getUTCFullYear() > 0, 'Choose a later departure or a shorter lead time.');
  return date.toISOString().slice(0, 10) + 'T' + task.time;
}

export function validateTasks(trip, register = validateId) {
  if (!Object.hasOwn(trip, 'checklist')) return;
  check(Array.isArray(trip.checklist));
  const owners = new Set(trip.participants.map(p => p.id));
  const active = new Set(confirmed(trip).map(r => r.reservationId));
  const ids = new Set();
  for (const task of trip.checklist) {
    const keys = ['taskId', 'ownerId', 'status', 'remind'];
    if (task?.reservationId) {
      requireFields(task, [...keys, 'reservationId']);
      check(active.delete(task.reservationId), 'Choose a confirmed reservation with a deadline.');
    } else {
      requireFields(task, [...keys, 'title', 'time', 'zone', 'daysBefore']);
      requiredText(task.title, 160);
      check(Number.isInteger(task.daysBefore) && task.daysBefore >= 0 && task.daysBefore <= 3650);
      check(typeof task.time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(task.time));
      requiredText(task.zone, 100);
      check(!/^[+-]/.test(task.zone), 'Choose a named time zone.');
      new Intl.DateTimeFormat('en', { timeZone: task.zone });
      relative(trip.startDate, task);
    }
    register(task.taskId);
    check(!ids.has(task.taskId));
    ids.add(task.taskId);
    check(task.ownerId === null || owners.has(task.ownerId), 'Reassign the task owner before removing a traveler.');
    check(['open', 'done', 'waived'].includes(task.status) && typeof task.remind === 'boolean');
  }
}

function defaults() {
  return { status: 'open', ownerId: null, remind: false };
}

export function saveTask(trip, changes) {
  const next = structuredClone(trip);
  const items = next.checklist ??= [];
  const item = changes.taskId ? items.find(t => t.taskId === changes.taskId)
    : changes.reservationId && items.find(t => t.reservationId === changes.reservationId);
  if (changes.taskId) check(item && item.reservationId === changes.reservationId);
  if (item) Object.assign(item, changes);
  else items.push({ ...defaults(), ...changes, taskId: crypto.randomUUID() });
  validateTasks(next);
  return next;
}

// Only new tasks receive the chosen label. Recognize prior suggestions
// across languages without relabeling a saved or edited task.
export function addSuggestions(trip, zone, titlesFor = title => [title]) {
  const next = structuredClone(trip);
  const items = next.checklist ??= [];
  for (const [key, daysBefore] of suggestions) {
    const titles = titlesFor(key);
    const [title] = titles;
    if (!items.some(item => titles.includes(item.title))) {
      items.push({ ...defaults(), title, daysBefore, zone, time: '09:00', taskId: crypto.randomUUID() });
    }
  }
  validateTasks(next);
  return next;
}

// Read the provider's actual deadline on every render. Only the local owner,
// status and reminder preferences can be changed from the checklist.
export function preparation(trip) {
  const items = trip.checklist ?? [];
  const tasks = items.filter(t => !t.reservationId).map(t => ({ ...t, due: relative(trip.startDate, t) }));
  const fixed = new Map(items.filter(t => t.reservationId).map(t => [t.reservationId, t]));
  const bookings = confirmed(trip);
  if (bookings.length) {
    const visits = [...trip.days.flatMap(d => d.visits), ...(trip.pendingVisits ?? [])];
    const names = new Map(visits.map(v => [v.visitId, v.name]));
    for (const { reservationId, visitId, deadline, timeZone } of bookings) {
      tasks.push({
        ...defaults(), ...fixed.get(reservationId), reservationId, due: deadline, zone: timeZone,
        title: 'Cancellation deadline · ' + names.get(visitId),
      });
    }
  }
  return tasks.sort((a, b) => a.due ? a.due.localeCompare(b.due) : b.daysBefore - a.daysBefore);
}

// The reminder surface is deliberately narrower than the private task list.
export function reminders(trip) {
  return preparation(trip).filter(t => t.status === 'open' && t.remind && t.due).map(t => {
    const index = trip.participants.findIndex(p => p.id === t.ownerId);
    const owner = index < 0 ? 'Unassigned' : trip.participants[index].name || 'Traveler ' + (index + 1);
    return { owner, due: t.due, zone: t.zone };
  });
}

// Confirmed deadlines are implicit tasks unless the owner closed or waived them.
// The compact owner library needs only a count, never a title or an assignee.
export function openTaskCount(trip) {
  const tasks = trip.checklist ?? [];
  const closed = new Set(tasks.filter(t => t.reservationId && t.status !== 'open').map(t => t.reservationId));
  return tasks.filter(t => !t.reservationId && t.status === 'open').length
    + confirmed(trip).filter(r => !closed.has(r.reservationId)).length;
}
