import { familyEnabled, freshnessHours, garments, localClock, periods, weatherReport, weatherStops } from '../domain/weather.mjs';
import { loadWeather, saveWeather } from '../storage/weather.mjs';
import { button, editor, el, field, select } from './controls.mjs';

const hour = 3600000;
const periodChoices = periods.map(id => [id, id[0].toUpperCase() + id.slice(1)]);

function toggle(label, name, checked = false) {
  const input = field(label, name, 'yes', { type: 'checkbox', checked });
  input.className = 'choice';
  return input;
}

function weatherForm(stop, entry, preferences, save) {
  const period = select('Weather period', 'period', [['', 'Choose period'], ...periodChoices], stop.period || entry?.period);
  period.lastChild.disabled = Boolean(stop.period);
  period.lastChild.required = true;
  const number = { type: 'number', required: true, step: 'any' };
  const age = entry ? Math.max(0, Math.ceil((Date.now() - entry.checkedAt) / hour * 100) / 100) : 0;
  const context = toggle('Use trip preferences', 'context', entry?.usePreferences);
  const children = toggle('Children are traveling', 'children', entry?.children);
  const group = el('div');
  function updateGroup() {
    const hasPermission = context.lastChild.checked && familyEnabled(preferences());
    group.replaceChildren(...(hasPermission ? [children] : []));
  }
  context.onchange = updateGroup;
  updateGroup();
  const inputs = [
    el('small', [stop.name, stop.date, stop.timeZone].join(' · '), 'wide'),
    period, field('Forecast age (hours)', 'age', age, { ...number, min: 0 }),
    field('Feels like (°C)', 'temperature', entry?.feelsLike, number),
    field('Wind (km/h)', 'wind', entry?.wind, { ...number, min: 0 }),
    field('Rain chance (%)', 'rain', entry?.rain, { ...number, min: 0, max: 100 }),
    el('small', 'Enter the age of the forecast you checked. Advice expires after ' + freshnessHours + ' hours.', 'wide'),
    el('strong', 'Clothes you packed', 'wide'),
    ...garments.map((name, index) => toggle(name, 'packed' + index, entry?.packed.includes(name))),
    toggle('Prefer extra breaks', 'breaks', entry?.breaks),
    toggle('Need accessible stops', 'access', entry?.accessible),
    context, group,
  ];
  editor(entry ? 'Update weather' : 'Add weather', 'Save weather', inputs, data => {
    save({
      period: stop.period || data.period, checkedAt: Date.now() - Math.round(Number(data.age) * hour),
      feelsLike: Number(data.temperature), wind: Number(data.wind), rain: Number(data.rain),
      breaks: Boolean(data.breaks), accessible: Boolean(data.access),
      packed: garments.filter((_, i) => data['packed' + i]),
      usePreferences: Boolean(data.context), children: Boolean(data.children),
    });
  });
}

export function renderWeather(trip, day, preferences) {
  const panel = el('details', null, 'panel');
  const stops = weatherStops(trip, day);
  if (!stops.length) {
    panel.hidden = true;
    return panel;
  }
  const picker = select('Weather stop', 'stop', stops.map(stop => [
    stop.visitId, [stop.name, stop.city].filter(Boolean).join(' · '),
  ]));
  const output = el('div');
  output.setAttribute('aria-live', 'polite');
  const actions = el('div', null, 'actions tools');
  panel.append(el('summary', 'Weather & clothing'),
    el('small', 'Manual forecast for this outing. Saved only in this browser. Your itinerary stays unchanged.'),
    picker, output, actions);

  function scopedPreferences() {
    try { return preferences.getTrip(trip.tripId); } catch { return {}; }
  }

  let timer;
  function refresh() {
    clearTimeout(timer);
    const stop = stops.find(item => item.visitId === picker.lastChild.value);
    const now = Date.now();
    const clock = el('small', 'Local time now · ' + localClock(now, stop.timeZone));
    output.replaceChildren(el('p', [stop.date, stop.timeZone, stop.latitude + ', ' + stop.longitude].join(' · ')), clock);
    actions.replaceChildren();
    let entry;
    try {
      entry = loadWeather(stop);
    } catch {
      output.append(el('p', 'Saved weather is unavailable. Check browser storage access.', 'error'));
    }
    function save(value) {
      try { saveWeather(stop, value); } catch { throw new Error('Could not save weather. Check entries and local storage.'); }
      refresh();
    }
    const report = entry && weatherReport(stop, entry, entry.usePreferences ? scopedPreferences() : {}, now);
    // Do not leave a stale recommendation on screen if this panel stays open.
    function tick() {
      if (!panel.open || !panel.isConnected) return;
      const time = Date.now();
      clock.textContent = 'Local time now · ' + localClock(time, stop.timeZone);
      if (report?.fresh && !weatherReport(stop, entry, {}, time).fresh) return refresh();
      timer = setTimeout(tick, 60000);
    }
    timer = setTimeout(tick, 60000);
    actions.append(button(entry ? 'Update weather' : 'Add weather', () => weatherForm(stop, entry, scopedPreferences, save)));
    if (!entry) return;
    actions.append(button('Remove weather', () => editor('Remove saved weather?', 'Confirm removal', [], () => save(null)), 'quiet'));
    output.append(el('h3', report.fresh ? 'Fresh manual entry' : 'Last saved weather'),
      el('small', 'Checked ' + report.checkedLocal + ' local time · ' + entry.period),
      el('p', 'Feels like ' + entry.feelsLike + ' °C · Wind ' + entry.wind + ' km/h · Rain ' + entry.rain + '%'));
    if (!report.fresh) {
      output.append(el('p', 'This forecast is out of date. Update it to see suggestions.'));
      return;
    }
    if (report.wear.length) output.append(el('p', 'From your bag · ' + report.wear.join(', ')));
    if (report.consider.length) output.append(el('p', 'Consider packing · ' + report.consider.join(', ')));
    output.append(el('p', report.pace));
    for (const reminder of report.reminders) output.append(el('small', reminder));
  }
  picker.onchange = refresh;
  panel.ontoggle = () => {
    if (panel.open) refresh();
    else {
      clearTimeout(timer);
      output.replaceChildren();
      actions.replaceChildren();
    }
  };
  return panel;
}
