import { button, el, money } from './controls.mjs';

const byId = id => document.getElementById(id);

export function reportError(message) {
  byId('error').textContent = message;
  byId('error').hidden = !message;
}

export function showTrips(trips, { onFile, onExample, onOpen }) {
  byId('empty').hidden = trips.length > 0;
  byId('trips').replaceChildren(...trips.map(trip => {
    const row = el('li');
    const link = button(trip.title, () => onOpen(trip.tripId), 'trip-link');
    const dates = trip.days.length ? trip.startDate + ' – ' + trip.endDate : 'Idea';
    row.append(link, el('span', dates));
    return row;
  }));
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

export function showPreview({ title, currency, days }) {
  byId('title').textContent = title;
  const itinerary = byId('itinerary');
  itinerary.replaceChildren();
  for (const { offset, area, stops } of days) {
    itinerary.append(el('h3', `Day ${offset + 1} · ${area}`));
    const list = document.createElement('ol');
    for (const stop of stops) {
      const row = document.createElement('li');
      row.append(el('span', stop.name), el('span', money(stop.estimateMinor, currency)));
      list.append(row);
    }
    itinerary.append(list);
  }
  byId('preview').showModal();
}
