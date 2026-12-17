import { selectPreferences } from './preferences.mjs';
import { makeProposal, maxReviewOperations } from './proposals.mjs';
import { requireFields, requiredText } from './validation.mjs';

function check(valid, message = 'Invalid itinerary response.') {
  if (!valid) throw new TypeError(message);
}

const counts = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];

function requestedDays(text) {
  const match = text.toLowerCase().match(/\b(\d+|[a-z]+)[ -](?:(?:relaxed|quiet|easy|slow|full|busy|leisurely) )?days?\b/);
  if (match && /^\d+$/.test(match[1])) return Number(match[1]);
  if (match && counts.includes(match[1])) return counts.indexOf(match[1]);
  return /\bweekend\b/i.test(text) ? 2 : undefined;
}

function requestedPlace(text) {
  return text.match(/\b(?:in|to|around|visiting)\s+([^,.;!?\n]+?)(?=\s+(?:for|with|under|during|and then)\b|[,.;!?\n]|$)/i)?.[1].trim() ?? '';
}

// Callers may pass trip-local preferences. No profile, notes, identities, payments
// or external service configuration are read from the planner.
export function createBriefRequest(trip, {
  brief, preferences = {}, selected = [], refinement = '', days, destination, mealEstimateMinor = null,
}) {
  requiredText(brief, 1500);
  check(typeof refinement === 'string' && refinement.length <= 1000, 'Shorten the refinement.');
  const length = days ?? requestedDays(refinement) ?? requestedDays(brief) ?? (trip.days.length || 3);
  check(Number.isInteger(length) && length > 0 && length <= 36600, 'Enter a positive number of days.');
  check(!trip.startDate || length <= trip.days.length, 'Choose a plan that fits the dated trip.');
  const place = destination?.trim() || requestedPlace(brief);
  check(place.length <= 150, 'Use a shorter destination name.');
  check(mealEstimateMinor === null || (trip.currency && Number.isSafeInteger(mealEstimateMinor) && mealEstimateMinor >= 0),
    'Choose a trip currency before estimating meals.');
  return {
    schemaVersion: 1, requestId: crypto.randomUUID(), tripId: trip.tripId,
    parentVersionId: trip.currentVersionId, routeRevision: trip.routeRevision, factsRevision: trip.factsRevision,
    brief, refinement, days: length, destination: place, currency: trip.currency, mealEstimateMinor,
    preferences: selectPreferences(preferences, selected),
  };
}

function themes(text) {
  const options = [
    [/art|paint|gallery/i, 'Visit an art gallery'],
    [/histor|heritage/i, 'Explore a historic district'],
    [/food|market|cook/i, 'Browse a local food market'],
    [/nature|park|garden/i, 'Explore a botanical garden'],
  ];
  return [...new Set([...options.filter(([pattern]) => pattern.test(text)).map(([, name]) => name),
    'Explore a central neighborhood', 'Visit a local history museum', 'Explore a public garden',
    'Browse a craft market', 'Visit a cultural center', 'Explore a neighborhood square'])];
}

// This is a local rules-based starting point, never a claim about a real venue.
export function offlineBrief(request, suggestionName = name => name) {
  // Reserve one operation for extending an undated plan and two for each day.
  check(request.days * 2 + 1 <= maxReviewOperations, 'Choose a shorter brief for one review.');
  const { requestId, brief, refinement, destination, currency, mealEstimateMinor, preferences } = request;
  const focus = [refinement, brief, preferences.interests].join(' ');
  const relaxed = /slow|relax|easy|gentle|rest|break/i.test([focus, preferences.pace].join(' '));
  const limited = /less walking|walk less|shorter walks?|avoid walking|reduce walking/i.test(focus);
  const transit = limited || /bus|train|transit/i.test(preferences.transport ?? '');
  const rest = relaxed || limited ? 20 : 10;
  const suggestions = themes(focus);
  const meal = /market|street food/i.test([focus, preferences.meals].join(' ')) ? 'Lunch at a food market' : 'Lunch nearby';
  const days = Array.from({ length: request.days }, (_, offset) => {
    const name = suggestions[offset % suggestions.length];
    return { offset, visits: [
      { name: suggestionName(name), city: destination, durationMinutes: relaxed ? 45 : 60, breakMinutes: rest, estimateMinor: null },
      { name: suggestionName(meal), meal: true, city: destination, durationMinutes: 45, mode: transit ? 'transit' : 'walking',
        travelMinutes: transit ? 20 : 12, walkingMinutes: transit ? 4 : 12,
        fareMinor: !transit && currency ? 0 : null, estimateMinor: mealEstimateMinor },
    ] };
  });
  const questions = [];
  if (!destination) questions.push('Which city or area should the plan cover?');
  if (!preferences.interests) questions.push('Which interests should shape the outings?');
  if (!currency) questions.push('Which currency would you like to use? You can set it later in Edit trip.');
  else if (mealEstimateMinor === null) questions.push('What would you allow for one meal in ' + currency + '?');
  const assumptions = [
    'Each day adds a flexible outing, rest and lunch. Existing stops stay on the itinerary.',
    'Travel and walking times are estimates. Opening hours, accessibility and availability are unverified.',
    currency && !transit ? 'Walking has no fare. Other unknown prices stay open.' : 'Unpriced visits and fares stay unknown.',
  ];
  if (mealEstimateMinor !== null) assumptions.push('Each lunch uses your estimate in ' + currency + '.');
  if (limited) assumptions.push('Shorter walks use a transit transfer. Service and fares need confirmation.');
  return { schemaVersion: 1, requestId, currency, days, questions, assumptions };
}

// Constrain an optional assistant to additions, even if it attempts to return
// direct editor operations. The planner still runs the normal T24 review.
export function proposalFromBrief(trip, request, response, idempotencyKey) {
  check(request.schemaVersion === 1 && trip.tripId === request.tripId &&
    trip.currentVersionId === request.parentVersionId && trip.routeRevision === request.routeRevision &&
    trip.factsRevision === request.factsRevision && trip.currency === request.currency, 'Refresh the trip before reviewing this plan.');
  requireFields(response, ['schemaVersion', 'requestId', 'currency', 'days', 'questions', 'assumptions']);
  check(response.schemaVersion === 1 && response.requestId === request.requestId && response.currency === trip.currency);
  for (const values of [response.questions, response.assumptions]) {
    check(Array.isArray(values));
    for (const item of values) requiredText(item, 500);
  }
  check(response.assumptions.length && Array.isArray(response.days) && response.days.length === request.days);
  const operations = [];
  if (request.days > trip.days.length) {
    check(!trip.startDate);
    operations.push({ type: 'extendDays', count: request.days });
  }
  for (const [offset, day] of response.days.entries()) {
    requireFields(day, ['offset', 'visits']);
    check(day.offset === offset && Array.isArray(day.visits));
    for (const visit of day.visits) {
      check(trip.currency || (visit.estimateMinor == null && visit.fareMinor == null), 'An estimate requires a currency.');
      operations.push({ type: 'addVisit', offset, visit });
    }
  }
  check(operations.some(op => op.type === 'addVisit'));
  return makeProposal(trip, operations, idempotencyKey);
}
