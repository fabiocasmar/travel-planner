import { quoteReview, validateMonitors } from './quotes.mjs';
import { setForecastSettings } from './forecast.mjs';
import { knownMode, mergeData } from './route-data.mjs';
import { createTrip, createVisit, endDateFor, validateTrip } from './trips.mjs';
import { requireFields, requiredText, validateId } from './validation.mjs';

export const categoryLabels = Object.freeze({
  flights: 'Flights', accommodation: 'Accommodation', meals: 'Meals', localTransport: 'Local transport', activities: 'Activities',
});
const categories = Object.keys(categoryLabels);
const fields = ['name', 'destination', 'window', 'startDate', 'days', 'people', 'pace', 'travelMinutes',
  'currency', 'budgetMinor', 'costs', 'bufferMinor', 'packageMinor', 'conversion', 'stops'];
const currencies = new Set(Intl.supportedValuesOf('currency'));
const amount = n => Number.isSafeInteger(n) && n >= 0;
const id = () => crypto.randomUUID();

function check(valid, message = 'Check the scenario details.') {
  if (!valid) throw new TypeError(message);
}

function summary(scenario) {
  const { costs, packageMinor, budgetMinor, bufferMinor } = scenario;
  const missing = categories.filter(key => costs[key] === null);
  const subtotal = packageMinor ?? Object.values(costs).reduce((sum, cost) => sum + (cost ?? 0), 0);
  const knownMinor = subtotal + bufferMinor;
  check(amount(knownMinor), 'Scenario total is too large.');
  const totalMinor = packageMinor === null && missing.length ? null : knownMinor;
  const remainingMinor = budgetMinor === null || totalMinor === null ? null : budgetMinor - totalMinor;
  return { missing, knownMinor, totalMinor, remainingMinor };
}

function scale(currency) {
  const digits = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits;
  return 10n ** BigInt(digits);
}

// The traveler quotes target major units for one source major unit. Round once
// after converting the total, including the buffer, with integer arithmetic.
function convert(value, currency, quote) {
  const [whole, fraction = ''] = quote.rate.split('.');
  const numerator = BigInt(value) * BigInt(whole + fraction) * scale(quote.currency);
  const denominator = scale(currency) * (10n ** BigInt(fraction.length));
  const result = Number((numerator * 2n + denominator) / (2n * denominator));
  check(amount(result), 'Converted total is too large.');
  return result;
}

function validateScenario(s) {
  requireFields(s, ['scenarioId', 'revisionId', 'archived', ...fields]);
  validateId(s.scenarioId);
  validateId(s.revisionId);
  check(typeof s.archived === 'boolean');
  requiredText(s.name, 200);
  requiredText(s.destination, 150);
  check(typeof s.window === 'string' && s.window.length <= 200, 'Use up to 200 characters for the travel window.');
  check(typeof s.pace === 'string' && s.pace.length <= 500);
  check(Number.isSafeInteger(s.days) && s.days > 0 && s.days <= 36600, 'Enter a valid number of days.');
  if (s.startDate !== '') check(endDateFor(s.startDate, s.days).length === 10, 'End date is out of range.');
  check(Number.isSafeInteger(s.people) && s.people >= 1 && s.people <= 1000, 'Enter a group size from 1 to 1000.');
  check(s.travelMinutes === null || amount(s.travelMinutes), 'Enter whole travel minutes.');
  check(currencies.has(s.currency), 'Choose a valid scenario currency.');
  requireFields(s.costs, categories);
  check([s.budgetMinor, s.packageMinor, ...Object.values(s.costs)].every(n => n === null || amount(n))
    && amount(s.bufferMinor), 'Enter nonnegative estimates and a buffer.');
  check(s.packageMinor === null || Object.values(s.costs).every(n => n === null),
    'Use either a complete package price or individual categories. Clear the other amounts.');
  const { knownMinor } = summary(s);
  if (s.conversion !== null) {
    const quote = s.conversion;
    requireFields(quote, ['currency', 'rate', 'date']);
    check(currencies.has(quote.currency) && quote.currency !== s.currency, 'Choose a different comparison currency.');
    check(typeof quote.rate === 'string' && /^\d{1,12}(\.\d{1,12})?$/.test(quote.rate) && Number(quote.rate) > 0,
      'Enter a positive exchange rate with up to 12 decimal places.');
    check(quote.date && endDateFor(quote.date, 1) <= new Date().toISOString().slice(0, 10),
      'Enter the date you checked the rate, today or earlier.');
    convert(knownMinor, s.currency, quote);
  }
  check(Array.isArray(s.stops));
  let previous = 0;
  for (const stop of s.stops) {
    requireFields(stop, ['day', 'name', 'mode']);
    requiredText(stop.name, 200);
    check(Number.isInteger(stop.day) && stop.day >= 1 && stop.day <= s.days && stop.day >= previous,
      'Keep stops in day order within the scenario.');
    check(knownMode(stop.mode) || (stop.mode === '' && stop.day !== previous),
      'Choose the transport mode between stops on the same day.');
    previous = stop.day;
  }
  return s;
}

