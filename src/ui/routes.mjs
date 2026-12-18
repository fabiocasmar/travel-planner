import { mapButton } from './geographic-map.mjs';
import { feedback, t, travelMode } from '../i18n/language.mjs';
import { labelLeg, operatorKey, servicesFor } from './transport.mjs';
import {
  applyOrder, configureRoute, dayRules, saveMeal, stopRules, suggestOrder, validateRoute,
} from '../domain/routes.mjs';
import { directions, modes } from '../domain/transport.mjs';
import { parseAmount } from '../domain/trips.mjs';
import { pendingVisits, upcomingVisits } from '../domain/visits.mjs';
import { button, decimal, editor, el, field, money, select } from './controls.mjs';

const modeOptions = () => [['', t('Choose mode')], ...modes.map(({ id, label }) => [id, t(label)])];
const optional = text => text ? Number(text) : null;
const duration = (text, name, value) => field(text, name, value ?? '', { type: 'number', min: 0, max: 1440 });
const timeInput = (text, name, value) => field(text, name, value, { type: 'time' });
const accessInput = value => select(t('Accessible'), 'access', [['', t('Unknown')], ['yes', t('Yes')], ['no', t('No')]],
  value == null ? '' : value ? 'yes' : 'no');
const access = option => option ? option === 'yes' : null;
const amount = (value, currency) => value == null || !currency ? t('Unknown') : money(value, currency);
const mins = value => value == null ? t('Unknown') : value + t(' min');

function toggle(title, name, checked) {
  const label = field(title, name, 'yes', { type: 'checkbox', checked });
  label.className = 'choice';
  return label;
}

function settingsForm(trip, day, save) {
  const settings = dayRules(trip, day);
  const zone = field(t('Day time zone'), 'zone', settings.timeZone ?? '');
  zone.lastChild.setAttribute('list', 'zones');
  editor(t('Route settings'), t('Save route settings'), [
    timeInput(t('Start time'), 'startTime', settings.startTime), zone,
    field(t('Start location'), 'origin', settings.origin),
    field(t('Return location'), 'returnTo', settings.returnTo),
    select(t('Return mode'), 'returnMode', modeOptions(), settings.returnMode),
    timeInput(t('Latest return'), 'returnBy', settings.returnBy),
    duration(t('Daily walking limit (min)'), 'limit', settings.walkingLimit),
    field(t('Walking time (%)'), 'pace', settings.pacePercent, { type: 'number', min: 1, max: 1000, required: true }),
    el('small', t('100% keeps the saved walking time. Use 125% for a slower pace.'), 'wide'),
    toggle(t('Require accessible stops and travel'), 'accessible', settings.accessible),
  ], data => save(configureRoute(trip, { days: [{
    dayId: day.dayId, timeZone: data.zone.trim(), startTime: data.startTime, returnBy: data.returnBy,
    origin: data.origin.trim(), returnTo: data.returnTo.trim(), returnMode: data.returnMode,
    walkingLimit: optional(data.limit), pacePercent: Number(data.pace), accessible: Boolean(data.accessible),
  }] })));
}

function stopForm(trip, visit, save) {
  const rule = stopRules(trip, visit.visitId);
  const coordinate = { type: 'number', step: 'any' };
  editor(t('Stop details'), t('Save stop details'), [
    el('p', visit.name, 'wide'),
    timeInput(t('Opens'), 'opens', rule.opens), timeInput(t('Closes'), 'closes', rule.closes),
    toggle(t('Open all day'), 'alwaysOpen', rule.alwaysOpen), accessInput(rule.accessible),
    duration(t('Entry buffer (min)'), 'buffer', rule.bufferMinutes), duration(t('Protected rest after (min)'), 'rest', rule.breakMinutes),
    field(t('Latitude'), 'lat', rule.latitude ?? '', coordinate), field(t('Longitude'), 'lon', rule.longitude ?? '', coordinate),
    toggle(t('Meal stop'), 'meal', rule.meal),
    duration(t('Minimum visit (min)'), 'minimum', rule.minimumMinutes),
    el('small', t('Only set a minimum if a shorter visit is acceptable. Any reduction needs separate approval.'), 'wide'),
  ], data => save(configureRoute(trip, { stops: [{
    visitId: visit.visitId, opens: data.alwaysOpen ? '' : data.opens, closes: data.alwaysOpen ? '' : data.closes,
    alwaysOpen: Boolean(data.alwaysOpen), bufferMinutes: Number(data.buffer), breakMinutes: Number(data.rest),
    accessible: access(data.access), meal: Boolean(data.meal), latitude: optional(data.lat), longitude: optional(data.lon),
    minimumMinutes: optional(data.minimum),
  }] })));
}

