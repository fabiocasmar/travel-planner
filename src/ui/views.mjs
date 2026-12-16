const byId = id => document.getElementById(id);

export function reportError(message) {
  byId('error').textContent = message;
  byId('error').hidden = !message;
}

export function showTrips(trips, { onFile, onExample }) {
  byId('empty').hidden = trips.length > 0;
  byId('trips').replaceChildren(...trips.map(trip => element('li', trip.title)));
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

function element(tag, label) {
  const item = document.createElement(tag);
  item.textContent = label;
  return item;
}

export function showPreview({ title, currency, days }) {
  const money = new Intl.NumberFormat('en', { style: 'currency', currency, currencyDisplay: 'code' });
  // Let Intl place the decimal point without rounding a large integer through division.
  const digits = money.resolvedOptions().maximumFractionDigits;
  byId('title').textContent = title;
  const itinerary = byId('itinerary');
  itinerary.replaceChildren();
  for (const { offset, area, stops } of days) {
    itinerary.append(element('h3', `Day ${offset + 1} · ${area}`));
    const list = document.createElement('ol');
    for (const stop of stops) {
      const row = document.createElement('li');
      row.append(element('span', stop.name), element('span', money.format(`${stop.estimateMinor}e-${digits}`)));
      list.append(row);
    }
    itinerary.append(list);
  }
  byId('preview').showModal();
}
