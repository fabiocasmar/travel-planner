import { copyTemplateForm } from './copy-template.mjs';
import { planningOf } from '../domain/trips.mjs';
import { visibleTrips } from '../domain/library.mjs';
import { button, el, money } from './controls.mjs';

const byId = id => document.getElementById(id);

export function reportError(message) {
  byId('error').textContent = message;
  byId('error').hidden = !message;
}

// Dates in a plan are calendar labels. Keep them anchored to the same day
// during formatting, but use the device's local day for upcoming departures.
const calendarZone = 'UTC';
const covers = ['coast', 'alpine', 'valley', 'skyline'];
const dates = new Intl.DateTimeFormat('en', {
  month: 'short', day: 'numeric', year: 'numeric', timeZone: calendarZone,
});

function today() {
  const now = new Date();
  const pad = n => String(n).padStart(2, '0');
  return [now.getFullYear(), pad(now.getMonth() + 1), pad(now.getDate())].join('-');
}

function tripCard(trip, index, duplicate, onOpen) {
  const { stage, timeWindow, archived } = planningOf(trip);
  const item = byId('trip-card').content.firstElementChild.cloneNode(true);
  const link = item.querySelector('button');
  link.querySelector('span').textContent = trip.title;
  link.title = trip.title;
  link.onclick = () => onOpen(trip.tripId);
  const info = item.querySelector('.trip-info');
  info.id = 'trip-info-' + index;
  link.setAttribute('aria-describedby', info.id);
  item.querySelector('.trip-art use').setAttribute('href', '#' + covers[index % covers.length]);
  item.querySelector('.trip-stage').textContent = archived ? 'Archived · ' + stage : stage;
  item.querySelector('.trip-place span').textContent = trip.destinations
    ? trip.destinations.join(' · ') || 'Destination undecided' : 'Destinations not shown';
  item.querySelector('.trip-period span').textContent = trip.startDate
    ? dates.formatRange(new Date(trip.startDate), new Date(trip.endDate))
    : 'Idea · ' + (timeWindow || 'Dates open');
  if (duplicate) item.querySelector('.trip-next small').textContent = duplicate;
  item.querySelector('.trip-next strong').textContent = archived || stage === 'Completed'
    ? 'Review trip' : trip.startDate ? 'Open trip' : 'Open idea';
  return item;
}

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
  function render() {
    const matches = visibleTrips(trips, {
      query: search.value, filter: filter.value, sort: sort.value, today: today(),
    });
    byId('trips').replaceChildren(...matches.map(trip => {
      const { index, number } = identities.get(trip.tripId);
      const count = counts.get(trip.title);
      return tripCard(trip, index, count > 1 ? number + ' of ' + count : '', onOpen);
    }));
    byId('trip-count').textContent = matches.length === 1 ? '1 trip' : matches.length + ' trips';
    byId('no-matches').hidden = !trips.length || matches.length > 0;
  }
  function clear() {
    search.value = '';
    filter.value = 'all';
  }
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
}

export function showPreview(template, save) {
  const { title, currency, days } = template;
  const preview = byId('preview');
  byId('title').textContent = title;
  const itinerary = byId('itinerary');
  const actions = el('div', null, 'actions');
  actions.append(button('Use this template', () => copyTemplateForm(template, save, preview), ''));
  itinerary.replaceChildren(el('p', 'Check current opening hours and prices before visiting.'), actions);
  for (const { offset, area, stops } of days) {
    itinerary.append(el('h3', `Day ${offset + 1}` + (area ? ' · ' + area : '')));
    const list = document.createElement('ol');
    for (const stop of stops) {
      const row = document.createElement('li');
      const label = stop.kind === 'meal' ? 'Meal · ' + stop.name : stop.name;
      row.append(el('span', label), el('span', currency ? money(stop.estimateMinor, currency) : stop.city));
      list.append(row);
    }
    itinerary.append(list);
  }
  preview.showModal();
}