function mealForm(trip, visit, save) {
  const fields = [
    field(t('Restaurant name'), 'name', visit.name, { required: true }),
    field(t('Restaurant location'), 'location', visit.location),
    el('small', t('Changing the venue replaces this activity and clears its old travel times and opening hours.'), 'wide'),
  ];
  if (trip.currency) fields.push(field(t('Meal estimate'), 'estimate',
    decimal(visit.estimateMinor, trip.currency), { inputMode: 'decimal' }));
  if (visit.fixed) {
    const confirm = toggle(t('Confirm the fixed stop change'), 'confirm', false);
    confirm.lastChild.required = true;
    fields.push(confirm);
  }
  editor(t('Choose restaurant'), t('Save restaurant'), fields, data => save(saveMeal(trip, visit.visitId, {
    name: data.name.trim(), location: data.location.trim(),
    estimateMinor: data.estimate ? parseAmount(data.estimate, trip.currency) : null,
  }, Boolean(data.confirm))));
}

function travelForm(trip, day, save, leg) {
  const rules = dayRules(trip, day);
  const stops = [...upcomingVisits(trip, day), ...pendingVisits(trip)];
  const points = stops.map(visit => [visit.visitId, visit.name]);
  const from = select(t('From'), 'origin', rules.origin ? [['', t('Start · ') + rules.origin], ...points] : points,
    leg?.fromId ?? (leg ? '' : undefined));
  const to = select(t('To'), 'target', rules.returnTo ? [...points, ['', t('Return · ') + rules.returnTo]] : points,
    leg?.toId ?? (leg ? '' : undefined));
  const mode = select(t('Travel mode'), 'mode', modeOptions(), leg?.mode);
  const fields = [from, to, mode, duration(t('Minutes'), 'minutes'), duration(t('Walking minutes'), 'walking'), accessInput()];
  if (trip.currency) fields.push(field(t('Fare estimate'), 'fare', '', { inputMode: 'decimal' }));
  fields.push(el('small', t('Use a saved estimate for this direction. Leave unknown times and fares blank. The destination’s selected mode takes priority.'), 'wide'));
  const form = editor(t('Add travel time'), t('Save travel time'), fields, data => {
    if (!data.mode || data.origin === data.target) throw new Error(t('Choose two different stops and a travel mode.'));
    return save(configureRoute(trip, { legs: [{
      dayId: day.dayId, fromId: data.origin || null, toId: data.target || null, mode: data.mode,
      minutes: optional(data.minutes), walkingMinutes: data.mode === 'walking' ? optional(data.minutes) : optional(data.walking),
      accessible: access(data.access), estimateMinor: data.fare ? parseAmount(data.fare, trip.currency) : null,
    }] }));
  });
  const inputs = form.elements;
  function load() {
    const saved = trip.routeData?.legs.find(item => item.dayId === day.dayId &&
      item.fromId === (inputs.origin.value || null) && item.toId === (inputs.target.value || null) &&
      item.mode === inputs.mode.value);
    inputs.minutes.value = saved?.minutes ?? '';
    inputs.walking.value = saved?.walkingMinutes ?? '';
    inputs.walking.disabled = inputs.mode.value === 'walking';
    inputs.access.value = saved?.accessible == null ? '' : saved.accessible ? 'yes' : 'no';
    if (inputs.fare) inputs.fare.value = decimal(saved?.estimateMinor, trip.currency);
  }
  inputs.origin.onchange = inputs.mode.onchange = load;
  inputs.target.onchange = () => {
    inputs.mode.value = stops.find(visit => visit.visitId === inputs.target.value)?.mode ?? rules.returnMode;
    load();
  };
  load();
}

