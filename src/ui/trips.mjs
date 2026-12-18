import { delayButton } from './delay.mjs';
import { scenariosButton } from './scenarios.mjs';
import { site } from './site.mjs';
import { summaryButton } from './wrap-up.mjs';
import { shortlistButton } from './shortlist.mjs';
import { calendarButton } from './calendar.mjs';
import { checklist } from './checklist.mjs';
import { renderReservations } from './reservations.mjs';
import { briefButton } from './brief.mjs';
import { createReview } from './proposals.mjs';
import { renderWeather } from './weather.mjs';
import { renderRoute } from './routes.mjs';
import { tripOverview } from '../domain/overview.mjs';
import { renderOverview } from './overview.mjs';
import { renderForecast } from './forecast.mjs';
import { ideaFields, ideaPanel, savePlan } from './ideas.mjs';
import { copyName, inspectDuplicate } from '../domain/ideas.mjs';
import { preparation } from '../domain/checklist.mjs';
import { expenseForm, renderLedger } from './ledger.mjs';
import { visitForm, renderPending, renderVisitTools } from './visits.mjs';
import { editVisit, upcomingVisits } from '../domain/visits.mjs';
import { renderDirections } from './transport.mjs';
import { parseAmount } from '../domain/trips.mjs';
import { button, decimal, editor, el, field, money, select } from './controls.mjs';

const parts = text => text ? text.split(',').map(value => value.trim()) : [];


export function tripFields(trip, idea) {
  const currency = field('Currency', 'currency', trip?.currency, { maxLength: 3 });
  currency.querySelector('input').setAttribute('list', 'currencies');
  const people = field('Travelers', 'travelers', trip?.participants.map(p => p.name).join(', '),
    { placeholder: 'Names, separated by commas' });
  const inputs = [
    field('Trip name', 'title', trip?.title, { maxLength: 200, required: idea }),
    field('Destinations', 'destinations', trip?.destinations.join(', '), { placeholder: 'Cities, separated by commas' }),
    ...(idea || (trip && !trip.startDate) ? [] : [
      field('Start date', 'startDate', trip?.startDate, { type: 'date' }),
      field('End date', 'endDate', trip?.endDate, { type: 'date' }),
    ]),
    currency,
    field('Budget', 'budget', decimal(trip?.budgetMinor, trip?.currency), { inputMode: 'decimal' }),
    people, ...ideaFields(trip),
  ];
  people.className = 'wide';
  return inputs;
}

