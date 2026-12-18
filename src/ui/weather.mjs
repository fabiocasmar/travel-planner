import { calendarDate, feedback, t } from '../i18n/language.mjs';
import { site } from './site.mjs';
import { familyEnabled, freshnessHours, garments, localClock, periods, weatherAvailability, weatherReport, weatherStops } from '../domain/weather.mjs';
import { loadWeather, planningEntry, saveWeather } from '../storage/weather.mjs';
import { button, editor, el, field, select } from './controls.mjs';

const hour = 3600000;
const providers = new WeakMap();

// This is a read-only view of existing consent. Comparing the day never
// starts a forecast request or copies observations into trip storage.
export function planningWeather(panel, trip, day, visitId) {
  const stop = weatherStops(trip, day).find(item => item.visitId === visitId);
  return stop ? planningEntry(stop, loadWeather, providers.get(panel)?.planning) : null;
}
const periodChoices = () => periods.map(id => [id, t(id[0].toUpperCase() + id.slice(1))]);

function toggle(label, name, checked = false) {
  const input = field(label, name, 'yes', { type: 'checkbox', checked });
  input.className = 'choice';
  return input;
}

function weatherForm(stop, entry, preferences, save) {
  const period = select(t('Weather period'), 'period', [['', t('Choose period')], ...periodChoices()], stop.period || entry?.period);
  period.lastChild.disabled = Boolean(stop.period);
  period.lastChild.required = true;
  const number = { type: 'number', required: true, step: 'any' };
  const age = entry ? Math.max(0, Math.ceil((Date.now() - entry.checkedAt) / hour * 100) / 100) : 0;
  const context = toggle(t('Use trip preferences'), 'context', entry?.usePreferences);
  const children = toggle(t('Children are traveling'), 'children', entry?.children);
  const group = el('div');
  function updateGroup() {
    const hasPermission = context.lastChild.checked && familyEnabled(preferences());
    group.replaceChildren(...(hasPermission ? [children] : []));
  }
  context.onchange = updateGroup;
  updateGroup();
  const inputs = [
    el('small', [stop.name, calendarDate(stop.date), stop.timeZone].join(' · '), 'wide'),
    period, field(t('Forecast age (hours)'), 'age', age, { ...number, min: 0 }),
    field(t('Feels like (°C)'), 'temperature', entry?.feelsLike, number),
    field(t('Wind (km/h)'), 'wind', entry?.wind, { ...number, min: 0 }),
    field(t('Rain chance (%)'), 'rain', entry?.rain, { ...number, min: 0, max: 100 }),
    el('small', t('Enter the age of the forecast you checked. Advice expires after ') + freshnessHours + t(' hours.'), 'wide'),
    el('strong', t('Clothes you packed'), 'wide'),
    ...garments.map((name, index) => toggle(t(name), 'packed' + index, entry?.packed.includes(name))),
    toggle(t('Prefer extra breaks'), 'breaks', entry?.breaks),
    toggle(t('Need accessible stops'), 'access', entry?.accessible),
    context, group,
  ];
  editor(entry ? t('Update weather') : t('Add weather'), t('Save weather'), inputs, data => {
    return save({
      period: stop.period || data.period, checkedAt: Date.now() - Math.round(Number(data.age) * hour),
      feelsLike: Number(data.temperature), wind: Number(data.wind), rain: Number(data.rain),
      breaks: Boolean(data.breaks), accessible: Boolean(data.access),
      packed: garments.filter((_, i) => data['packed' + i]),
      usePreferences: Boolean(data.context), children: Boolean(data.children),
    });
  });
}

function appendAdvice(output, report) {
  if (report.wear.length) output.append(el('p', t('From your bag · ') + report.wear.map(key => t(key)).join(', ')));
  if (report.consider.length) output.append(el('p', t('Consider packing · ') + report.consider.map(key => t(key)).join(', ')));
  output.append(el('p', t(report.pace)));
  for (const reminder of report.reminders) output.append(el('small', feedback(reminder)));
}

export function todayWeather(trip, plan, now) {
  try {
    const day = trip.days.find(d => d.dayId === plan.dayId);
    const stop = weatherStops(trip, day).find(item => item.visitId === plan.stop.visitId);
    const entry = stop && loadWeather(stop);
    if (!entry) return t('No saved weather for this stop.');
    if (!weatherReport(stop, entry, {}, now).fresh) return t('Saved weather is out of date.');
    return t('Feels like {0} °C · {1}% rain', entry.feelsLike, entry.rain);
  } catch { return t('Weather unavailable in this view.'); }
}

