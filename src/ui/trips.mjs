import { exportTemplateButton } from './copy-template.mjs';
import { calendarDate, feedback, t, watchValues } from '../i18n/language.mjs';
import { delayButton } from './delay.mjs';
import { alternativesButton } from './alternatives.mjs';
import { scenariosButton } from './scenarios.mjs';
import { site } from './site.mjs';
import { journalButton } from './journal.mjs';
import { summaryButton } from './wrap-up.mjs';
import { shortlistButton } from './shortlist.mjs';
import { printButton } from './print.mjs';
import { calendarButton } from './calendar.mjs';
import { checklist } from './checklist.mjs';
import { renderReservations } from './reservations.mjs';
import { briefButton } from './brief.mjs';
import { createReview } from './proposals.mjs';
import { planningWeather, renderWeather, todayWeather } from './weather.mjs';
import { disruptionButton } from './recovery.mjs';
import { todayCard } from './today.mjs';
import { renderRoute } from './routes.mjs';
import { tripOverview } from '../domain/overview.mjs';
import { renderOverview } from './overview.mjs';
import { renderForecast } from './forecast.mjs';
import { ideaFields, ideaPanel, savePlan } from './ideas.mjs';
import { copyName, inspectDuplicate } from '../domain/ideas.mjs';
import { preparation } from '../domain/checklist.mjs';
import { expenseForm, renderLedger } from './ledger.mjs';
import { visitForm, renderPending, renderVisitTools } from './visits.mjs';
import { confirmVisit, editVisit, upcomingVisits } from '../domain/visits.mjs';
import { renderDirections } from './transport.mjs';
import { parseAmount } from '../domain/trips.mjs';
import { button, decimal, editor, el, field, money, select } from './controls.mjs';

const parts = text => text ? text.split(',').map(value => value.trim()) : [];

// A poll or imported trip can contain a comma within a single name.
// Keep that distinction when reopening a reviewed draft on a newer trip.
function destinationLines(trip, draft) {
  return trip?.destinations.some(value => value.includes(','))
    || draft?.fields.some(field => field.name === 'destinations' && field.onePerLine);
}

function destinationField(trip, draft) {
  if (!destinationLines(trip, draft)) {
    return field(t('Destinations'), 'destinations', trip?.destinations.join(', '), { placeholder: t('Cities, separated by commas') });
  }
  const label = el('label', t('Destinations · one per line'), 'wide');
  label.append(Object.assign(el('textarea'), { name: 'destinations', value: trip.destinations.join('\n'), rows: 3 }));
  return label;
}

export function tripFields(trip, idea, draft) {
  const currency = field(t('Currency'), 'currency', trip?.currency, { maxLength: 3 });
  currency.querySelector('input').setAttribute('list', 'currencies');
  const people = field(t('Travelers'), 'travelers', trip?.participants.map(p => p.name).join(', '),
    { placeholder: t('Names, separated by commas') });
  const inputs = [
    field(t('Trip name'), 'title', trip?.title, { maxLength: 200, required: idea }),
    destinationField(trip, draft),
    ...(idea || (trip && !trip.startDate) ? [] : [
      field(t('Start date'), 'startDate', trip?.startDate, { type: 'date' }),
      field(t('End date'), 'endDate', trip?.endDate, { type: 'date' }),
    ]),
    currency,
    field(t('Budget'), 'budget', decimal(trip?.budgetMinor, trip?.currency), { inputMode: 'decimal' }),
    people, ...ideaFields(trip),
  ];
  people.className = 'wide';
  return inputs;
}

export function tripForm(trip, idea, save, preferences, recovered) {
  const inputs = tripFields(trip, idea, recovered);
  const chooser = el('div', null, 'wide');
  const selected = trip ? () => ({}) : preferences.setupSelection(chooser);
  if (chooser.hasChildNodes()) inputs.push(chooser);
  const title = trip ? t('Edit trip') : idea ? t('Save an idea') : t('Create my trip');
  const submit = trip ? t('Save changes') : idea ? t('Save idea') : t('Create trip');
  // Keep insert-only retries on the original ID even after a lost response.
  const tripId = trip?.tripId ?? recovered?.tripId ?? (site.drafts && crypto.randomUUID());
  const persist = !trip && tripId ? (next, ...args) => save({ ...next, tripId }, ...args) : save;
  return editor(title, submit, inputs, data => {
    const currency = data.currency.trim().toUpperCase();
    const input = {
      title: data.title, startDate: data.startDate, endDate: data.endDate,
      destinations: destinationLines(trip, recovered)
        ? data.destinations.split('\n').map(name => name.trim()).filter(Boolean) : parts(data.destinations),
      currency, budgetMinor: data.budget.trim() ? parseAmount(data.budget, currency) : null,
      participants: parts(data.travelers),
    };
    return savePlan(trip, input, data, persist, selected());
  }, site.drafts?.watch({ kind: 'trip', tripId, revision: trip?.revision ?? 0, idea }, recovered));
}

