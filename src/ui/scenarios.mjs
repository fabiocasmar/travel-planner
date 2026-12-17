import { site } from './site.mjs';
import { openPriceTracker } from './quotes.mjs';
import {
  archiveScenario, categoryLabels, compareScenarios, duplicateScenario, upsertScenario,
} from '../domain/scenarios.mjs';
import { savedCandidates } from '../domain/shortlist.mjs';
import { modes } from '../domain/transport.mjs';
import { endDateFor, parseAmount } from '../domain/trips.mjs';
import { loadScenarios, promoteScenario, saveScenarios } from '../storage/scenarios.mjs';
import { loadShortlist } from '../storage/shortlist.mjs';
import { button, decimal, editor, el, field, money, select } from './controls.mjs';

const categories = Object.entries(categoryLabels);
const currencies = label => {
  const input = label.querySelector('input');
  input.setAttribute('list', 'currencies');
  input.maxLength = 3;
  return label;
};

function stopEditor(stops) {
  const container = el('div', null, 'wide');
  let count = 0;
  function add(stop) {
    const key = String(count++);
    const row = el('div', null, 'fields comparison');
    row.dataset.key = key;
    const moves = el('div', null, 'actions tools wide');
    moves.append(button('Move earlier', () => {
      if (row.previousElementSibling) container.insertBefore(row, row.previousElementSibling);
    }), button('Move later', () => {
      if (row.nextElementSibling) container.insertBefore(row.nextElementSibling, row);
    }), button('Remove stop', () => row.remove(), 'quiet danger'));
    const name = field('Stop name', 'name' + key, stop?.name, { required: true, maxLength: 200 });
    row.append(
      field('Day number', 'day' + key, stop?.day ?? 1, { type: 'number', min: 1, required: true }),
      name, select('Mode to stop', 'mode' + key, [['', 'Unspecified'], ...modes.map(m => [m.id, m.label])], stop?.mode),
      moves,
    );
    container.append(row);
    if (!stop) name.querySelector('input').focus();
  }
  for (const stop of stops) add(stop);
  return {
    fields: [container, button('Add stop', () => add())],
    read: data => [...container.children].map(({ dataset: { key } }) => ({
      day: Number(data['day' + key]), name: data['name' + key].trim(), mode: data['mode' + key],
    })),
  };
}

function scenarioForm(trip, list, save, existing, candidate) {
  const code = existing?.currency || candidate?.currency || trip.currency;
  const allowance = existing ? existing.budgetMinor : code === trip.currency ? trip.budgetMinor : null;
  const amountField = (label, key, value) => field(label, key, decimal(value, code), { inputMode: 'decimal' });
  const itinerary = stopEditor(existing?.stops ?? []);
  const fields = [
    field('Scenario name', 'name', existing?.name ?? candidate?.destination, { maxLength: 200, required: true }),
    field('Destination', 'destination', existing?.destination ?? candidate?.destination ?? trip.destinations[0],
      { maxLength: 150, required: true }),
    field('Travel window', 'window', existing?.window ?? candidate?.window ?? trip.planning?.timeWindow, { maxLength: 200 }),
    field('Start date', 'startDate', existing?.startDate ?? trip.startDate, { type: 'date' }),
    field('Days', 'days', existing?.days ?? (trip.days.length || 1), { type: 'number', min: 1, required: true }),
    field('Travelers in group', 'people', existing?.people ?? trip.participants.length, { type: 'number', min: 1, required: true }),
    field('Pace', 'pace', existing?.pace ?? candidate?.pace, { maxLength: 500 }),
    field('Travel time in minutes', 'travelMinutes', existing?.travelMinutes ?? '', { type: 'number', min: 0 }),
    el('h3', 'Route', 'wide'),
    el('p', 'Enter stops in day order. Choose a mode for each leg between stops on the same day.', 'wide'),
    ...itinerary.fields,
    el('h3', 'Group estimates', 'wide'),
    el('p', 'Include all stops and transfers in these amounts. Leave unknown costs blank and use zero for known free items.', 'wide'),
    currencies(field('Scenario currency', 'currency', code, { required: true })),
    amountField('Spending ceiling', 'budget', allowance),
    ...categories.map(([key, label]) => amountField(label, key, existing?.costs[key])),
    el('p', 'For an all-in estimate, leave the five categories blank and enter the package price below. Add any buffer separately.', 'wide'),
  ];
  if (candidate) fields.push(el('p', (candidate.reviewed ? 'Traveler-reviewed' : 'Unconfirmed') +
    ' shortlist option. Check all requirements, dates, party and price again. This scenario will be independent of shortlist filters.', 'wide notice'));
  const buffer = amountField('Buffer', 'buffer', existing?.bufferMinor ?? (code ? 0 : null));
  buffer.querySelector('input').required = true;
  if (!code) buffer.querySelector('input').value = '0';
  fields.push(
    amountField('Package estimate', 'package', existing?.packageMinor ?? candidate?.estimateMinor), buffer,
    el('h3', 'Optional currency conversion', 'wide'),
    el('p', 'For one unit of the scenario currency, enter the number of units in the comparison currency. Use a rate you checked yourself.', 'wide'),
    currencies(field('Comparison currency', 'target', existing?.conversion?.currency)),
    field('Exchange rate', 'rate', existing?.conversion?.rate, { inputMode: 'decimal' }),
    field('Rate checked', 'rateDate', existing?.conversion?.date, { type: 'date' }),
  );
  const acknowledge = field('I reviewed all amounts in the changed currency', 'confirmed', 'yes', { type: 'checkbox' });
  acknowledge.className = 'choice wide notice';
  acknowledge.prepend(acknowledge.lastChild);
  const warning = el('div', null, 'wide');
  fields.push(warning);
  const form = editor(existing ? 'Edit scenario' : 'New scenario', 'Save scenario', fields, data => {
    const currency = data.currency.trim().toUpperCase();
    if (code && code !== currency && !data.confirmed) throw new Error('Review the amounts in the changed currency.');
    const amount = key => data[key].trim() ? parseAmount(data[key], currency) : null;
    const target = data.target.trim().toUpperCase();
    const rate = data.rate.trim();
    const conversion = target || rate || data.rateDate ? { currency: target, rate, date: data.rateDate } : null;
    return save(upsertScenario(list, {
      name: data.name.trim(), destination: data.destination.trim(), window: data.window.trim(),
      startDate: data.startDate, days: Number(data.days), people: Number(data.people), pace: data.pace.trim(),
      travelMinutes: data.travelMinutes ? Number(data.travelMinutes) : null, currency,
      budgetMinor: amount('budget'), costs: Object.fromEntries(categories.map(([key]) => [key, amount(key)])),
      bufferMinor: amount('buffer'), packageMinor: amount('package'), conversion, stops: itinerary.read(data),
    }, existing?.scenarioId));
  });
  form.elements.currency.oninput = () => {
    acknowledge.querySelector('input').checked = false;
    warning.replaceChildren(...(code && code !== form.elements.currency.value.trim().toUpperCase() ? [acknowledge] : []));
  };
}