export function tripForm(trip, idea, save, preferences, recovered) {
  const inputs = tripFields(trip, idea);
  const chooser = el('div', null, 'wide');
  const selected = trip ? () => ({}) : preferences.setupSelection(chooser);
  if (chooser.hasChildNodes()) inputs.push(chooser);
  const title = trip ? 'Edit trip' : idea ? 'Save an idea' : 'Create my trip';
  const submit = trip ? 'Save changes' : idea ? 'Save idea' : 'Create trip';
  // Keep insert-only retries on the original ID even after a lost response.
  const tripId = trip?.tripId ?? recovered?.tripId ?? (site.drafts && crypto.randomUUID());
  const persist = !trip && tripId ? (next, ...args) => save({ ...next, tripId }, ...args) : save;
  return editor(title, submit, inputs, data => {
    const currency = data.currency.trim().toUpperCase();
    const input = {
      title: data.title, destinations: parts(data.destinations), startDate: data.startDate, endDate: data.endDate,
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

function copyAction(container, trip, duplicate) {
  const id = trip.tripId;
  const action = button('Duplicate trip', () => {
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
  const name = field('Copy name', 'title', copyName(trip), { required: true, maxLength: 200 });
  const start = field('New start date', 'startDate', '', { type: 'date' });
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
  const form = editor('Duplicate trip', 'Create private copy', [
    name, start,
    el('small', trip.startDate ? 'Leave the date blank to keep the current dates.'
      : 'Leave the date blank to keep an undated idea.', 'wide'),
    choice('locations', 'Include addresses, route endpoints and map pins'),
    ...(trip.currency ? [choice('estimates', 'Include the trip budget and activity and travel estimates')] : []),
    ...(trip.checklist?.some(task => !task.reservationId) ? [choice('tasks', 'Include preparation tasks as open and unassigned')] : []),
    preview,
    el('p', 'Only you can access the new plan. Payments, bookings, booking reminders, notes, travelers, invitations, assistant access and history stay behind. Check times and prices again.', 'wide'),
    el('small', attemptId
      ? 'If saving is interrupted, retry here with the same choices. Check My trips and Trash before reopening this dialog to start a new copy.'
      : 'If saving is interrupted, check My trips before trying again. Use a different name for another copy.', 'wide'),
  ], async data => {
    const selected = options(data);
    inspectDuplicate(trip, selected);
    const grid = form.querySelector('.fields');
    // The shared editor locks submit, Cancel and Escape synchronously.
    // Keep the progress message outside the inert fields during the write.
    grid.inert = true;
    progress.hidden = false;
    progress.textContent = 'Creating private copy…';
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
    preview.replaceChildren(el('h3', 'Copy preview'), status);
    try {
      const { trip: copy, excluded } = inspectDuplicate(trip, options(Object.fromEntries(new FormData(form))));
      const dates = copy.startDate ? copy.startDate + ' – ' + copy.endDate : 'Undated';
      const tasks = preparation(copy);
      const count = copy.days.reduce((n, day) => n + day.visits.length, copy.pendingVisits?.length ?? 0);
      const duration = copy.days.length === 1 ? '1 day' : copy.days.length + ' days';
      const activities = count === 1 ? '1 activity' : count + ' activities';
      status.textContent = dates + ' · ' + duration + ' · ' + activities;
      const omissions = [];
      if (excluded.labels) omissions.push(excluded.labels === 1 ? '1 label' : excluded.labels + ' labels');
      if (excluded.tasks) omissions.push(excluded.tasks === 1 ? '1 task' : excluded.tasks + ' tasks');
      if (omissions.length) preview.append(el('p', omissions.join(' and ')
        + ' excluded to protect contact or booking details.', 'notice'));
      if (copy.destinations.length) preview.append(el('p', copy.destinations.join(' · ')));
      if (copy.budgetMinor != null) preview.append(el('p', 'Budget · ' + money(copy.budgetMinor, copy.currency)));
      const list = el('ul');
      const routes = copy.routeData;
      const pins = new Set(routes?.stops.filter(s => s.latitude != null && s.longitude != null).map(s => s.visitId));
      const estimate = item => item.estimateMinor == null ? '' : money(item.estimateMinor, copy.currency);
      const detail = visit => [visit.name, [visit.time, visit.timeZone].filter(Boolean).join(' '),
        visit.location, visit.city, pins.has(visit.visitId) && 'Map pin', estimate(visit)].filter(Boolean).join(' · ');
      for (const day of copy.days) {
        const route = routes?.days.find(row => row.dayId === day.dayId);
        const stops = day.visits.map(detail);
        const legs = routes?.legs.filter(leg => leg.dayId === day.dayId && leg.estimateMinor != null) ?? [];
        const items = [stops.join(' → '), route?.startTime, route?.origin && 'From · ' + route.origin,
          route?.returnTo && 'Return · ' + route.returnTo,
          legs.length && 'Travel estimates · ' + legs.map(estimate).join(' + ')].filter(Boolean);
        if (items.length) list.append(el('li', (day.date || 'Day ' + (day.offset + 1)) + ' · ' + items.join(' · ')));
      }
      for (const item of copy.pendingVisits ?? []) list.append(el('li', 'Pending · ' + detail(item)));
      for (const task of tasks) list.append(el('li', task.title + ' · ' + (task.due || 'Date pending')));
      preview.append(list);
    } catch (error) {
      status.textContent = error.message;
    }
  }
  form.oninput = render;
  render();
}

export function showTrip(container, trip, index, { home, save, duplicate, remove, download, preferences, wishlist, storage, openTrip }) {
  index = Math.max(0, Math.min(index, trip.days.length - 1));
  const day = trip.days[index];
  const settings = ideaPanel(trip, index, save, preferences);
  const review = createReview({
    trip, storage, save, index,
    canEdit: () => container.dataset.active === trip.tripId && !container.hidden && settings.isConnected,
  });
  const destination = trip.destinations.join(' · ');
  const people = trip.participants.length;
  const summary = [destination, trip.startDate ? trip.startDate + ' – ' + trip.endDate : 'No dates yet',
    people === 1 ? '1 traveler' : people + ' travelers',
    trip.budgetMinor == null ? trip.currency : money(trip.budgetMinor, trip.currency) + ' budget'];
  const actions = el('div', null, 'actions tools');
  const toolbar = el('div', null, 'row trip-toolbar');
  toolbar.append(button('My trips', home, 'quiet back'), button('Edit trip', () => tripForm(trip, false, save)));
  actions.append(
    button('Trip preferences', () => preferences.editTrip(trip.tripId), 'quiet'),
    copyAction(container, trip, duplicate),
    calendarButton(trip),
    button('Download backup', () => download('backup'), 'quiet'));
  if (storage.canDelete?.(trip.tripId) !== false) {
    actions.append(button('Delete trip', () => editor('Delete trip?', 'Confirm deletion', [
      el('p', site.deletion, 'wide'),
    ], remove), 'quiet danger'));
  }
  if (trip.planning?.stage === 'Completed') actions.prepend(summaryButton(trip, next => save(next, index), wishlist));
  const planning = el('div', null, 'actions tools');
  planning.append(shortlistButton(trip, preferences), scenariosButton(trip, openTrip), briefButton(trip, preferences, review, storage));
  settings.append(planning, actions, review.controls(), ...(site.chatControls?.(trip, storage, review) ?? []));
  settings.append(checklist(trip, next => save(next, index), container));
  if (trip.reservations?.length) {
    settings.append(el('small', 'Backups preserve reservation status and payments. Provider confirmation codes stay ' + site.privateLocation + '.'));
  }
  container.replaceChildren(toolbar, el('p', summary.filter(Boolean).join('  ·  '), 'summary'));
  const overview = tripOverview(trip);
  container.append(renderOverview(trip, overview, {
    index, save, editBudget: () => tripForm(trip, false, next => save(next, index)).elements.budget.focus(),
  }));
  site.sharing?.(container, trip.tripId);
  if (!day) {
    container.append(settings);
    return;
  }

  const picker = select('Trip day', 'day', trip.days.map(d => [d.offset, 'Day ' + (d.offset + 1) + (d.date ? ' · ' + d.date : '')]), index);
  picker.querySelector('select').onchange = e => {
    showTrip(container, trip, Number(e.target.value), { home, save, duplicate, remove, download, preferences, wishlist, storage, openTrip });
    container.querySelector('select[name=day]').focus();
  };
  picker.className = 'picker';
  const nav = el('nav', null, 'sections');
  nav.setAttribute('aria-label', 'Trip sections');
  container.append(picker, nav);
  const persist = next => save(next, index);
  const grid = el('div', null, 'agenda');
  const visits = section('Itinerary', button('Add activity', () => visitForm(trip, day, persist), ''));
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
    tools.querySelector('.actions').append(button('Save place', () => wishlist.saveVisit(visit), 'quiet'));
    for (const action of tools.querySelectorAll('button')) action.setAttribute('aria-describedby', name.id);
    label.append(tools);
    previous = visit;
    row.append(label);
    stops.append(row);
  }
  visits.append(stops.children.length ? stops : el('p', 'This day is open.'));
  if (day.date && stops.children.length) visits.append(delayButton(trip, day, preferences, review));
  visits.append(renderPending(trip, day, save, preferences, review.recover));
  const forecast = trip.currency ? renderForecast(trip, day, persist, { legs: overview.legs, plan: overview.plan, onExport: () => download('forecast') }) : null;
  const route = renderRoute(trip, day, save);
  const map = route.querySelector('svg[role="img"]');
  if (map) {
    map.id = 'day-map';
    map.setAttribute('tabindex', '-1');
    const jump = button('Map', () => {
      map.focus({ preventScroll: true });
      map.scrollIntoView({ block: 'center' });
    }, 'quiet');
    jump.setAttribute('aria-controls', map.id);
    toolbar.insertBefore(jump, toolbar.lastElementChild);
  }
  const sections = [['Plan', visits]];
  if (day.date) {
    const expenses = section('Expenses', trip.currency && button('Add expense', () => expenseForm(trip, day, persist)));
    expenses.append(trip.currency ? renderLedger(trip, day, persist)
      : el('p', 'Choose a currency in Edit trip to record expenses.'));
    grid.append(visits, expenses);
    container.append(grid, renderReservations(trip, day, save), renderWeather(trip, day, preferences));
    sections.push(['Costs', expenses]);
  } else {
    container.append(visits);
  }
  container.append(route);
  sections.push(['Route', route]);
  if (forecast) {
    container.append(forecast);
    sections.push(['Forecast', forecast]);
  }
  container.append(settings);
  sections.push(['Trip', settings]);
  for (const [label, panel] of sections) {
    const heading = panel.querySelector('h2');
    heading.tabIndex = -1;
    heading.id = 'heading-' + label.toLowerCase();
    panel.id = 'section-' + label.toLowerCase();
    panel.setAttribute('aria-labelledby', heading.id);
    const shortcut = button(label, () => {
      heading.focus({ preventScroll: true });
      panel.scrollIntoView({ block: 'start' });
    }, 'quiet');
    shortcut.setAttribute('aria-controls', panel.id);
    nav.append(shortcut);
  }
}
