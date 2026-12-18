import { netExpenses, reservationCost } from './reserved-stops.mjs';
import { requireFields, requiredText, validateId } from './validation.mjs';

function check(valid, message = 'Invalid spending forecast settings.') {
  if (!valid) throw new TypeError(message);
}

function sum(...amounts) {
  const total = amounts.reduce((a, b) => a + b, 0);
  check(Number.isSafeInteger(total), 'Forecast total is too large.');
  return total;
}

const amount = n => Number.isSafeInteger(n) && n >= 0;

function validDate(text) {
  return text === '' || (typeof text === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(text)
    && text >= '0001' && Number.isFinite(Date.parse(text)) && new Date(text).toISOString().slice(0, 10) === text);
}

export function forecastSettings(trip) {
  return trip.forecastSettings ?? {
    currency: trip.currency, cutoffDate: '', bufferMinor: 0, cashAvailableMinor: null, closedDayIds: [], items: [],
  };
}

// A deposit and its balance pay for the same item. Resolve all explicit links
// first so a later settlement can also identify a previously unlinked deposit.
export function paymentTargets(trip, items = forecastSettings(trip).items) {
  const targets = new Map(trip.expenses.map(e => [e.expenseId, e.plannedItemId]));
  for (const item of items) {
    for (const id of item.paymentIds ?? []) {
      check(targets.has(id) && !targets.get(id), 'Each payment can cover only one planned item.');
      targets.set(id, item.itemId);
    }
  }
  for (const record of trip.reservations ?? []) {
    for (const id of record.paymentIds) {
      check(targets.has(id) && (!targets.get(id) || targets.get(id) === record.visitId),
        'This payment is already linked to a different item.');
      targets.set(id, record.visitId);
    }
  }
  for (const { expenseId, depositId } of trip.expenses) {
    if (!depositId) continue;
    const deposit = targets.get(depositId);
    const balance = targets.get(expenseId);
    check(!deposit || !balance || deposit === balance,
      'Link the deposit and its balance to the same planned item. Check the payment and commitment links.');
    targets.set(depositId, deposit ?? balance);
    targets.set(expenseId, deposit ?? balance);
  }
  return targets;
}

export function validateForecastSettings(trip) {
  if (!Object.hasOwn(trip, 'forecastSettings')) return;
  const s = trip.forecastSettings;
  requireFields(s, ['currency', 'cutoffDate', 'bufferMinor', 'cashAvailableMinor', 'closedDayIds', 'items']);
  check(s.currency && s.currency === trip.currency, 'Keep the currency used for the forecast.');
  check(validDate(s.cutoffDate) && amount(s.bufferMinor) && (s.cashAvailableMinor === null || amount(s.cashAvailableMinor)));
  const days = new Map(trip.days.map(day => [day.dayId, day]));
  check(Array.isArray(s.closedDayIds) && new Set(s.closedDayIds).size === s.closedDayIds.length);
  for (const id of s.closedDayIds) check(days.get(id)?.date, 'Only dated days can be closed.');
  const visits = new Set(trip.days.flatMap(day => day.visits.map(v => v.visitId)));
  for (const v of trip.pendingVisits ?? []) visits.add(v.visitId);
  const seen = new Set();
  check(Array.isArray(s.items));
  for (const item of s.items) {
    requireFields(item, ['kind', 'itemId', 'dayId', 'label', 'estimateMinor', 'minimumMinor', 'released', 'paymentIds']);
    requiredText(item.label, 200);
    check(days.has(item.dayId), 'Move or remove commitments on the affected day first.');
    check(['visit', 'leg', 'manual'].includes(item.kind));
    if (item.kind === 'leg') check(typeof item.itemId === 'string' && /^[\w:-]{1,512}$/.test(item.itemId));
    else validateId(item.itemId);
    check(!seen.has(item.itemId) && (item.kind === 'visit') === visits.has(item.itemId),
      'Each commitment must link to a distinct item in this trip.');
    seen.add(item.itemId);
    check(item.estimateMinor === null || (item.kind === 'manual' && amount(item.estimateMinor)));
    check(amount(item.minimumMinor) && typeof item.released === 'boolean' && Array.isArray(item.paymentIds));
  }
  paymentTargets(trip, s.items);
}