function period(s) {
  return s.startDate ? s.startDate + ' – ' + endDateFor(s.startDate, s.days) : s.days + ' relative days';
}

function comparisonCard(row, comparison, selected, actions) {
  const { scenario: s, missing, knownMinor, totalMinor, remainingMinor, rank, convertedMinor } = row;
  const format = value => value === null ? 'Unknown' : money(value, s.currency);
  const card = el('article', null, 'comparison');
  card.setAttribute('aria-label', s.name);
  card.append(el('h3', s.name));
  if (selected?.scenarioId === s.scenarioId) {
    card.append(el('strong', selected.revisionId === s.revisionId ? 'Selected revision' : 'Earlier revision selected'));
  }
  if (rank !== null) card.append(el('small', 'Cost rank ' + rank + ' · ' + money(convertedMinor, comparison.currency)));
  card.append(el('p', totalMinor === null ? format(knownMinor) + ' known subtotal' : format(totalMinor) + ' including buffer'));
  card.append(el('strong', remainingMinor === null ? 'Remaining funds unknown'
    : format(Math.abs(remainingMinor)) + (remainingMinor < 0 ? ' over budget' : ' remaining')));
  function line(key, title, value) {
    const differs = comparison.differences.includes(key);
    const detail = el('p', null, differs ? 'different' : '');
    detail.append(el('strong', title), document.createTextNode(' · ' + (value || 'Unknown')));
    if (differs) detail.append(el('small', 'Differs'));
    card.append(detail);
  }
  line('destination', 'Destination', s.destination);
  line('window', 'Window', s.window);
  line('startDate', 'Dates', period(s));
  line('days', 'Days', s.days);
  line('people', 'Group size', s.people);
  line('pace', 'Pace', s.pace);
  line('travelMinutes', 'Travel time', s.travelMinutes === null ? '' : s.travelMinutes + ' min');
  line('stops', 'Route', s.stops.map(stop => 'Day ' + stop.day + ' · ' + stop.name + (stop.mode ? ' (' + stop.mode + ')' : '')).join(' → '));
  line('currency', 'Currency', s.currency);
  line('budgetMinor', 'Ceiling', format(s.budgetMinor));
  for (const [key, label] of categories) line(key, label, format(s.costs[key]));
  if (missing.length) card.append(el('small', missing.length + ' categories without a separate estimate.'));
  if (s.packageMinor !== null || comparison.differences.includes('packageMinor')) {
    line('packageMinor', 'Package', s.packageMinor === null ? 'Itemized' : format(s.packageMinor));
  }
  line('bufferMinor', 'Buffer', format(s.bufferMinor));
  if (s.conversion || comparison.differences.includes('conversion')) {
    const quote = s.conversion;
    line('conversion', 'Rate', quote ? '1 ' + s.currency + ' = ' + quote.rate + ' ' + quote.currency + ' · ' + quote.date : 'No rate');
  }
  card.append(actions);
  return card;
}

