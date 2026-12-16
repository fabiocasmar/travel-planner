import { copyTemplateForm } from './copy-template.mjs';
import { planningOf, stages } from '../domain/trips.mjs';
import { button, el, money } from './controls.mjs';

const byId = id => document.getElementById(id);

export function reportError(message) {
  byId('error').textContent = message;
  byId('error').hidden = !message;
}

export function showTrips(trips, { onFile, onExample, onOpen }) {
  byId('empty').hidden = trips.length > 0;
  const grouped = new Map([...stages, 'Archived'].map(stage => [stage, []]));
  for (const trip of trips) {
    const { stage, archived } = planningOf(trip);
    grouped.get(archived ? 'Archived' : stage).push(trip);
  }
  const entries = [];
  for (const [stage, group] of grouped) {
    for (const [index, trip] of group.entries()) {
      const item = el('li');
      const content = el('div', null, 'stage-group');
      if (!index) content.append(el('h3', stage));
      const row = el('div', null, 'row');
      const link = button(trip.title, () => onOpen(trip.tripId), 'trip-link');
      const period = trip.startDate ? trip.startDate + ' – ' + trip.endDate
        : ['Idea', planningOf(trip).timeWindow].filter(Boolean).join(' · ');
      row.append(link, el('span', period));
      content.append(row);
      item.append(content);
      entries.push(item);
    }
  }
  byId('trips').replaceChildren(...entries);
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
