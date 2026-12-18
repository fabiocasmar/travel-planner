import { domain } from '../i18n/domain.mjs';
import { offlineBrief } from './brief.mjs';
import { publicLabel } from './copy-template.mjs';
import { netExpenses } from './reserved-stops.mjs';
import { tripLegs } from './routes.mjs';
import { parseAmount, planningOf } from './trips.mjs';

export const lifetime = 10 * 60 * 1000;
export const insights = {
  pace: 'Typical walking time between confirmed visits',
  spending: 'Daily spending ranges by currency',
  activities: 'Activity types from confirmed visits',
  skipped: 'Unvisited place names and cities',
};

function check(value, message = 'Choose completed trips and available insights.') {
  if (!value) throw new TypeError(message);
}

const themes = [
  ['art', /\b(art|paintings?|gallery|galleries)\b/i],
  ['history', /\b(history|historic|heritage|castle)\b/i],
  ['food', /\b(food|market|cooking)\b/i],
  ['nature', /\b(nature|park|garden|gardens)\b/i],
];

// Approved brief suggestions are stored in the language used at creation.
// Recognize those exact titles without rewriting a visit or its display name.
const localizedOutings = new Map([
  'Visit an art gallery', 'Explore a historic district', 'Browse a local food market', 'Explore a botanical garden',
  'Visit a local history museum', 'Explore a public garden', 'Browse a craft market', 'Lunch at a food market',
].map(title => [domain[title], title]));

function walkBand(trips) {
  const walks = [];
  for (const trip of trips) {
    const dates = new Map(trip.days.map(d => [d.dayId, d.date]));
    const done = new Map(trip.visitFacts?.map(f => [f.visitId, f.actualDate]));
    // Use only directed legs still on the scheduled route. Saved matrix
    // alternatives and visits completed on another date are not evidence.
    for (const leg of tripLegs({ ...trip, visitFacts: [] })) {
      const date = dates.get(leg.dayId);
      if (date && done.get(leg.fromId) === date && done.get(leg.toId) === date && leg.walkingMinutes > 0) {
        walks.push(leg.walkingMinutes);
      }
    }
  }
  if (!walks.length) return;
  walks.sort((a, b) => a - b);
  const middle = (walks[Math.floor((walks.length - 1) / 2)] + walks[Math.floor(walks.length / 2)]) / 2;
  if (middle < 10) return 'under 10 minutes';
  return middle < 25 ? '10 to under 25 minutes' : '25 minutes or more';
}

function spendingBands(trips) {
  const totals = new Map();
  for (const trip of trips) {
    if (!trip.currency) continue;
    const daily = new Map();
    for (const payment of netExpenses(trip)) {
      daily.set(payment.dayId, (daily.get(payment.dayId) ?? 0) + payment.amountMinor);
    }
    const unit = parseAmount('1', trip.currency);
    for (const total of daily.values()) {
      if (!total) continue;
      let upper = 25;
      while (total >= upper * unit) upper *= 2;
      const lower = upper === 25 ? 0 : upper / 2;
      const previous = totals.get(trip.currency);
      totals.set(trip.currency, {
        low: Math.min(previous?.low ?? lower, lower), high: Math.max(previous?.high ?? upper, upper),
      });
    }
  }
  return [...totals].map(([currency, band]) => currency + ' ' + band.low + ' to under ' + band.high);
}

function summarize(trips, fields) {
  const summary = {};
  if (fields.includes('pace')) {
    const walk = walkBand(trips);
    if (walk) summary.typicalWalk = walk;
  }
  if (fields.includes('spending')) {
    const bands = spendingBands(trips);
    if (bands.length) summary.dailySpending = bands;
  }
  if (!fields.includes('activities') && !fields.includes('skipped')) return summary;
  const categories = new Map(), places = new Map();
  for (const trip of trips) {
    const completed = new Set(trip.visitFacts?.map(f => f.visitId));
    for (const stop of [...trip.days.flatMap(day => day.visits), ...(trip.pendingVisits ?? [])]) {
      if (completed.has(stop.visitId)) {
        if (!fields.includes('activities')) continue;
        const name = localizedOutings.get(stop.name) ?? stop.name;
        const theme = themes.find(([, pattern]) => pattern.test(name))?.[0];
        if (theme) categories.set(theme, (categories.get(theme) ?? 0) + 1);
      } else if (fields.includes('skipped')) {
        try {
          const place = { name: publicLabel(stop.name), city: publicLabel(stop.city) };
          places.set(JSON.stringify(place), place);
        } catch {
          // Omit labels containing recognizable private details.
        }
      }
    }
  }
  if (categories.size) summary.activities = [...categories.keys()].sort((a, b) => categories.get(b) - categories.get(a));
  if (places.size) summary.unvisited = [...places.values()];
  return summary;
}