async function openComparison(trip, openTrip) {
  const dialog = el('dialog', null, 'shortlist scenarios');
  dialog.setAttribute('aria-label', 'Compare scenarios');
  const heading = el('div', null, 'row');
  heading.append(el('h2', 'Compare scenarios'), button('Close', () => dialog.close()));
  const error = el('p', null, 'error');
  error.role = 'alert';
  error.hidden = true;
  const content = el('div');
  dialog.append(heading, el('p', 'Compare group estimates here. Scenarios stay ' + site.privateLocation + ', outside trip backups. Promotion creates a separate trip.'), error, content);
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();

  function report(cause) {
    error.textContent = cause.message || 'Could not open the comparison.';
    error.hidden = false;
    error.scrollIntoView({ block: 'nearest' });
  }
  async function save(next, sourceRevision) {
    const result = await saveScenarios(next, trip.revision, sourceRevision);
    if (dialog.open) render(result);
  }
  function action(label, operation) {
    return button(label, async () => {
      try { await save(operation()); } catch (cause) { report(cause); }
    });
  }
  function promote(list, row) {
    const s = row.scenario;
    editor('Promote this scenario?', 'Create independent trip', [
      el('strong', s.name + ' · ' + s.destination + ' · ' + period(s), 'wide'),
      el('p', s.people + ' travelers · ' + s.stops.length + ' stops · ' + (row.totalMinor === null
        ? 'Incomplete estimate' : money(row.totalMinor, s.currency) + ' including buffer'), 'wide'),
      el('p', 'Group estimates go on day one. Stops and transfers add zero extra where already covered. The new trip starts with generic traveler names and no payments, bookings or access grants.', 'wide'),
    ], async () => {
      const promoted = await promoteScenario(list, trip.revision, s.scenarioId);
      dialog.close();
      await openTrip(promoted.tripId);
    });
  }
  let candidates = [];
  let shortlistRevision;
  function render(list) {
    error.hidden = true;
    const tools = el('div', null, 'actions tools');
    tools.append(button('New scenario', () => scenarioForm(trip, list, save), ''));
    if (candidates.length) {
      const menu = select('Saved destination', 'candidate', candidates.map(c =>
        [c.candidateId, [c.destination, c.window].filter(Boolean).join(' · ')]));
      tools.append(menu, button('Use saved destination', () => {
        const candidate = candidates.find(c => c.candidateId === menu.querySelector('select').value);
        scenarioForm(trip, list, next => save(next, shortlistRevision), null, candidate);
      }));
    }
    content.replaceChildren(tools);
    const comparison = compareScenarios(list, trip.currency);
    const grid = el('div', null, 'agenda');
    if (!comparison.rows.length) content.append(el('p', 'Create an option here or save a candidate in Compare destinations.'));
    if (comparison.reasons.length) content.append(el('p', 'No cost ranking. ' + comparison.reasons.join(' '), 'notice'));
    for (const row of comparison.rows) {
      const s = row.scenario;
      const controls = el('div', null, 'actions tools');
      controls.append(
        button('Edit scenario', () => scenarioForm(trip, list, save, s)),
        button('Track prices', () => openPriceTracker(trip, list, s.scenarioId, render)),
        action('Duplicate', () => duplicateScenario(list, s.scenarioId)),
        action('Archive scenario', () => archiveScenario(list, s.scenarioId, true)),
        button('Promote', () => promote(list, row), ''),
      );
      grid.append(comparisonCard(row, comparison, list.selected, controls));
    }
    content.append(grid);
    const archived = list.scenarios.filter(s => s.archived);
    if (archived.length) content.append(el('h3', 'Archived scenarios'));
    for (const item of archived) {
      const article = el('article', null, 'row');
      article.setAttribute('aria-label', item.name);
      article.append(el('strong', item.name), action('Restore scenario', () => archiveScenario(list, item.scenarioId, false)));
      content.append(article);
    }
  }
  try {
    const list = await loadScenarios(trip.tripId, trip.revision);
    try {
      const shortlist = await loadShortlist(trip.tripId, trip.revision);
      shortlistRevision = shortlist.revision;
      candidates = savedCandidates(shortlist);
    } catch {
      dialog.insertBefore(el('p', 'Saved destinations are unavailable. You can still compare your own scenarios.', 'notice'), content);
    }
    render(list);
  } catch (cause) { report(cause); }
}

export function scenariosButton(trip, openTrip) {
  return button('Compare scenarios', () => openComparison(trip, openTrip));
}