export function setForecastSettings(trip, changes) {
  const next = { ...trip, forecastSettings: structuredClone({ ...forecastSettings(trip), ...changes }) };
  validateForecastSettings(next);
  const s = next.forecastSettings;
  if (!s.cutoffDate && !s.bufferMinor && s.cashAvailableMinor === null && !s.closedDayIds.length && !s.items.length) {
    delete next.forecastSettings;
  }
  return next;
}

export function setDayClosed(trip, dayId, closed) {
  const ids = new Set(forecastSettings(trip).closedDayIds);
  if (closed) ids.add(dayId);
  else ids.delete(dayId);
  return setForecastSettings(trip, { closedDayIds: [...ids] });
}

export function paidForItem(trip, item) {
  const targets = paymentTargets(trip, [item]);
  return netExpenses(trip).reduce((paid, e) => targets.get(e.expenseId) === item.itemId
    ? sum(paid, e.amountMinor) : paid, 0);
}

export function setCommitment(trip, input) {
  const { kind, itemId, dayId, label, estimateMinor = null, remainingMinor, released, paymentIds = [] } = input;
  check(amount(remainingMinor), 'Enter the unpaid commitment.');
  // Save the total guaranteed cost so later linked payments reduce the unpaid part.
  const minimumMinor = remainingMinor ? sum(paidForItem(trip, input), remainingMinor) : 0;
  const item = { kind, itemId, dayId, label, estimateMinor, minimumMinor, released, paymentIds };
  const items = forecastSettings(trip).items.filter(other => other.itemId !== itemId);
  return setForecastSettings(trip, { items: [...items, item] });
}

function totals(row) {
  const knownMinor = sum(row.paidMinor, row.committedMinor, row.estimatedMinor);
  const incomplete = row.missing.length > 0;
  return { ...row, knownMinor, incomplete, forecastMinor: incomplete ? null : knownMinor };
}

export function forecast(trip, options = {}) {
  const settings = forecastSettings(trip);
  const { cutoffDate = settings.cutoffDate, legs = [], missingLabel = key => key } = options;
  check(validDate(cutoffDate));
  const closed = new Set(settings.closedDayIds);
  const rows = new Map(trip.days.map(day => [day.dayId, {
    dayId: day.dayId, date: day.date, closed: closed.has(day.dayId),
    paidMinor: 0, committedMinor: 0, estimatedMinor: 0, missing: [],
  }]));
  const payments = new Map();
  const targets = paymentTargets(trip);
  for (const payment of netExpenses(trip)) {
    // The itinerary day controls reporting, even for charges paid after midnight.
    const day = rows.get(payment.dayId);
    day.paidMinor = sum(day.paidMinor, payment.amountMinor);
    const id = targets.get(payment.expenseId);
    if (id) payments.set(id, sum(payments.get(id) ?? 0, payment.amountMinor));
  }

  // The provider amount supersedes any manual estimate for the same visit.
  const binding = new Map(settings.items.map(item => [item.itemId, item]));
  for (const record of trip.reservations ?? []) {
    binding.set(record.visitId, { itemId: record.visitId, dayId: record.dayId,
      minimumMinor: reservationCost(record), released: true });
  }
  const commitments = new Map();
  for (const item of binding.values()) {
    const remaining = Math.max(0, item.minimumMinor - (payments.get(item.itemId) ?? 0));
    const day = rows.get(item.dayId);
    day.committedMinor = sum(day.committedMinor, remaining);
    commitments.set(item.itemId, { released: item.released, remaining });
  }

  // Only current route items contribute estimates. Settled payments and binding
  // commitments above stay on their own days if a leg disappears or a stop moves.
  const counted = new Set();
  function include(dayId, id, estimate, label) {
    const row = rows.get(dayId);
    check(row && !counted.has(id), 'A forecast item must appear on exactly one day.');
    counted.add(id);
    const binding = commitments.get(id);
    if (row.closed || binding?.released) return;
    if (estimate == null) {
      row.missing.push(label);
      return;
    }
    check(amount(estimate), 'Invalid cost estimate.');
    const balance = Math.max(0, estimate - (payments.get(id) ?? 0) - (binding?.remaining ?? 0));
    row.estimatedMinor = sum(row.estimatedMinor, balance);
  }
  const completed = new Set(trip.visitFacts?.map(f => f.visitId));
  for (const day of trip.days) {
    for (const visit of day.visits) {
      if (!completed.has(visit.visitId)) include(day.dayId, visit.visitId, visit.estimateMinor, visit.name);
    }
  }
  for (const leg of legs) include(leg.dayId, leg.legId, leg.estimateMinor, missingLabel('Transport fare'));
  for (const item of settings.items) {
    if (item.kind === 'manual') {
      const planned = item.estimateMinor ?? (item.minimumMinor || null);
      include(item.dayId, item.itemId, planned, item.label);
    }
  }

  // A blank outline has no prices yet. A known free activity, a paid item
  // or a dated rest day can still produce a genuine zero.
  const blankDraft = !trip.startDate && !counted.size && !settings.items.length && !trip.expenses.length;
  if (blankDraft) for (const row of rows.values()) row.missing.push(missingLabel('Itinerary'));
  const days = [...rows.values()].map(totals);
  const total = key => days.reduce((n, day) => sum(n, day[key]), 0);
  const missing = blankDraft ? [] : days.flatMap(day => day.missing);
  if (!trip.currency) missing.push(missingLabel('Currency'));
  if (!days.length || blankDraft) missing.push(missingLabel('Itinerary'));
  const result = totals({ paidMinor: total('paidMinor'), committedMinor: total('committedMinor'),
    estimatedMinor: total('estimatedMinor'), missing });
  const { bufferMinor, cashAvailableMinor } = settings;
  const remainingMinor = trip.budgetMinor == null ? null : trip.budgetMinor - result.paidMinor;
  const byCutoff = days.filter(day => !cutoffDate || !day.date || day.date <= cutoffDate);
  const cashUnknown = !trip.currency || !days.length || byCutoff.some(day => day.incomplete || (cutoffDate && !day.date));
  const dueMinor = byCutoff.reduce((n, day) => sum(n, day.estimatedMinor, day.committedMinor), bufferMinor);
  const available = cashAvailableMinor ?? remainingMinor;
  const final = days.length > 0 && days.every(day => day.closed) && !result.committedMinor;
  return {
    ...result, currency: trip.currency, days, budgetMinor: trip.budgetMinor, remainingMinor, bufferMinor,
    projectedRemainingMinor: result.incomplete || trip.budgetMinor == null
      ? null : sum(trip.budgetMinor, -result.knownMinor, -bufferMinor),
    cutoffDate, dueMinor: cashUnknown ? null : dueMinor,
    cashNeededMinor: cashUnknown || available == null ? null : Math.max(0, sum(dueMinor, -available)),
    finalMinor: final ? result.paidMinor : null,
  };
}

