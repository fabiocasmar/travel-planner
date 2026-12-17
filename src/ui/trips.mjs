import { calendarDate, t } from '../i18n/language.mjs';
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
import { expenseForm, renderLedger } from './ledger.mjs';
import { visitForm, renderPending, renderVisitTools } from './visits.mjs';
import { editVisit, upcomingVisits } from '../domain/visits.mjs';
import { renderDirections } from './transport.mjs';
import { parseAmount } from '../domain/trips.mjs';
import { button, decimal, editor, el, field, money, select } from './controls.mjs';

const parts = text => text ? text.split(',').map(value => value.trim()) : [];


export function tripFields(trip, idea) {
  const currency = field(t('Currency'), 'currency', trip?.currency, { maxLength: 3 });
  currency.querySelector('input').setAttribute('list', 'currencies');
  const people = field(t('Travelers'), 'travelers', trip?.participants.map(p => p.name).join(', '),
    { placeholder: t('Names, separated by commas') });
  const inputs = [
    field(t('Trip name'), 'title', trip?.title, { maxLength: 200, required: idea }),
    field(t('Destinations'), 'destinations', trip?.destinations.join(', '), { placeholder: t('Cities, separated by commas') }),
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
  const inputs = tripFields(trip, idea);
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

export function showTrip(container, trip, index, { home, save, remove, download, preferences, wishlist, storage, openTrip, sharing }) {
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
  toolbar.append(button(t('My trips'), home, 'quiet back'), button(t('Edit trip'), () => tripForm(trip, false, save)));
  actions.append(
    button(t('Trip preferences'), () => preferences.editTrip(trip.tripId), 'quiet'),
    calendarButton(trip),
    button(t('Download backup'), () => download('backup'), 'quiet'));
  if (storage.canDelete?.(trip.tripId) !== false) {
    actions.append(button(t('Delete trip'), () => editor(t('Delete trip?'), t('Confirm deletion'), [
      el('p', site.deletion, 'wide'),
    ], remove), 'quiet danger'));
  }
  if (trip.planning?.stage === 'Completed') actions.prepend(summaryButton(trip, next => save(next, index), wishlist));
  const planning = el('div', null, 'actions tools');
  planning.append(shortlistButton(trip, preferences), scenariosButton(trip, openTrip), briefButton(trip, preferences, review, storage));
  settings.append(planning, actions, review.controls(), ...(site.chatControls?.(trip, storage, review) ?? []));
  settings.append(checklist(trip, next => save(next, index), container));
  if (trip.reservations?.length) {
    settings.append(el('small', t('Backups preserve reservation status and payments. Provider confirmation codes stay ') + site.privateLocation + '.'));
  }
  container.replaceChildren(toolbar, el('p', summary.filter(Boolean).join('  ·  '), 'summary'));
  const overview = tripOverview(trip);
  container.append(renderOverview(trip, overview, {
    index, save, editBudget: () => tripForm(trip, false, next => save(next, index)).elements.budget.focus(),
  }));
  if (sharing) container.append(sharing);
  else site.sharing?.(container, trip.tripId);
  if (!day) {
    container.append(settings);
    return;
  }

  const picker = select(t('Trip day'), 'day', trip.days.map(d => [d.offset, t('Day ') + (d.offset + 1) + (d.date ? ' · ' + calendarDate(d.date) : '')]), index);
  picker.querySelector('select').onchange = e => {
    showTrip(container, trip, Number(e.target.value), { home, save, remove, download, preferences, wishlist, storage, openTrip });
    container.querySelector('select[name=day]').focus();
  };
  picker.className = 'picker';
  const nav = el('nav', null, 'sections');
  nav.setAttribute('aria-label', t('Trip sections'));
  container.append(picker, nav);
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
  if (day.date && stops.children.length) visits.append(delayButton(trip, day, preferences, review));
  visits.append(renderPending(trip, day, save, preferences, review.recover));
  const forecast = trip.currency ? renderForecast(trip, day, persist, { legs: overview.legs, plan: overview.plan, onExport: () => download('forecast') }) : null;
  const route = renderRoute(trip, day, save);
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
  const sections = [['Plan', visits]];
  if (day.date) {
    const expenses = section(t('Expenses'), trip.currency && button(t('Add expense'), () => expenseForm(trip, day, persist)));
    expenses.append(trip.currency ? renderLedger(trip, day, persist)
      : el('p', t('Choose a currency in Edit trip to record expenses.')));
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
    const shortcut = button(t(label), () => {
      heading.focus({ preventScroll: true });
      panel.scrollIntoView({ block: 'start' });
    }, 'quiet');
    shortcut.setAttribute('aria-controls', panel.id);
    nav.append(shortcut);
  }
}