function svg(tag, attributes) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  return node;
}

// Fit all pins together. Use a numbered sequence when coordinates are absent,
// repeated, or too close to distinguish on a phone.
export function mapView(trip, timeline) {
  const rules = timeline.map(row => stopRules(trip, row.visitId));
  const scale = (key, size) => {
    const values = rules.map(stop => stop[key]);
    const lo = Math.min(...values), hi = Math.max(...values);
    return value => hi === lo ? size / 2 : (value - lo) / (hi - lo) * size;
  };
  const x = scale('longitude', 250), y = scale('latitude', 170);
  let points = rules.map(stop => [25 + x(stop.longitude), 195 - y(stop.latitude)]);
  const fitted = rules.every(rule => rule.latitude != null) && points.every(([a, b], i) =>
    points.slice(0, i).every(([c, d]) => Math.hypot(c - a, d - b) >= 34));
  if (!fitted) points = rules.map((_, i) => {
    const row = Math.floor(i / 4);
    const count = Math.min(4, rules.length - row * 4);
    const column = row % 2 === 0 ? i % 4 : count - 1 - i % 4;
    return [150 + (column - (count - 1) / 2) * 76, 30 + row * 60];
  });
  const height = fitted ? 220 : Math.ceil(points.length / 4) * 60;
  const map = svg('svg', { viewBox: '0 0 300 ' + height, width: '100%', role: 'img', 'aria-label': t('Schematic route in visit order') });
  map.append(svg('polyline', { points: points.join(' '), stroke: '#71988c', 'stroke-width': 3, fill: 'none' }));
  for (const [i, [cx, cy]] of points.entries()) {
    const { visitId, number, name } = timeline[i];
    const pin = svg('g', { 'data-visit-id': visitId, transform: 'translate(' + cx + ' ' + cy + ')' });
    const title = svg('title', {});
    title.textContent = number + '. ' + name;
    const label = svg('text', { 'text-anchor': 'middle', y: 5, fill: 'white', stroke: 'none', 'font-size': 13 });
    label.textContent = number;
    pin.append(title, svg('circle', { r: 16, fill: '#12594e', stroke: 'white' }), label);
    map.append(pin);
  }
  const wrapper = el('div');
  wrapper.append(map, el('small', fitted ? t('Schematic path fitted to saved coordinates.') : t('Schematic path in visit order, not to scale.')));
  return wrapper;
}

function legView(trip, day, save, leg) {
  const rules = dayRules(trip, day);
  const from = day.visits.find(stop => stop.visitId === leg.fromId);
  const to = day.visits.find(stop => stop.visitId === leg.toId);
  const origin = from?.location ?? rules.origin;
  const destination = to?.location ?? rules.returnTo;
  const { url, label, warning } = directions({
    services: servicesFor(trip.tripId, to?.city, leg.mode),
    origin, destination, city: to?.city, mode: leg.mode,
  });
  const line = el('div');
  line.dataset.legId = leg.legId;
  line.className = 'leg';
  line.addEventListener('operatorchange', event => {
    if (event.detail === operatorKey(trip.tripId, to?.city, leg.mode)) {
      line.replaceWith(legView(trip, day, save, leg));
    }
  });
  const text = t(label) + ' · ' + mins(leg.minutes) + (trip.currency ? ' · ' + amount(leg.estimateMinor, trip.currency) : '');
  if (url) {
    const link = el('a', text);
    labelLeg(link, origin, destination);
    link.href = url;
    link.rel = 'noreferrer';
    link.target = '_blank';
    link.dataset.legId = leg.legId;
    line.append(el('small', origin.trim() + ' → ' + destination.trim()), link);
  } else {
    line.append(el('small', text), el('small', t(warning)));
  }
  line.append(button(t('Edit travel time'), () => travelForm(trip, day, save, leg), 'quiet'));
  return line;
}