function difference(before, after) {
  const knownDeltaMinor = (after?.knownMinor ?? 0) - (before?.knownMinor ?? 0);
  const incomplete = Boolean(before?.incomplete || after?.incomplete);
  return { before, after, knownDeltaMinor, deltaMinor: incomplete ? null : knownDeltaMinor, incomplete };
}

export function compareForecast(beforeTrip, afterTrip, { beforeLegs = [], afterLegs = [], cutoffDate } = {}) {
  check(beforeTrip.tripId === afterTrip.tripId && beforeTrip.currency === afterTrip.currency,
    'Compare forecasts for the same trip and base currency.');
  const before = forecast(beforeTrip, { legs: beforeLegs, cutoffDate });
  const after = forecast(afterTrip, { legs: afterLegs, cutoffDate });
  const left = new Map(before.days.map(day => [day.dayId, day]));
  const right = new Map(after.days.map(day => [day.dayId, day]));
  const ids = new Set([...left.keys(), ...right.keys()]);
  const days = [...ids].map(dayId => ({ dayId, ...difference(left.get(dayId), right.get(dayId)) }));
  return { ...difference(before, after), days };
}

export function forecastExport(trip, options) {
  const report = forecast(trip, options);
  const allocations = new Map();
  for (const e of netExpenses(trip)) {
    for (const { budgetOwnerId, amountMinor } of e.allocations ?? [e]) {
      allocations.set(budgetOwnerId, sum(allocations.get(budgetOwnerId) ?? 0, amountMinor));
    }
  }
  // Keep the export numerical. Exclude itinerary text, traveler names and payment notes.
  return {
    schemaVersion: 1, kind: 'spending-report', ...report, missing: report.missing.length,
    days: report.days.map(day => ({ ...day, missing: day.missing.length })),
    allocations: [...allocations].map(([budgetOwnerId, amountMinor]) => ({ budgetOwnerId, amountMinor })),
  };
}