function section(heading, action) {
  const panel = el('section', null, 'panel');
  const header = el('div', null, 'row');
  header.append(el('h2', heading));
  if (action) header.append(action);
  panel.append(header);
  return panel;
}

// A system back gesture can dismiss the dialog before the write returns.
// Keep the lock on the source across day changes and trips opened meanwhile.
const pendingCopies = new Set();

// A new load of the same revision must join its in-flight visit. Once
// settled, keep a failure only through redraws of that loaded trip.
const pendingVisits = new Map();
const visitStates = new WeakMap();
function visitState(trip) {
  const pending = pendingVisits.get(trip.tripId);
  const state = pending?.revision === trip.revision ? pending
    : visitStates.get(trip) ?? { revision: trip.revision };
  visitStates.set(trip, state);
  return state;
}

function copyAction(container, trip, duplicate) {
  const id = trip.tripId;
  const action = button(t('Duplicate trip'), () => {
    if (pendingCopies.has(id)) return;
    duplicateForm(trip, async (options, isOpen) => {
      if (pendingCopies.has(id)) return;
      pendingCopies.add(id);
      action.disabled = true;
      try {
        await duplicate(options, isOpen);
      } finally {
        pendingCopies.delete(id);
        if (container.dataset.active === id) {
          const current = container.querySelector('button[data-duplicate-trip]');
          if (current) current.disabled = false;
        }
      }
    });
  }, 'quiet');
  action.dataset.duplicateTrip = '';
  action.disabled = pendingCopies.has(id);
  return action;
}