function previewForm(trip, day, save) {
  const preview = suggestOrder(trip, day);
  const fields = [
    el('p', preview.timeline.map(row => row.name).join(' → '), 'wide'),
    el('p', t('Change in walking · ') + mins(preview.extraWalkingMinutes)),
    el('p', t('Change in travel cost · ') + amount(preview.costDeltaMinor, trip.currency)),
    el('p', t('Travel · ') + mins(preview.travelMinutes)),
    el('p', t('Total elapsed · ') + mins(preview.elapsedMinutes)),
  ];
  for (const row of preview.timeline) {
    const leg = preview.legs.find(item => item.legId === row.legId);
    fields.push(el('small', [row.number + '. ' + row.name, leg && travelMode(leg.mode) + ' ' + mins(leg.minutes),
      row.start + ' – ' + row.departure, row.breakMinutes + t(' min rest')].filter(Boolean).join(' · '), 'wide'));
  }
  const available = preview.changed && preview.status === 'verified';
  if (!available) fields.push(el('p', [...preview.blockers, ...preview.missing].map(feedback).join(' ') ||
    t('No faster verified order found among the alternatives checked.'), 'wide'));
  editor(t('Suggested order'), available ? t('Apply order') : t('Close'), fields,
    () => available && save(applyOrder(trip, day, preview)));
}

export function renderRoute(trip, day, save, mapOptions) {
  const persist = next => save(next, day.offset);
  const panel = el('section', null, 'panel');
  panel.append(el('h2', t('Route & meals')));
  if (mapOptions) panel.append(mapButton(trip, day, mapOptions));
  const visits = upcomingVisits(trip, day);
  const pending = pendingVisits(trip);
  if (!visits.length) {
    panel.append(el('p', t('No route planned. Keep the day open or add an activity.')));
    if (!pending.length) return panel;
  }
  const actions = el('div', null, 'actions tools');
  actions.append(button(t('Route settings'), () => settingsForm(trip, day, persist)),
    button(t('Add travel time'), () => travelForm(trip, day, persist)));
  if (visits.length > 1) actions.append(button(t('Suggest order'), () => previewForm(trip, day, persist)));
  panel.append(actions, el('small', t('Times use your saved directional estimates and walking pace. No live traffic.')));
  if (pending.length) {
    const details = el('details');
    details.id = 'trip-pending-stops';
    details.append(el('summary', t('Pending stop details')));
    for (const visit of pending) details.append(button(visit.name, () => stopForm(trip, visit, persist), 'quiet'));
    panel.append(details);
  }
  if (!visits.length) return panel;

  const route = validateRoute(trip, day);
  panel.append(el('h3', t('Route · ') + t(route.status) + (route.tight ? t(' · Tight fit') : '')),
    el('p', t('Travel · ') + mins(route.travelMinutes) + t(' · Walking · ') + mins(route.walkingMinutes)));
  for (const message of [...route.blockers, ...route.missing]) panel.append(el('small', feedback(message)));
  const grid = el('div', null, 'agenda');
  const list = el('ol');
  for (const row of route.timeline) {
    const visit = visits[row.number - 1];
    const item = el('li');
    item.dataset.visitId = row.visitId;
    const detail = el('div');
    const leg = route.legs.find(leg => leg.legId === row.legId);
    if (leg) detail.append(legView(trip, day, persist, leg));
    detail.append(el('strong', row.number + '. ' + row.name), el('small', [
      row.meal && t('Meal'), row.meal && amount(visit.estimateMinor, trip.currency),
      route.missing.length ? t('Check times') : row.start + ' – ' + row.departure,
      row.breakMinutes && row.breakMinutes + t(' min rest'), row.waitMinutes && row.waitMinutes + t(' min wait'),
      row.slackMinutes != null && row.slackMinutes + t(' min margin'),
    ].filter(Boolean).join(' · ')));
    const controls = el('div', null, 'actions tools');
    controls.append(button(t('Stop details'), () => stopForm(trip, visit, persist), 'quiet'),
      button(row.meal ? t('Change restaurant') : t('Choose restaurant'), () => mealForm(trip, visit, persist), 'quiet'));
    detail.append(controls);
    item.append(detail);
    list.append(item);
  }
  const home = route.legs.find(leg => leg.toId === null);
  if (home) {
    const item = el('li');
    item.append(el('h3', t('Return')), legView(trip, day, persist, home));
    list.append(item);
  }
  grid.append(mapView(trip, route.timeline), list);
  panel.append(grid);
  return panel;
}