export function renderWeather(trip, day, preferences) {
  const panel = el('details', null, 'panel');
  panel.id = 'trip-weather';
  const { stops, issues } = weatherAvailability(trip, day);
  function guidance() {
    const messages = {
      completed: t('All stops for this day are complete.'),
      date: t('Add trip dates to check the weather for this day.'),
      coordinates: t('Add coordinates to upcoming stops that have no location on the map.'),
      zone: t('Add a time zone to upcoming stops that have none.'),
      unsupportedZone: t('This device does not recognize a stop’s time zone. Choose a supported time zone for that stop.'),
    };
    for (const issue of issues) panel.append(el('small', messages[issue]));
  }
  if (!stops.length) {
    if (site.hostedWeather && issues.length) {
      panel.append(el('summary', t('Weather & clothing')));
      guidance();
    } else panel.hidden = true;
    return panel;
  }
  const picker = select(t('Weather stop'), 'stop', stops.map(stop => [
    stop.visitId, [stop.name, stop.city].filter(Boolean).join(' · '),
  ]));
  const output = el('div');
  output.setAttribute('aria-live', 'polite');
  const actions = el('div', null, 'actions tools');
  panel.append(el('summary', t('Weather & clothing')),
    el('small', t('Manual forecast for this outing. Saved only ') + site.privateLocation + t('. Your itinerary stays unchanged.')),
    picker, output, actions);
  const provider = site.hostedWeather?.(panel, { appendAdvice, scopedPreferences });
  if (provider) {
    guidance();
    providers.set(panel, provider);
    panel.append(provider.node);
  }

  function scopedPreferences() {
    try { return preferences.getTrip(trip.tripId); } catch { return {}; }
  }

  let timer;
  function refresh() {
    clearTimeout(timer);
    const stop = stops.find(item => item.visitId === picker.lastChild.value);
    const now = Date.now();
    const clock = el('small', t('Local time now · ') + calendarDate(localClock(now, stop.timeZone)));
    output.replaceChildren(el('p', [calendarDate(stop.date), stop.timeZone, stop.latitude + ', ' + stop.longitude].join(' · ')), clock);
    actions.replaceChildren();
    let entry;
    try {
      entry = loadWeather(stop);
    } catch {
      output.append(el('p', t('Saved weather is unavailable. Reopen the trip and try again.'), 'error'));
    }
    async function save(value) {
      await saveWeather(stop, value);
      if (panel.isConnected) document.getElementById('mobile-today')?.dispatchEvent(new Event('minute'));
      refresh();
    }
    const report = entry && weatherReport(stop, entry, entry.usePreferences ? scopedPreferences() : {}, now);
    provider?.display(stop, entry);
    // Switch advice at the age limit, even if it falls between minute ticks.
    function schedule(time) {
      const remaining = report?.fresh ? entry.checkedAt + freshnessHours * hour - time : 60000;
      timer = setTimeout(tick, Math.max(1, Math.min(60000, remaining)));
    }
    function tick() {
      if (!panel.open || !panel.isConnected) return;
      const time = Date.now();
      clock.textContent = t('Local time now · ') + calendarDate(localClock(time, stop.timeZone));
      if (entry && report.fresh !== weatherReport(stop, entry, {}, time).fresh) return refresh();
      schedule(time);
    }
    schedule(now);
    actions.append(button(entry ? t('Update weather') : t('Add weather'), () => weatherForm(stop, entry, scopedPreferences, save)));
    if (!entry) return;
    actions.append(button(t('Remove weather'), () => editor(t('Remove saved weather?'), t('Confirm removal'), [], () => save(null)), 'quiet'));
    output.append(el('h3', report.fresh ? t('Fresh manual entry') : t('Last saved weather')),
      el('small', t('Checked ') + calendarDate(report.checkedLocal) + t(' local time · ') + t(entry.period)),
      el('p', t('Feels like ') + entry.feelsLike + t(' °C · Wind ') + entry.wind + t(' km/h · Rain ') + entry.rain + '%'));
    if (!report.fresh) {
      output.append(el('p', t('This manual entry is out of date. Update it to use your own estimates.')));
      return;
    }
    appendAdvice(output, report);
  }
  picker.onchange = refresh;
  panel.ontoggle = () => {
    if (panel.open) refresh();
    else {
      clearTimeout(timer);
      provider?.clear();
      output.replaceChildren();
      actions.replaceChildren();
    }
  };
  return panel;
}