function duplicateForm(trip, duplicate) {
  const choice = (name, text) => {
    const wrapper = el('label', null, 'wide choice');
    const input = el('input');
    Object.assign(input, { name, type: 'checkbox' });
    wrapper.append(input, el('span', text));
    return wrapper;
  };
  const name = field(t('Copy name'), 'title', copyName(trip, t), { required: true, maxLength: 200 });
  const start = field(t('New start date'), 'startDate', '', { type: 'date' });
  const preview = el('div', null, 'wide');
  const status = el('strong');
  status.role = 'status';
  // Only hosted plans have Trash. Reuse this attempt through every render
  // and retry, including when the server committed but the reply was lost.
  const attemptId = site.mode === 'cloud' ? crypto.randomUUID() : null;
  const options = data => ({
    ...(attemptId && { attemptId }),
    title: data.title, startDate: data.startDate, estimates: !!data.estimates, tasks: !!data.tasks,
    locations: !!data.locations,
  });
  const progress = el('p');
  progress.role = 'status';
  progress.hidden = true;
  const form = editor(t('Duplicate trip'), t('Create private copy'), [
    name, start,
    el('small', trip.startDate ? t('Leave the date blank to keep the current dates.')
      : t('Leave the date blank to keep an undated idea.'), 'wide'),
    choice('locations', t('Include addresses, route endpoints and map pins')),
    ...(trip.currency ? [choice('estimates', t('Include the trip budget and activity and travel estimates'))] : []),
    ...(trip.checklist?.some(task => !task.reservationId) ? [choice('tasks', t('Include preparation tasks as open and unassigned'))] : []),
    preview,
    el('p', t('Only you can access the new plan. Payments, bookings, booking reminders, notes, travelers, invitations, assistant access and history stay behind. Check times and prices again.'), 'wide'),
    el('small', attemptId
      ? t('If saving is interrupted, retry here with the same choices. Check My trips and Trash before reopening this dialog to start a new copy.')
      : t('If saving is interrupted, check My trips before trying again. Use a different name for another copy.'), 'wide'),
  ], async data => {
    const selected = options(data);
    inspectDuplicate(trip, selected);
    const grid = form.querySelector('.fields');
    // The shared editor locks submit, Cancel and Escape synchronously.
    // Keep the progress message outside the inert fields during the write.
    grid.inert = true;
    progress.hidden = false;
    progress.textContent = t('Creating private copy…');
    progress.scrollIntoView({ block: 'nearest' });
    try {
      await duplicate(selected, () => form.isConnected && form.closest('dialog')?.open);
    } finally {
      progress.hidden = true;
      progress.textContent = '';
      grid.inert = false;
    }
  });
  form.querySelector('.actions').before(progress);
  function render() {
    preview.replaceChildren(el('h3', t('Copy preview')), status);
    try {
      const { trip: copy, excluded } = inspectDuplicate(trip, options(Object.fromEntries(new FormData(form))));
      const dates = copy.startDate ? calendarDate(copy.startDate) + ' – ' + calendarDate(copy.endDate) : t('Undated');
      const tasks = preparation(copy);
      const count = copy.days.reduce((n, day) => n + day.visits.length, copy.pendingVisits?.length ?? 0);
      const duration = copy.days.length === 1 ? t('1 day') : copy.days.length + t(' days');
      const activities = count === 1 ? t('1 activity') : count + t(' activities');
      status.textContent = dates + ' · ' + duration + ' · ' + activities;
      const omissions = [];
      if (excluded.labels) omissions.push(excluded.labels === 1 ? t('1 label') : excluded.labels + t(' labels'));
      if (excluded.tasks) omissions.push(excluded.tasks === 1 ? t('1 task') : excluded.tasks + t(' tasks'));
      if (omissions.length) preview.append(el('p', t('{0} excluded to protect contact or booking details.', omissions.join(t(' and '))), 'notice'));
      if (excluded.labels && [...copy.days.flatMap(day => day.visits), ...(copy.pendingVisits ?? [])]
        .some(visit => visit.name === 'Unnamed activity')) {
        preview.append(el('small', t('Redacted activity names are saved as “Unnamed activity”.')));
      }
      if (copy.destinations.length) preview.append(el('p', copy.destinations.join(' · ')));
      if (copy.budgetMinor != null) preview.append(el('p', t('Budget · ') + money(copy.budgetMinor, copy.currency)));
      const list = el('ul');
      const routes = copy.routeData;
      const pins = new Set(routes?.stops.filter(s => s.latitude != null && s.longitude != null).map(s => s.visitId));
      const estimate = item => item.estimateMinor == null ? '' : money(item.estimateMinor, copy.currency);
      const detail = visit => [visit.name, [visit.time, visit.timeZone].filter(Boolean).join(' '),
        visit.location, visit.city, pins.has(visit.visitId) && t('Map pin'), estimate(visit)].filter(Boolean).join(' · ');
      for (const day of copy.days) {
        const route = routes?.days.find(row => row.dayId === day.dayId);
        const stops = day.visits.map(detail);
        const legs = routes?.legs.filter(leg => leg.dayId === day.dayId && leg.estimateMinor != null) ?? [];
        const items = [stops.join(' → '), route?.startTime, route?.origin && t('From · ') + route.origin,
          route?.returnTo && t('Return · ') + route.returnTo,
          legs.length && t('Travel estimates · ') + legs.map(estimate).join(' + ')].filter(Boolean);
        if (items.length) list.append(el('li', (calendarDate(day.date) || t('Day ') + (day.offset + 1)) + ' · ' + items.join(' · ')));
      }
      for (const item of copy.pendingVisits ?? []) list.append(el('li', t('Pending · ') + detail(item)));
      for (const task of tasks) {
        const due = calendarDate(task.due);
        list.append(el('li', task.title + ' · ' + (due ? (due === task.due ? due : due.replace('T', ' ')) : t('Date pending'))));
      }
      preview.append(list);
    } catch (error) {
      status.textContent = feedback(error.message);
    }
  }
  form.oninput = render;
  render();
}

