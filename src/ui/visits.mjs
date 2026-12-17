import { site } from './site.mjs';
import { activeReservation } from '../domain/reserved-stops.mjs';
import { recoveryButton } from './recovery.mjs';
import { modes, normalizeMode } from '../domain/transport.mjs';
import { addVisit, parseAmount } from '../domain/trips.mjs';
import {
  confirmVisit, editVisit, moveVisit, pendingVisits, postponeVisit, previewCompletion,
  undoRoute, upcomingVisits, visitWarnings,
} from '../domain/visits.mjs';
import { button, decimal, editor, el, field, money, select } from './controls.mjs';

const dayLabel = day => ['Day ' + (day.offset + 1), day.date].filter(Boolean).join(' · ');

function checkbox(title, name, checked = false) {
  const label = field(title, name, 'yes', { type: 'checkbox', checked });
  label.className = 'choice';
  return label;
}

// Recheck warnings when the proposed destination or timing changes. A previous
// acknowledgment does not cover the newly selected slot.
function guardedEditor(title, submit, fields, warnings, save, watch) {
  const alert = el('p');
  const acknowledgement = checkbox('Confirm change', 'confirmed');
  const notice = el('div', null, 'wide');
  notice.append(alert, acknowledgement);
  const form = editor(title, submit, [...fields, notice], data => {
    if (warnings(data) && !data.confirmed) throw new Error('Review and confirm the change first.');
    return save(data);
  }, watch);
  function refresh(event) {
    if (event?.target === form.elements.confirmed) return;
    const warning = warnings(Object.fromEntries(new FormData(form)));
    alert.textContent = warning;
    notice.hidden = !warning;
    form.elements.confirmed.required = Boolean(warning);
    form.elements.confirmed.checked = false;
  }
  form.oninput = refresh;
  refresh();
}

export function activityFields(trip, visit) {
  const zone = field('Time zone', 'timeZone', visit?.timeZone);
  zone.querySelector('input').setAttribute('list', 'zones');
  const options = [['', 'Choose travel mode'], ...modes.map(({ id, label }) => [id, label])];
  const mode = normalizeMode(visit?.mode);
  if (!options.some(([id]) => id === mode)) options.push([mode, mode]);
  const fields = [
    field('Activity name', 'name', visit?.name, { required: true, maxLength: 200 }),
    field('Location', 'location', visit?.location, { maxLength: 300 }),
    field('City', 'city', visit?.city), zone, select('Transport mode', 'mode', options, mode),
    field('Local time', 'time', visit?.time, { type: 'time' }),
    field('Duration in minutes', 'duration', visit?.durationMinutes ?? '', { type: 'number', min: 1, max: 1440 }),
    checkbox('Fixed time', 'fixed', visit?.fixed),
    field('Note', 'note', visit?.note, { maxLength: 2000 }),
  ];
  if (trip.currency) fields.push(field('Estimate · ' + trip.currency, 'estimate',
    decimal(visit?.estimateMinor, trip.currency), { inputMode: 'decimal' }));

  return fields;
}

export function visitForm(trip, day, save, visit, recovered) {
  const fields = activityFields(trip, visit);
  const visitId = visit?.visitId ?? recovered?.visitId ?? (site.drafts && crypto.randomUUID());
  const values = data => ({
    name: data.name.trim(), location: data.location.trim(), city: data.city.trim(), timeZone: data.timeZone.trim(),
    mode: data.mode.trim(), time: data.time, durationMinutes: data.duration ? Number(data.duration) : null,
    fixed: Boolean(data.fixed), note: data.note.trim(),
  });
  guardedEditor(visit ? 'Edit activity' : 'Add activity', 'Save activity', fields, data => {
    const input = values(data);
    const fixed = visit?.fixed && ['time', 'durationMinutes', 'timeZone', 'location', 'city', 'fixed']
      .some(key => input[key] !== visit[key]);
    return [fixed && 'This changes a fixed activity.',
      visitWarnings(trip, day.dayId, { ...visit, ...input })].filter(Boolean).join(' ');
  }, data => {
    const input = values(data);
    input.estimateMinor = data.estimate?.trim() ? parseAmount(data.estimate, trip.currency) : null;
    const next = visit ? editVisit(trip, visit.visitId, input, { confirmed: Boolean(data.confirmed) })
      : addVisit(trip, day.dayId, input, visitId);
    return save(next, day.offset);
  }, site.drafts?.watch({ kind: 'activity', tripId: trip.tripId, revision: trip.revision,
    dayId: day.dayId, date: day.date, currency: trip.currency, itemId: visit?.visitId, visitId }, recovered));
}

