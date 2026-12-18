import { templateDraft, validateCopy } from './copy-template.mjs';
import { forecastSettings, paymentTargets } from './forecast.mjs';
import { netExpenses } from './reserved-stops.mjs';
import { tripLegs } from './routes.mjs';
import { expenseCategories, validateTrip } from './trips.mjs';

export function saveReflection(trip, reflection) {
  return validateTrip({ ...trip, wrapUp: { reflection } });
}

function mealIds(trip) {
  return new Set(trip.routeData?.stops.filter(s => s.meal).map(s => s.visitId));
}

// A template deliberately has no ledger, timestamps, names of travelers,
// locations, free-form trip title, history, planned prices or provider records.
export function placeTemplate(trip) {
  // Existing public labels are shown in full in Review places. Still
  // reject known traveler names, references and unsafe label patterns.
  const { days, redacted } = templateDraft(trip, { preclear: false });
  if (redacted) throw new TypeError('Remove private details or use Export template to review each place.');
  return validateCopy({ schemaVersion: 2, kind: 'itinerary-template', title: 'Saved itinerary', days });
}

// Reconstruct the scheduled plan before filtering out completed stops. Compare
// its prices with today's ledger including later payments and partial refunds.
export function tripSummary(trip) {
  const completed = [], skipped = [];
  const facts = new Set(trip.visitFacts?.map(f => f.visitId));
  const meals = mealIds(trip);
  const category = new Map();
  const planned = new Map();
  const categories = Object.fromEntries(expenseCategories.map(name => [name, { actual: 0, planned: 0 }]));
  for (const day of [...trip.days, { visits: trip.pendingVisits ?? [] }]) {
    for (const v of day.visits) {
      const { visitId, name, city } = v;
      (facts.has(visitId) ? completed : skipped).push({ visitId, name, city });
      category.set(visitId, meals.has(visitId) ? 'Meals' : 'Activities');
      if (day.dayId || facts.has(visitId)) planned.set(visitId, v.estimateMinor ?? null);
    }
  }
  for (const leg of tripLegs({ ...trip, visitFacts: [] })) {
    category.set(leg.legId, 'Transport');
    planned.set(leg.legId, leg.estimateMinor);
  }
  for (const item of forecastSettings(trip).items) {
    if (item.kind === 'leg') category.set(item.itemId, 'Transport');
    if (item.kind === 'manual') planned.set(item.itemId, item.estimateMinor ?? (item.minimumMinor || null));
    if (item.minimumMinor) planned.set(item.itemId, Math.max(item.minimumMinor, planned.get(item.itemId) ?? 0));
  }
  for (const r of trip.reservations ?? []) {
    if (planned.get(r.visitId) == null) planned.set(r.visitId, r.amountMinor);
  }
  for (const [id, amount] of planned) {
    const row = categories[category.get(id) ?? 'Other'];
    const sum = row.planned + amount;
    row.planned = amount == null || row.planned == null || !Number.isSafeInteger(sum) ? null : sum;
  }
  const targets = paymentTargets(trip);
  let spentMinor = 0;
  for (const e of netExpenses(trip)) {
    const name = e.category ?? category.get(targets.get(e.expenseId)) ?? 'Other';
    categories[name].actual += e.amountMinor;
    spentMinor += e.amountMinor;
  }
  return { categories, spentMinor, completed, skipped };
}