export function showTrip(container, trip, index, { home, save, duplicate, remove, download, preferences, wishlist, storage, openTrip, reportCopy, sharing, readTrip, pollApplied, pollFailed }) {
  index = Math.max(0, Math.min(index, trip.days.length - 1));
  const day = trip.days[index];
  const settings = ideaPanel(trip, index, save, preferences);
  const review = createReview({
    trip, storage, save, index,
    canEdit: () => container.dataset.active === trip.tripId && !container.hidden && settings.isConnected,
  });
  const destination = trip.destinations.join(' · ');
  const people = trip.participants.length;
  const summary = [destination, trip.startDate ? calendarDate(trip.startDate) + ' – ' + calendarDate(trip.endDate) : t('No dates yet'),
    people === 1 ? t('1 traveler') : people + t(' travelers'),
    trip.budgetMinor == null ? trip.currency : money(trip.budgetMinor, trip.currency) + t(' budget')];
  const actions = el('div', null, 'actions tools');
  const toolbar = el('div', null, 'row trip-toolbar');
  const edit = button(t('Edit trip'), () => tripForm(trip, false, next => save(next, index)));
  edit.id = 'edit-trip';
  toolbar.append(button(t('My trips'), home, 'quiet back'), edit);
  actions.append(
    button(t('Trip preferences'), () => preferences.editTrip(trip.tripId), 'quiet'),
    journalButton(trip, storage),
    copyAction(container, trip, duplicate),
    printButton(trip, day), calendarButton(trip),
    button(t('Download backup'), () => download('backup'), 'quiet'));
  const verifyTemplate = site.mode === 'local' ? () => true : storage.templateAccess?.(trip);
  if (verifyTemplate && trip.days.some(day => day.visits.length)) {
    actions.append(...exportTemplateButton(trip, verifyTemplate));
  }
  if (storage.canDelete?.(trip.tripId) !== false) {
    actions.append(button(t('Delete trip'), () => editor(t('Delete trip?'), t('Confirm deletion'), [
      el('p', site.deletion, 'wide'),
      el('p', site.journalDeletion, 'wide'),
    ], remove), 'quiet danger'));
  }
  if (trip.planning?.stage === 'Completed') actions.prepend(summaryButton(trip, next => save(next, index), wishlist, verifyTemplate));
  const planning = el('div', null, 'actions tools');
  planning.append(shortlistButton(trip, preferences), scenariosButton(trip, openTrip),
    alternativesButton(trip, { storage, preferences, openTrip, reportCopy }), briefButton(trip, preferences, review, storage));
  settings.append(planning, actions, review.controls(), ...(site.chatControls?.(trip, storage, review) ?? []));
  settings.append(checklist(trip, next => save(next, index), container));
  if (trip.reservations?.length) {
    settings.append(el('small', t('Backups preserve reservation status and payments. Provider confirmation codes stay ') + site.privateLocation + '.'));
  }
  container.replaceChildren(toolbar, el('p', summary.filter(Boolean).join('  ·  '), 'summary'));
  const completion = visitState(trip);
  container.append(todayCard(trip, {
    completion,
    weather: (plan, now) => todayWeather(trip, plan, now),
    complete({ stop, clock }) {
      const next = confirmVisit(trip, stop.visitId, { actualDate: clock.date });
      pendingVisits.set(trip.tripId, completion);
      return save(next, () => Number(container.querySelector('select[name=day]')?.value ?? index)).finally(() => {
        if (pendingVisits.get(trip.tripId) === completion) pendingVisits.delete(trip.tripId);
      });
    },
    completionFailure(error) {
      // Never resubmit an obsolete revision or the same rejected payload.
      // Reopen from storage first so a second tap uses the latest stop.
      const reopen = () => button(t('Reload trip'), () => openTrip(trip.tripId));
      if (error?.code === 'TRIP_CHANGED' || error?.status === 409) {
        return { reopen: reopen(), message: t('This trip changed elsewhere. Reopen the trip and try again.') };
      }
      if (site.mode === 'local' && error?.code === 'TRIP_STORAGE_ABORT') {
        return { retry: true, message: t('Visit not saved. Check your device storage and try again.') };
      }
      if ((site.mode === 'local' || [403, 413, 422].includes(error?.status)) && error?.message?.trim()) {
        return { reopen: reopen(), message: feedback(error.message) };
      }
      return { reopen: reopen() };
    },
  }));
  const overview = tripOverview(trip);
  container.append(renderOverview(trip, overview, {
    index, save, editBudget: () => tripForm(trip, false, next => save(next, index)).elements.budget.focus(),
  }));
  if (sharing) container.append(sharing);
  else site.sharing?.(container, trip.tripId, readTrip, openTrip, pollApplied, pollFailed);
  if (!day) {
    container.append(settings);
    return;
  }

  const picker = select(t('Trip day'), 'day', trip.days.map(d => [d.offset, t('Day ') + (d.offset + 1) + (d.date ? ' · ' + calendarDate(d.date) : '')]), index);
  picker.querySelector('select').onchange = e => {
    showTrip(container, trip, Number(e.target.value), {
      home, save, duplicate, remove, download, preferences, wishlist, storage, openTrip, reportCopy, readTrip, pollApplied, pollFailed,
      sharing: container.querySelector('.trip-sharing'),
    });
    container.querySelector('select[name=day]').focus();
  };
  picker.className = 'picker';
  const nav = el('nav', null, 'sections');
  nav.setAttribute('aria-label', t('Trip sections'));
  container.append(picker, nav);
  watchValues(picker);
  const persist = next => save(next, index);
  const grid = el('div', null, 'agenda');
  const visits = section(t('Itinerary'), button(t('Add activity'), () => visitForm(trip, day, persist), ''));
  const stops = el('ol');
  let previous;
  for (const visit of upcomingVisits(trip, day)) {
    const row = el('li');
    const label = el('div');
    const name = el('strong', visit.name);
    name.id = 'activity-' + visit.visitId;
    label.append(name, el('small', [visit.location, visit.city, visit.timeZone].filter(Boolean).join(' · ')));
    if (previous || visit.mode) {
      label.append(renderDirections(visit, previous, trip,
        mode => persist(editVisit(trip, visit.visitId, { mode }))));
    }
    const tools = renderVisitTools(trip, day, visit, save);
    tools.querySelector('.actions').append(button(t('Save place'), () => wishlist.saveVisit(visit), 'quiet'));
    for (const action of tools.querySelectorAll('button')) action.setAttribute('aria-describedby', name.id);
    label.append(tools);
    previous = visit;
    row.append(label);
    stops.append(row);
  }
  visits.append(stops.children.length ? stops : el('p', t('This day is open.')));
  const weather = day.date && renderWeather(trip, day, preferences);
  if (day.date && stops.children.length) {
    visits.append(delayButton(trip, day, preferences, review),
      disruptionButton(trip, day, review, (current, selected, id) => planningWeather(weather, current, selected, id)));
  }
  visits.append(renderPending(trip, day, save, preferences, review.recover));
  const forecast = trip.currency ? renderForecast(trip, day, persist, { legs: overview.legs, plan: overview.plan, onExport: () => download('forecast') }) : null;
  const route = renderRoute(trip, day, save, {
    streets: site.streets,
    navigate(offset, visitId) {
      if (offset !== index) {
        const control = picker.querySelector('select');
        control.value = String(offset);
        control.dispatchEvent(new Event('change'));
      }
      const target = document.getElementById(visitId ? 'activity-' + visitId : 'day-map')
        ?? document.getElementById('heading-route');
      if (!target) return;
      target.tabIndex = -1;
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: 'center' });
    },
  });
  const map = route.querySelector('svg[role="img"]');
  if (map) {
    map.id = 'day-map';
    map.setAttribute('tabindex', '-1');
    const jump = button(t('Map'), () => {
      map.focus({ preventScroll: true });
      map.scrollIntoView({ block: 'center' });
    }, 'quiet');
    jump.setAttribute('aria-controls', map.id);
    toolbar.insertBefore(jump, toolbar.lastElementChild);
  }
  const sections = [['plan', t('Plan'), visits]];
  if (day.date) {
    const expenses = section(t('Expenses'), trip.currency && button(t('Add expense'), () => expenseForm(trip, day, persist)));
    expenses.append(trip.currency ? renderLedger(trip, day, persist)
      : el('p', t('Choose a currency in Edit trip to record expenses.')));
    grid.append(visits, expenses);
    container.append(grid, renderReservations(trip, day, save), weather);
    sections.push(['costs', t('Costs'), expenses]);
  } else {
    container.append(visits);
  }
  container.append(route);
  sections.push(['route', t('Route'), route]);
  if (forecast) {
    container.append(forecast);
    sections.push(['forecast', t('Forecast'), forecast]);
  }
  container.append(settings);
  sections.push(['trip', t('Trip'), settings]);
  for (const [id, label, panel] of sections) {
    const heading = panel.querySelector('h2');
    heading.tabIndex = -1;
    heading.id = 'heading-' + id;
    panel.id = 'section-' + id;
    panel.setAttribute('aria-labelledby', heading.id);
    const shortcut = button(label, () => {
      heading.focus({ preventScroll: true });
      panel.scrollIntoView({ block: 'start' });
    }, 'quiet');
    shortcut.setAttribute('aria-controls', panel.id);
    nav.append(shortcut);
  }
}
