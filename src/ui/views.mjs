import { bindText, dateRange, t } from '../i18n/language.mjs';
import { copyTemplateForm } from './copy-template.mjs';
import { planningOf } from '../domain/trips.mjs';
import { openTaskCount } from '../domain/checklist.mjs';
import { departures, visibleTrips } from '../domain/library.mjs';
import { button, el, money, select } from './controls.mjs';

const byId = id => document.getElementById(id);

export function reportError(message) {
  bindText(byId('error'), typeof message === 'function' ? message : () => message);
  byId('error').hidden = !message;
}

// Dates in a plan are calendar labels. Keep them anchored to the same day
// during formatting, but use the device's local day for upcoming departures.
const covers = ['coast', 'alpine', 'valley', 'skyline'];

function today() {
  const now = new Date();
  const pad = n => String(n).padStart(2, '0');
  return [now.getFullYear(), pad(now.getMonth() + 1), pad(now.getDate())].join('-');
}

function duplicateNumber({ number, total }) {
  return total ? number + t(' of ') + total : '';
}

function tripCard(trip, identity, onOpen) {
  const { index } = identity;
  const duplicate = duplicateNumber(identity);
  const { stage, timeWindow, archived } = planningOf(trip);
  const item = byId('trip-card').content.firstElementChild.cloneNode(true);
  const link = item.querySelector('button');
  link.querySelector('span').textContent = trip.title;
  link.id = 'open-trip-' + index;
  link.title = trip.title;
  link.onclick = () => onOpen(trip.tripId);
  const info = item.querySelector('.trip-info');
  info.id = 'trip-info-' + index;
  link.setAttribute('aria-describedby', info.id);
  item.querySelector('.trip-art use').setAttribute('href', '#' + covers[index % covers.length]);
  item.querySelector('.trip-stage').textContent = archived ? t('Archived · ') + t(stage) : t(stage);
  item.querySelector('.trip-place span').textContent = trip.destinations
    ? trip.destinations.join(' · ') || t('Destination undecided') : t('Destinations not shown');
  item.querySelector('.trip-period span').textContent = trip.startDate
    ? dateRange(trip.startDate, trip.endDate)
    : t('Idea · ') + (timeWindow || t('Dates open'));
  if (duplicate) item.querySelector('.trip-next small').textContent = duplicate;
  item.querySelector('.trip-next strong').textContent = archived || stage === 'Completed'
    ? t('Review trip') : trip.startDate ? t('Open trip') : t('Open idea');
  return item;
}

function showDepartures(trips, date, identities, onOpen) {
  const panel = byId('departures');
  panel.replaceChildren();
  const next = departures(trips, date).slice(0, 3);
  panel.hidden = !next.length;
  for (const [i, { trip, days }] of next.entries()) {
    const identity = identities.get(trip.tripId);
    const { index } = identity;
    const duplicate = duplicateNumber(identity);
    const card = el('div');
    const timing = days === 0 ? t('Today') : days === 1 ? t('Tomorrow') : t('In {0} days', days);
    const count = trip.openTasks ?? (trip.participants ? openTaskCount(trip) : null);
    const name = i === 0 ? t('Next departure') : t('Also coming up');
    const task = count === null ? t('Check tasks') : count === 0 ? t('No open tasks')
      : count === 1 ? t('1 open task') : t('{0} open tasks', count);
    const shortcut = button(task, () => onOpen(trip.tripId, true), 'quiet');
    shortcut.id = 'prepare-trip-' + index;
    shortcut.setAttribute('aria-label', task + ' · ' + t('Prepare for departure {0}', i + 1));
    const info = el('strong', timing + ' · ' + dateRange(trip.startDate, trip.startDate));
    info.id = 'departure-' + i;
    const title = el('span', duplicate ? trip.title + ' · ' + duplicate : trip.title);
    title.id = 'destination-' + i;
    shortcut.setAttribute('aria-describedby', title.id + ' ' + info.id);
    card.append(el('small', name), info, title, shortcut);
    panel.append(card);
  }
}