function moveForm(trip, day, visit, save) {
  const picker = select('Move to day', 'target', trip.days.map(d => [d.dayId, dayLabel(d)]), day.dayId);
  const position = select('Position', 'position', []);
  const populate = () => {
    const target = trip.days.find(d => d.dayId === picker.lastChild.value);
    const stops = target.visits.filter(v => v.visitId !== visit.visitId);
    const choices = position.lastChild;
    choices.replaceChildren();
    for (const other of upcomingVisits(trip, target)) {
      if (other.visitId !== visit.visitId) choices.add(new Option('Before ' + other.name, stops.indexOf(other)));
    }
    choices.add(new Option('Last', stops.length));
    choices.value = String(stops.length);
  };
  populate();
  picker.oninput = populate;
  guardedEditor('Move activity', 'Move activity', [picker, position], data => [
    visit.fixed && 'This moves a fixed activity.', visitWarnings(trip, data.target, visit),
  ].filter(Boolean).join(' '), data => {
    const next = moveVisit(trip, visit.visitId, data.target, {
      index: Number(data.position), confirmed: Boolean(data.confirmed),
    });
    return save(next, trip.days.findIndex(d => d.dayId === data.target));
  });
}

function localToday(zone) {
  const formatter = new Intl.DateTimeFormat('en', {
    timeZone: zone || undefined, day: '2-digit', month: '2-digit', year: 'numeric',
  });
  const parts = Object.fromEntries(formatter.formatToParts().map(part => [part.type, part.value]));
  return [parts.year, parts.month, parts.day].join('-');
}

function doneForm(trip, day, visit, save) {
  const { plannedDate, time, durationMinutes } = previewCompletion(trip, visit.visitId);
  const slot = [plannedDate, time, durationMinutes && durationMinutes + ' min', visit.timeZone].filter(Boolean).join(' · ');
  const message = plannedDate ? 'Opens the planned slot on ' + slot + '.' : 'Removes this activity from pending visits.';
  editor('Done today', 'Confirm visit', [
    el('p', visit.name + ' · ' + message, 'wide'),
    field('Actual date', 'actualDate', localToday(visit.timeZone), { type: 'date', required: true }),
    field('Visit note', 'note', '', { maxLength: 2000 }),
  ], data => save(confirmVisit(trip, visit.visitId, data), day.offset));
}

function details(trip, visit) {
  return [visit.time, visit.fixed && 'Fixed', visit.durationMinutes && visit.durationMinutes + ' min',
    visit.estimateMinor != null && money(visit.estimateMinor, trip.currency) + ' estimate', visit.note]
    .filter(Boolean).join(' · ');
}

export function renderVisitTools(trip, day, visit, save) {
  const tools = el('div', null, 'actions tools');
  tools.append(button('Edit activity', () => visitForm(trip, day, save, visit), 'quiet'),
    button('Move', () => moveForm(trip, day, visit, save), 'quiet'),
    button('Done today', () => doneForm(trip, day, visit, save), 'quiet'),
    button('Postpone', () => editor('Postpone activity?', 'Save for later', [
      el('p', (visit.fixed ? 'This moves a fixed activity. ' : '') + visit.name + ' will stay in this trip’s pending list.' +
        (activeReservation(trip, visit.visitId) ? ' Its reservation will stay active with the provider.' : ''), 'wide'),
    ], () => save(postponeVisit(trip, visit.visitId, { confirmed: true }), day.offset)), 'quiet'));
  const result = el('div');
  result.append(el('small', details(trip, visit)), tools);
  return result;
}

export function renderPending(trip, day, save, preferences, onReview) {
  const panel = el('div');
  if (trip.routeUndo) {
    const { dayId } = trip.routeUndo;
    const index = trip.days.find(d => d.dayId === dayId)?.offset ?? day.offset;
    panel.append(button('Undo last change', () => editor('Undo last itinerary change?', 'Undo change', [
      el('p', 'Completed visits and payments will stay on record.', 'wide'),
    ], () => save(undoRoute(trip), index)), 'quiet'));
  }
  const pending = pendingVisits(trip);
  if (pending.length) panel.append(el('h3', 'Pending visits'));
  for (const visit of pending) {
    const actions = el('div', null, 'actions tools');
    actions.append(recoveryButton(trip, visit, preferences, onReview), button('Schedule', () => moveForm(trip, day, visit, save)),
      button('Done today', () => doneForm(trip, day, visit, save), 'quiet'));
    const name = el('strong', visit.name);
    name.id = 'pending-' + visit.visitId;
    actions.role = 'group';
    actions.setAttribute('aria-labelledby', name.id);
    for (const action of actions.children) action.setAttribute('aria-describedby', name.id);
    panel.append(name, el('small', details(trip, visit)), actions);
  }
  if (trip.visitFacts?.length) {
    panel.append(el('h3', 'Completed visits'));
    const all = [...trip.days.flatMap(item => item.visits), ...(trip.pendingVisits ?? [])];
    const names = new Map(all.map(item => [item.visitId, item.name]));
    for (const fact of trip.visitFacts) {
      panel.append(el('strong', names.get(fact.visitId)), el('small', [fact.actualDate, fact.note].filter(Boolean).join(' · ')));
    }
  }
  return panel;
}
