import { convertMinor } from './exchange.mjs';
import { forecast, forecastSettings, setForecastSettings } from './forecast.mjs';
import { hasContactDetails } from './copy-template.mjs';
import { hasBookingReference, inspectDuplicate } from './ideas.mjs';
import { tripLegs } from './routes.mjs';
import { compareScenarios, scenarioTrip, validateScenarios } from './scenarios.mjs';
import { endDateFor, planningOf, updateTrip, validateTrip } from './trips.mjs';
import { requireFields, requiredText, validateId } from './validation.mjs';

export const maxPlans = 4;
const average = (amount, people) => amount === null ? null
  : Number((BigInt(amount) * 2n + BigInt(people)) / (2n * BigInt(people)));

function choice(row) {
  return { ...row, averageMinor: average(row.totalMinor, row.people) };
}

// Compare the same net payments, remaining commitments, planned amounts
// and buffer shown in the trip forecast. A budget is never a price.
export function planChoices(trip, list) {
  validateTrip(trip);
  const { tripId, revision, title, currency, startDate, endDate, days, participants } = trip;
  const legs = tripLegs(trip);
  // Only built-in labels are translated. A saved stop may have exactly
  // the same name as a label in the application.
  const cost = forecast(trip, { legs, missingLabel: key => ({ key }) });
  const stops = days.reduce((sum, day) => sum + day.visits.length, 0);
  const empty = !stops && !trip.expenses.length && !trip.reservations?.length && !forecastSettings(trip).items.length;
  const knownMinor = cost.knownMinor + cost.bufferMinor;
  if (!Number.isSafeInteger(knownMinor)) throw new TypeError('Forecast total is too large.');
  // The daily forecast allows a dated rest day to cost zero. A wholly
  // empty plan still needs an itinerary before its buffer can be compared.
  const gaps = empty && !cost.missing.length ? [{ key: 'Itinerary' }] : cost.missing;
  const missing = gaps.length;
  const results = [choice({
    ref: { tripId, revision, scenarioId: null, listRevision: null }, name: title,
    destination: trip.destinations.join(', '), startDate, endDate, window: planningOf(trip).timeWindow,
    days: days.length, stops, people: participants.length, currency, empty,
    travelMinutes: legs.length && legs.every(leg => leg.minutes != null)
      ? legs.reduce((sum, leg) => sum + leg.minutes, 0) : null,
    paidMinor: cost.paidMinor, committedMinor: cost.committedMinor, estimatedMinor: cost.estimatedMinor,
    missingItems: gaps.slice(0, 4),
    bufferMinor: cost.bufferMinor, knownMinor, totalMinor: missing ? null : knownMinor, missing,
  })];
  if (!list) return results;
  if (list.tripId !== tripId) throw new TypeError('These scenarios belong to another trip.');
  for (const { scenario, knownMinor, totalMinor, missing } of compareScenarios(list).rows) {
    const { scenarioId, name, destination, startDate, window, days, people, pace, travelMinutes, currency, bufferMinor } = scenario;
    results.push(choice({
      ref: { tripId, revision, scenarioId, listRevision: list.revision }, source: title, name, destination, startDate,
      endDate: startDate ? endDateFor(startDate, days) : '', window, days, people, pace, travelMinutes,
      stops: scenario.stops.length, currency, rate: scenario.conversion, bufferMinor, knownMinor, totalMinor,
      missing: totalMinor === null ? missing.length : 0, missingCategories: totalMinor === null ? missing : [],
    }));
  }
  return results;
}