export function emptyScenarios(tripId) {
  return { tripId: validateId(tripId), revision: null, selected: null, scenarios: [] };
}

export function validateScenarios(list) {
  requireFields(list, ['tripId', 'revision', 'selected', 'scenarios',
    ...(Object.hasOwn(list, 'monitors') ? ['monitors'] : [])]);
  validateId(list.tripId);
  if (list.revision !== null) validateId(list.revision);
  check(Array.isArray(list.scenarios));
  const seen = new Set();
  for (const scenario of list.scenarios) {
    validateScenario(scenario);
    for (const key of [scenario.scenarioId, scenario.revisionId]) {
      check(!seen.has(key), 'Duplicate scenario or revision.');
      seen.add(key);
    }
  }
  if (list.selected !== null) {
    requireFields(list.selected, ['scenarioId', 'revisionId']);
    validateId(list.selected.revisionId);
    check(list.scenarios.some(s => s.scenarioId === list.selected.scenarioId));
  }
  validateMonitors(list);
  return list;
}

function find(list, scenarioId) {
  const item = list.scenarios.find(s => s.scenarioId === scenarioId);
  check(item, 'Choose an existing scenario.');
  return item;
}

export function upsertScenario(list, input, scenarioId) {
  requireFields(input, fields);
  const current = scenarioId === undefined ? null : find(list, scenarioId);
  check(!current?.archived, 'Restore the scenario before editing.');
  const item = { ...structuredClone(input), scenarioId: scenarioId ?? id(), revisionId: id(), archived: false };
  return validateScenarios({ ...list, scenarios: current
    ? list.scenarios.map(s => s === current ? item : s) : [...list.scenarios, item] });
}

export function approveEstimate(list, approval, now = Date.now()) {
  validateScenarios(list);
  requireFields(approval, ['monitorId', 'scenarioRevision', 'quoteId', 'listRevision']);
  const review = quoteReview(list, approval.monitorId, now);
  check(review.approval && Object.keys(approval).every(key => approval[key] === review.approval[key]),
    review.issues.join(' ') || 'Estimate changed. Review the latest scenario and quote.');
  const monitor = list.monitors.find(m => m.monitorId === approval.monitorId);
  const original = find(list, monitor.scenarioId);
  const input = Object.fromEntries(fields.map(key => [key, original[key]]));
  input.costs = { ...input.costs, [monitor.category]: review.latest.totalMinor };
  return upsertScenario(list, input, monitor.scenarioId);
}

export function duplicateScenario(list, scenarioId) {
  const original = find(list, scenarioId);
  const copy = Object.fromEntries(fields.map(key => [key, original[key]]));
  copy.name = original.name.slice(0, 193) + ' (copy)';
  return upsertScenario(list, copy);
}

export function archiveScenario(list, scenarioId, archived) {
  const item = find(list, scenarioId);
  return validateScenarios({ ...list, scenarios: list.scenarios.map(s => s === item ? { ...s, archived } : s) });
}

