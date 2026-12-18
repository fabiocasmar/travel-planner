import { addSuggestions, preparation, reminders, saveTask, suggestions } from '../domain/checklist.mjs';
import { button, editor, el, field, select } from './controls.mjs';

const labels = { open: 'Open', done: 'Done', waived: 'Waived' };
const deadline = task => task.due ? task.due.replace('T', ' ') + ' ' + task.zone : 'Awaiting dates';

function zoneField(value) {
  const zone = field('Deadline time zone', 'zone', value ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
    { required: true, maxLength: 100 });
  zone.lastChild.setAttribute('list', 'zones');
  return zone;
}

export function editTask(trip, save, task) {
  const owners = trip.participants.map((p, i) => [p.id, p.name || 'Traveler ' + (i + 1)]);
  const remind = field('Show an in-app reminder', 'remind', 'yes', { type: 'checkbox', checked: !!task?.remind });
  remind.className = 'choice wide';
  const fields = task?.reservationId
    ? [el('p', task.title + ' · ' + deadline(task) + '. Update this deadline in Reservations.', 'wide')]
    : [field('Task', 'title', task?.title, { required: true, maxLength: 160 }),
      field('Days before departure', 'days', task?.daysBefore ?? 1, { type: 'number', min: 0, max: 3650, required: true }),
      field('Due time', 'time', task?.time ?? '09:00', { type: 'time', required: true }),
      zoneField(task?.zone)];
  editor(task ? 'Edit task' : 'Add task', 'Save task', [
    ...fields, select('Responsible traveler', 'owner', [['', 'Unassigned'], ...owners], task?.ownerId),
    select('Task status', 'status', Object.entries(labels), task?.status), remind,
    el('small', 'Reminders appear when you open a dated trip. They show only the owner and deadline.', 'wide'),
  ], data => {
    const { reservationId } = task ?? {};
    const patch = reservationId ? { reservationId }
      : { title: data.title.trim(), daysBefore: Number(data.days), time: data.time, zone: data.zone.trim() };
    if (task?.taskId) patch.taskId = task.taskId;
    return save(saveTask(trip, { ...patch, ownerId: data.owner || null, status: data.status, remind: !!data.remind }));
  });
}

export function checklist(trip, save, container) {
  const box = el('div');
  for (const note of reminders(trip)) box.append(el('p', 'Reminder · ' + note.owner + ' · ' + deadline(note)));
  const details = el('details');
  details.id = 'trip-preparation';
  details.dataset.preparation = '';
  details.append(el('summary', 'Prepare for departure'),
    el('small', 'Keep document details private. Checking off tasks never purchases or cancels anything.'));
  details.open = container.dataset.preparing === trip.tripId;
  details.ontoggle = () => {
    if (details.isConnected) container.dataset.preparing = details.open ? trip.tripId : '';
  };
  const actions = el('div', null, 'actions tools');
  actions.append(button('Add task', () => editTask(trip, save)),
    button('Suggest tasks', () => editor('Suggested tasks', 'Add missing tasks', [
      el('p', 'Set deadlines for 09:00 in the selected zone. Adjust each task after saving.', 'wide'),
      ...suggestions.map(([label, days]) => el('small', label + ' · ' + days + ' days before departure', 'wide')),
      zoneField(),
    ], data => save(addSuggestions(trip, data.zone.trim()))), 'quiet'));
  details.append(actions);
  const groups = new Map();
  for (const task of preparation(trip)) {
    const date = task.due?.slice(0, 10) ?? task.daysBefore + ' days before departure';
    if (!groups.has(date)) {
      const list = el('ul');
      groups.set(date, list);
      details.append(el('h3', date), list);
    }
    const row = el('li');
    if (task.status === 'open') row.dataset.openTask = '';
    const owner = trip.participants.findIndex(p => p.id === task.ownerId);
    const person = owner < 0 ? 'Unassigned' : trip.participants[owner].name || 'Traveler ' + (owner + 1);
    const content = el('div');
    content.append(el('strong', task.title), el('small', [labels[task.status], person, deadline(task)].join(' · ')),
      button('Edit task', () => editTask(trip, save, task), 'quiet'));
    row.append(content);
    groups.get(date).append(row);
  }
  box.append(details);
  return box;
}

export function deadlinePreview(before, after) {
  const tasks = preparation(after);
  if (!tasks.length) return [];
  const list = el('ul', null, 'wide');
  const previous = new Map(preparation(before).map(t => [t.taskId, t]));
  for (const task of tasks) {
    const old = previous.get(task.taskId);
    const from = task.reservationId ? 'Fixed · ' : old?.due ? deadline(old) + ' → ' : '';
    list.append(el('li', task.title + ' · ' + from + deadline(task)));
  }
  return [el('strong', 'Preparation deadlines', 'wide'), list];
}