export function comparePlans(choices, currency = choices.find(row => row.currency)?.currency) {
  const rows = choices.map(row => {
    const foreign = row.currency && currency !== row.currency;
    const rate = foreign && row.rate?.currency === currency ? row.rate : null;
    const converted = !foreign ? row.totalMinor : rate && row.totalMinor !== null
      ? convertMinor(row.totalMinor, row.currency, rate) : null;
    return { ...row, rate, comparableMinor: average(converted, row.people), missingRate: Boolean(foreign && !rate) };
  });
  const comparable = rows.length >= 2 && rows.every(row => row.comparableMinor !== null);
  const costs = rows.map(row => row.comparableMinor);
  const differentParties = new Set(rows.map(row => row.people)).size > 1;
  for (const row of rows) {
    row.lowCost = comparable && new Set(costs).size > 1 && row.comparableMinor === Math.min(...costs);
    row.shorter = row.days > 0 && rows.every(item => item.days) && rows.some(item => item.days > row.days)
      && rows.every(item => item.days >= row.days);
    row.lighter = rows.every(item => item.days && item.stops && item.stops * row.days >= row.stops * item.days)
      && rows.some(item => item.stops * row.days > row.stops * item.days);
  }
  return { rows, currency, differentParties, missingRates: rows.some(row => row.missingRate) };
}

function check(condition) {
  if (!condition) throw new TypeError('Choose two to four different saved plans.');
}

export function validateSelection(selection) {
  requireFields(selection, ['choices', 'winner', 'title', 'copyId']);
  const { choices, winner, title, copyId } = selection;
  check(Array.isArray(choices) && choices.length >= 2 && choices.length <= maxPlans);
  check(Number.isInteger(winner) && winner >= 0 && winner < choices.length);
  requiredText(title, 200);
  check(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(validateId(copyId)));
  const seen = new Set();
  for (const ref of choices) {
    requireFields(ref, ['tripId', 'revision', 'scenarioId', 'listRevision']);
    check(validateId(ref.tripId) !== copyId && Number.isSafeInteger(ref.revision) && ref.revision > 0);
    if (ref.scenarioId !== null) {
      validateId(ref.scenarioId);
      validateId(ref.listRevision);
    } else check(ref.listRevision === null);
    const key = JSON.stringify([ref.tripId, ref.scenarioId]);
    check(!seen.has(key));
    seen.add(key);
  }
  return choices[winner];
}

// The caller supplies persisted records from one transaction. Comparison
// fields, calculated prices and itinerary contents never come from the UI.
export function buildAlternative(selection, sources, translate = label => label) {
  const winner = validateSelection(selection);
  let source;
  for (const ref of selection.choices) {
    const { trip, list } = sources.get(ref.tripId) ?? {};
    if (trip?.tripId !== ref.tripId || trip.revision !== ref.revision
        || (ref.scenarioId && (list?.tripId !== ref.tripId || list.revision !== ref.listRevision))) {
      throw new Error('A saved plan changed or was removed. Reopen the comparison.');
    }
    if (ref.scenarioId) {
      const scenario = validateScenarios(list).scenarios.find(item => item.scenarioId === ref.scenarioId && !item.archived);
      if (!scenario) throw new Error('A saved plan changed or was removed. Reopen the comparison.');
      if (ref === winner) source = scenarioTrip(scenario, translate);
    } else if (ref === winner) source = trip;
  }
  const { trip } = inspectDuplicate(source, {
    title: selection.title, startDate: '', estimates: true, locations: false, tasks: false,
  });
  trip.tripId = selection.copyId;
  const window = planningOf(source).timeWindow;
  if (!source.startDate && window && !hasContactDetails(window) && !hasBookingReference(window)) {
    trip.planning.timeWindow = window;
  }
  const participants = source.participants.map((_, index) => translate('Traveler ') + (index + 1));
  const copy = updateTrip(trip, { participants });
  if (!source.forecastSettings) return copy;
  const offsets = new Map(source.days.map(day => [day.dayId, day.offset]));
  const { items, bufferMinor } = forecastSettings(source);
  const manual = items.filter(item => item.kind === 'manual' && !item.released).map((item, index) => ({
    kind: 'manual', itemId: crypto.randomUUID(), dayId: copy.days[offsets.get(item.dayId)].dayId,
    // Scenario categories were generated above. Saved manual labels can
    // contain private text, so replace them with neutral numbered labels.
    label: winner.scenarioId ? item.label : translate('Estimate ') + (index + 1), estimateMinor: item.estimateMinor,
    paymentIds: [], minimumMinor: 0, released: false,
  }));
  return validateTrip(setForecastSettings(copy, { items: manual, bufferMinor }));
}