export function compareScenarios(list, baseCurrency) {
  const active = validateScenarios(list).scenarios.filter(s => !s.archived);
  const differentCurrencies = new Set(active.map(s => s.currency)).size > 1;
  const target = (differentCurrencies && baseCurrency) || active[0]?.currency;
  const rows = active.map(scenario => {
    const values = summary(scenario);
    const { totalMinor } = values;
    const convertedMinor = scenario.currency === target ? totalMinor
      : totalMinor !== null && scenario.conversion?.currency === target
        ? convert(totalMinor, scenario.currency, scenario.conversion) : null;
    return { scenario, ...values, convertedMinor, rank: null };
  });
  const reasons = [];
  if (new Set(active.map(s => s.people)).size > 1) reasons.push('Group sizes differ.');
  if (rows.some(row => row.totalMinor === null)) reasons.push('Some cost categories are missing.');
  if (active.some(s => s.currency !== target && s.conversion?.currency !== target)) {
    reasons.push('Add dated rates to compare in ' + target + '.');
  }
  if (rows.length > 1 && !reasons.length) {
    const ordered = rows.map(row => row.convertedMinor).sort((a, b) => a - b);
    for (const row of rows) row.rank = ordered.indexOf(row.convertedMinor) + 1;
  }
  const keys = [...fields.filter(key => !['name', 'costs'].includes(key)), ...categories];
  const differences = keys.filter(key => new Set(active.map(s =>
    JSON.stringify(categories.includes(key) ? s.costs[key] : s[key]))).size > 1);
  return { rows, differences, reasons, currency: target };
}

// Build from an allowlisted scenario, never clone its parent trip. Category
// estimates cover the entire party, so included stops add no incremental cost.
export function scenarioTrip(scenario) {
  const s = validateScenario(scenario);
  check(!s.archived, 'Restore this scenario before promotion.');
  const notes = [
    s.pace && 'Planned pace · ' + s.pace,
    s.travelMinutes !== null && 'Estimated travel time · ' + s.travelMinutes + ' min',
    'Group estimates start on day one. Reduce the group estimate before pricing a covered stop or transfer separately.',
  ].filter(Boolean).join('\n');
  const trip = createTrip({
    title: s.name, destinations: [s.destination], currency: s.currency, budgetMinor: s.budgetMinor,
    startDate: s.startDate, endDate: s.startDate ? endDateFor(s.startDate, s.days) : '', relativeDays: s.days,
    participants: Array.from({ length: s.people }, (_, index) => 'Traveler ' + (index + 1)),
    planning: { stage: 'Planning', timeWindow: s.window, notes, archived: false },
  });
  trip.selectedScenario = { scenarioId: s.scenarioId, revisionId: s.revisionId };
  const legs = [];
  for (const stop of s.stops) {
    const day = trip.days[stop.day - 1];
    const previous = day.visits.at(-1);
    const visit = createVisit({ name: stop.name, mode: stop.mode, city: s.destination,
      estimateMinor: s.packageMinor !== null || s.costs.activities !== null ? 0 : null });
    day.visits.push(visit);
    if (previous) {
      legs.push({ dayId: day.dayId, fromId: previous.visitId, toId: visit.visitId, mode: stop.mode,
        estimateMinor: s.packageMinor !== null || s.costs.localTransport !== null ? 0 : null });
    }
  }
  if (legs.length) trip.routeData = mergeData(undefined, { legs });
  const prices = s.packageMinor === null ? categories.map(key => [categoryLabels[key], s.costs[key]])
    : [['Complete package', s.packageMinor]];
  const items = prices.map(([label, estimateMinor]) => ({
    kind: 'manual', itemId: id(), dayId: trip.days[0].dayId, label, estimateMinor,
    minimumMinor: 0, released: false, paymentIds: [],
  }));
  return validateTrip(setForecastSettings(trip, { items, bufferMinor: s.bufferMinor }));
}