let stopCalendar;
export function showTrips(trips, { onFile, onExample, onOpen }) {
  const search = byId('trip-search');
  const filter = byId('trip-filter');
  const sort = byId('trip-sort');
  byId('empty').hidden = trips.length > 0;
  byId('trip-search-warning').hidden = trips.every(trip => Array.isArray(trip.destinations));
  byId('trip-controls').hidden = trips.length === 0;
  byId(trips.length ? 'page-heading' : 'empty').append(byId('trip-actions'));

  // Keep duplicate numbers and artwork stable while filtering and sorting.
  const identities = new Map();
  const counts = new Map();
  for (const [index, trip] of visibleTrips(trips, {}).entries()) {
    const number = (counts.get(trip.title) ?? 0) + 1;
    counts.set(trip.title, number);
    identities.set(trip.tripId, { index, number });
  }
  for (const trip of trips) {
    const identity = identities.get(trip.tripId);
    const count = counts.get(trip.title);
    if (count > 1) identity.total = count;
  }
  let renderedDate;
  function render() {
    const date = today();
    renderedDate = date;
    showDepartures(search.value.trim() || filter.value !== 'all' ? [] : trips, date, identities, onOpen);
    const matches = visibleTrips(trips, {
      query: search.value, filter: filter.value, sort: sort.value, today: date,
    });
    byId('trips').replaceChildren(...matches.map(trip => tripCard(trip, identities.get(trip.tripId), onOpen)));
    byId('trip-count').textContent = matches.length === 1 ? t('1 trip') : matches.length + t(' trips');
    byId('no-matches').hidden = !trips.length || matches.length > 0;
  }
  function clear() {
    search.value = '';
    filter.value = 'all';
  }
  stopCalendar?.();
  let wake;
  const refreshDate = () => {
    clearTimeout(wake);
    if (document.hidden || byId('library').hidden) return;
    if (renderedDate !== today()) {
      // Button IDs follow the trip and action, even when their positions change.
      const active = document.activeElement;
      const restore = active?.matches('#departures button, #trips button') && active.id;
      render();
      // The empty-state action can stay connected inside a hidden panel.
      // Keep any control that is still visible in place.
      if (active && (!active.isConnected || active.closest('[hidden]'))) {
        const replacement = restore && byId(restore);
        (replacement || document.querySelector('h1')).focus();
      }
    }
    const now = new Date();
    const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    wake = setTimeout(refreshDate, Math.max(1000, midnight - now));
  };
  stopCalendar = () => {
    clearTimeout(wake);
    document.removeEventListener('visibilitychange', refreshDate);
  };
  if (!trips.length) clear();
  search.oninput = filter.onchange = sort.onchange = render;
  byId('clear-filters').onclick = () => {
    clear();
    render();
    search.focus();
  };
  render();
  const input = byId('template');
  byId('open').onclick = () => input.click();
  input.onchange = () => {
    const [file] = input.files;
    input.value = '';
    if (file) onFile(file);
  };
  if (onExample) {
    const button = byId('example');
    button.hidden = false;
    button.onclick = async () => {
      button.disabled = true;
      try { await onExample(); } finally { button.disabled = false; }
    };
  }
  byId('library').hidden = false;
  document.addEventListener('visibilitychange', refreshDate);
  refreshDate();
}

export function showPreview(content, save) {
  const preview = byId('preview');
  const itinerary = byId('itinerary');
  const examples = Array.isArray(content) ? content : [content];
  const chooser = examples.length > 1 && select(t('Fictional templates'), 'exampleChoice',
    examples.map(({ title }, i) => [i, title]), 0);
  const details = el('div');
  itinerary.replaceChildren();
  if (chooser) {
    bindText(chooser, () => t('Fictional templates'));
    chooser.onchange = event => render(examples[Number(event.target.value)]);
    itinerary.append(chooser);
  }
  itinerary.append(details);
  function render(template) {
    const { title, currency, days, attribution, schemaVersion } = template;
    byId('title').textContent = title;
    bindText(byId('preview-info'), () => schemaVersion === 1 ? t('Fictional estimates. This preview won’t save a trip.')
      : t('This preview saves nothing. Create a private copy to use these places.'));
    const actions = el('div', null, 'actions');
    const label = () => t('Use this template');
    actions.append(bindText(button(label(), () => copyTemplateForm(template, save, preview), ''), label, label));
    // Leave the chooser mounted so native keyboard selection keeps focus.
    details.replaceChildren();
    const credit = () => attribution || (Array.isArray(content) ? t('Travel Planner examples') : t('Not provided'));
    details.append(bindText(el('p'), () => t('Template version {0} · Credit · {1}', schemaVersion, credit())),
      bindText(el('p'), () => currency
        ? t('Includes the title, day order, areas, activities, meals and fictional estimates in {0}.', currency)
        : t('Only the title, day order, places, cities and meal labels are copied. Credit stays in the template.')),
      bindText(el('p'), () => t('You choose the dates and travelers. No access, payments or private notes are imported.')),
      bindText(el('p'), () => t('Check current opening hours and prices before visiting.')), actions);
    for (const { offset, area, stops } of days) {
      details.append(bindText(el('h3'), () => t('Day {0}', offset + 1) + (area ? ' · ' + area : '')));
      if (!stops.length) details.append(bindText(el('small'), () => t('Empty day')));
      const list = document.createElement('ol');
      for (const stop of stops) {
        const row = document.createElement('li');
        row.append(bindText(el('span'), () => stop.kind === 'meal' ? t('Meal · ') + stop.name : stop.name),
          bindText(el('span'), () => currency ? money(stop.estimateMinor, currency) : stop.city));
        list.append(row);
      }
      details.append(list);
    }
  }
  render(examples[0]);
  preview.onclose = () => {
    itinerary.replaceChildren();
    byId('title').textContent = '';
    byId('preview-info').textContent = '';
  };
  preview.showModal();
}
