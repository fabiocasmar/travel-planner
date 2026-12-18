import { planner } from '../i18n/planner.mjs';
import { calendarDate, t } from '../i18n/language.mjs';
import { addSuggestions, preparation, reminders, saveTask, suggestions } from '../domain/checklist.mjs';
import { button, editor, el, field, select } from './controls.mjs';

const labels = () => ({ open: t('Open'), done: t('Done'), waived: t('Waived') });
const deadline = task => task.due ? calendarDate(task.due).replace('T', ' ') + ' ' + task.zone : t('Awaiting dates');

function zoneField(value) {
  const zone = field(t('Deadline time zone'), 'zone', value ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
    { required: true, maxLength: 100 });
  zone.lastChild.setAttribute('list', 'zones');
  return zone;
}

function taskTitle(task) {
  const prefix = 'Cancellation deadline · ';
  return task.reservationId ? t(prefix) + task.title.slice(prefix.length) : task.title;
}

export function editTask(trip, save, task) {
  const owners = trip.participants.map((p, i) => [p.id, p.name || t('Traveler ') + (i + 1)]);
  const remind = field(t('Show an in-app reminder'), 'remind', 'yes', { type: 'checkbox', checked: !!task?.remind });
  remind.className = 'choice wide';
  const fields = task?.reservationId
    ? [el('p', taskTitle(task) + ' · ' + deadline(task) + t('. Update this deadline in Reservations.'), 'wide')]
    : [field(t('Task'), 'title', task?.title, { required: true, maxLength: 160 }),
      field(t('Days before departure'), 'days', task?.daysBefore ?? 1, { type: 'number', min: 0, max: 3650, required: true }),
      field(t('Due time'), 'time', task?.time ?? '09:00', { type: 'time', required: true }),
      zoneField(task?.zone)];
  editor(task ? t('Edit task') : t('Add task'), t('Save task'), [
    ...fields, select(t('Responsible traveler'), 'owner', [['', t('Unassigned')], ...owners], task?.ownerId),
    select(t('Task status'), 'status', Object.entries(labels()), task?.status), remind,
    el('small', t('Reminders appear when you open a dated trip. They show only the owner and deadline.'), 'wide'),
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
  for (const note of reminders(trip)) box.append(el('p', t('Reminder · ') + note.owner + ' · ' + deadline(note)));
  const details = el('details');
  details.id = 'trip-preparation';
  details.dataset.preparation = '';
  details.append(el('summary', t('Prepare for departure')),
    el('small', t('Keep document details private. Checking off tasks never purchases or cancels anything.')));
  details.open = container.dataset.preparing === trip.tripId;
  details.ontoggle = () => {
    if (details.isConnected) container.dataset.preparing = details.open ? trip.tripId : '';
  };
  const actions = el('div', null, 'actions tools');
  actions.append(button(t('Add task'), () => editTask(trip, save)),
    button(t('Suggest tasks'), () => editor(t('Suggested tasks'), t('Add missing tasks'), [
      el('p', t('Set deadlines for 09:00 in the selected zone. Adjust each task after saving.'), 'wide'),
      ...suggestions.map(([label, days]) => el('small', t(label) + ' · ' + days + t(' days before departure'), 'wide')),
      zoneField(),
    ], data => save(addSuggestions(trip, data.zone.trim(), key => [t(key), key, planner[key]]))), 'quiet'));
  details.append(actions);
  const groups = new Map();
  for (const task of preparation(trip)) {
    const date = task.due?.slice(0, 10) ?? task.daysBefore + t(' days before departure');
    if (!groups.has(date)) {
      const list = el('ul');
      groups.set(date, list);
      details.append(el('h3', calendarDate(date)), list);
    }
    const row = el('li');
    if (task.status === 'open') row.dataset.openTask = '';
    const owner = trip.participants.findIndex(p => p.id === task.ownerId);
    const person = owner < 0 ? t('Unassigned') : trip.participants[owner].name || t('Traveler ') + (owner + 1);
    const content = el('div');
    content.append(el('strong', taskTitle(task)), el('small', [labels()[task.status], person, deadline(task)].join(' · ')),
      button(t('Edit task'), () => editTask(trip, save, task), 'quiet'));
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
    const from = task.reservationId ? t('Fixed · ') : old?.due ? deadline(old) + ' → ' : '';
    list.append(el('li', taskTitle(task) + ' · ' + from + deadline(task)));
  }
  return [el('strong', t('Preparation deadlines'), 'wide'), list];
}