function suggestions(summary, target) {
  const choices = [];
  const walk = summary.typicalWalk;
  if (walk) {
    const short = walk === 'under 10 minutes';
    choices.push({
      type: 'pace', short, label: short ? 'Use transit for shorter walks' : 'Allow longer rests between stops',
      reason: 'Typical estimated walking between confirmed visits was ' + walk + '.',
    });
  }
  const band = target.currency ? summary.dailySpending?.find(value => value.startsWith(target.currency + ' '))
    : summary.dailySpending?.join(' and ');
  if (band && target.budgetMinor == null) choices.push({
    type: 'spending', label: 'Check daily costs before choosing paid activities',
    reason: 'Net daily spending on days with recorded costs fell in the range ' + band + '.',
  });
  const theme = summary.activities?.[0];
  if (theme) choices.push({
    type: 'activities', theme, label: 'Include ' + (theme === 'art' ? 'an ' : 'a ') + theme + ' outing',
    reason: 'The most frequent recognized theme among confirmed activities was ' + theme + '.',
  });
  for (const place of summary.unvisited ?? []) choices.push({
    type: 'skipped', place, label: 'Add ' + [place.name, place.city].filter(Boolean).join(' · '),
    reason: 'This place was left unvisited. Add a new flexible stop on day one.',
  });
  return choices;
}

// Current instructions win. History never edits a trip profile, sets a budget,
// supplies a price, or creates a completion record.
function applySuggestions(request, choices, suggestionName, explain = (label, reason) => label + '. ' + reason) {
  const text = request.brief + ' ' + request.refinement;
  const preferences = { ...request.preferences };
  const accepted = [];
  for (const option of choices) {
    if (option.type === 'pace') {
      if (preferences.pace || preferences.transport || /walk|pace|slow|relax|easy|gentle|rest|break|busy|fast|transit|train|bus|drive|taxi/i.test(text)) continue;
      if (option.short) preferences.transport = 'transit';
      preferences.pace = 'relaxed';
    } else if (option.type === 'activities') {
      if (preferences.interests || /\b(no|avoid|only|skip|without)\b/i.test(text) ||
          themes.some(([, pattern]) => pattern.test(text))) continue;
      preferences.interests = option.theme;
    } else if (option.type === 'spending') {
      if (request.mealEstimateMinor != null || /budget|cost|spend|cheap|price|luxury|afford/i.test(text)) continue;
    } else {
      if (/\b(no|avoid|only|skip|without)\b/i.test(text)) continue;
      if (request.destination && option.place.city && option.place.city.toLowerCase() !== request.destination.toLowerCase()) continue;
    }
    accepted.push(option);
  }
  const reply = offlineBrief({ ...request, preferences }, suggestionName);
  for (const choice of accepted) {
    // Format the two parts before joining them. Place names can contain
    // punctuation, so the finished sentence cannot be split reliably.
    reply.assumptions.push(explain(choice.label, choice.reason));
    if (choice.type === 'skipped') reply.days[0].visits.push({ ...choice.place, estimateMinor: null });
    if (choice.type === 'spending') reply.questions.push('What daily limit should we use to check the cost of paid outings?');
  }
  if (accepted.length !== choices.length) reply.assumptions.push('Current instructions take priority over past suggestions.');
  return reply;
}

// The private scope and review data stay in the dialog. No consent record,
// trip ID, or source object is added to the brief or proposal.
export function historyPreview(target, sources, fields) {
  check(sources.length && new Set(sources.map(t => t.tripId)).size === sources.length);
  check(sources.every(t => t.tripId !== target.tripId && planningOf(t).stage === 'Completed'));
  check(fields.length && new Set(fields).size === fields.length && fields.every(field => Object.hasOwn(insights, field)));
  const summary = summarize(sources, fields);
  const scope = sources.map(({ tripId, revision }) => ({ tripId, revision }));
  const { tripId, revision, budgetMinor, currency } = target;
  return {
    summary: structuredClone(summary),
    grant(storage, clock = Date.now) {
      const expires = clock() + lifetime;
      const choices = suggestions(summary, { budgetMinor, currency });
      let revoked = false;
      const active = () => !revoked && clock() < expires;
      async function allowed(latest) {
        if (!active() || latest?.tripId !== tripId || latest.revision !== revision) return false;
        const valid = await Promise.all(scope.map(async source => {
          const current = await storage.loadTrip(source.tripId);
          return current?.revision === source.revision && planningOf(current).stage === 'Completed';
        }));
        return active() && valid.every(Boolean);
      }
      return {
        choices: choices.map(({ label, reason }) => ({ label, reason })),
        allowed,
        revoke() { revoked = true; },
        async suggest(request, selected, suggestionName, explain) {
          check(request.tripId === tripId && active() && await allowed(await storage.loadTrip(tripId)),
            'History access ended or a trip changed. Preview your selection again.');
          check(new Set(selected).size === selected.length && selected.every(i => Number.isInteger(i) && choices[i]));
          return applySuggestions(request, selected.map(i => choices[i]), suggestionName, explain);
        },
      };
    },
  };
}
