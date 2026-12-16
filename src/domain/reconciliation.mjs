import { addExpense, allocationsOf, correctExpense, validateTrip } from './trips.mjs';
import { receiptTotal } from './receipts.mjs';
import { requireFields } from './validation.mjs';

function check(valid, message) {
  if (!valid) throw new TypeError(message);
}

// Largest remainders preserve the original budget proportions and allocate
// every minor unit once. Resolve ties in the stored order.
function rescale(expense, total) {
  const original = BigInt(expense.amountMinor);
  const portions = expense.allocations.map(({ budgetOwnerId, amountMinor }, index) => {
    const product = BigInt(total) * BigInt(amountMinor);
    return { budgetOwnerId, amountMinor: Number(product / original), index, remainder: product % original };
  });
  const left = total - portions.reduce((sum, item) => sum + item.amountMinor, 0);
  const ordered = [...portions].sort((a, b) => Number(b.remainder - a.remainder) || a.index - b.index);
  for (let i = 0; i < left; i++) ordered[i].amountMinor++;
  return portions.map(({ budgetOwnerId, amountMinor }) => ({ budgetOwnerId, amountMinor }));
}

function plan(trip, raw) {
  requireFields(raw, ['expenseId', 'payment', 'entry']);
  const input = structuredClone(raw);
  const { expenseId, payment, entry } = input;
  const records = trip.reconciliation ?? [];
  const record = records.find(item => item.expenseId === expenseId);
  const existing = trip.expenses.find(item => item.expenseId === expenseId);
  const original = existing ?? record?.pending;
  if (original) {
    check(payment === null && entry.kind === 'final', 'Review the existing item before replacing its amount.');
  } else {
    check(payment, 'Choose an existing item or start a new receipt.');
    requireFields(payment, ['dayId', 'description', 'payerId', 'budgetOwnerId']);
  }
  const item = original ?? payment;
  const amountMinor = receiptTotal(entry, trip.currency);
  const pending = entry.kind === 'authorization' ? payment : null;
  const updated = { expenseId, pending, entries: [...(record?.entries ?? []), entry] };
  const draft = { ...trip, reconciliation: [...records.filter(other => other !== record), updated] };
  let next;
  if (pending) {
    next = validateTrip(draft);
  } else if (existing) {
    next = correctExpense(draft, expenseId, {
      amountMinor, date: entry.date,
      ...(existing.allocations && { allocations: rescale(existing, amountMinor) }),
    });
  } else {
    next = addExpense(draft, item.dayId, { ...item, expenseId, amountMinor, date: entry.date });
  }
  const posted = next.expenses.find(other => other.expenseId === expenseId);
  const previousMinor = existing?.amountMinor ?? (record ? receiptTotal(record.entries.at(-1), trip.currency) : null);
  const preview = {
    input, tripId: trip.tripId, revision: trip.revision, currency: trip.currency, dayId: item.dayId,
    description: item.description, payerId: item.payerId, previousMinor, amountMinor,
    previousDate: existing?.date ?? record?.entries.at(-1).date ?? '',
    previousEntryId: record?.entries.at(-1).entryId ?? null,
    previousAllocations: existing ? allocationsOf(existing) : [],
    allocations: posted ? allocationsOf(posted) : [{ budgetOwnerId: item.budgetOwnerId, amountMinor }],
    similarHolds: original ? 0 : records.filter(other => other.pending &&
      (other.pending.description.toLowerCase() === item.description.toLowerCase()
        || receiptTotal(other.entries.at(-1), trip.currency) === amountMinor)).length,
    similar: trip.expenses.filter(e => e.expenseId !== expenseId && e.amountMinor === amountMinor).length,
  };
  return { next, preview };
}

export function previewCharge(trip, input) {
  return structuredClone(plan(trip, input).preview);
}

export function approveCharge(trip, review, { confirmed = false } = {}) {
  check(confirmed === true, 'Confirm this charge separately.');
  check(review.tripId === trip.tripId, 'Choose the original trip.');
  const { expenseId, entry } = review.input;
  for (const record of trip.reconciliation ?? []) {
    const previous = record.entries.find(item => item.entryId === entry.entryId);
    if (!previous) continue;
    check(record.expenseId === expenseId && JSON.stringify(previous) === JSON.stringify(entry),
      'This receipt ID was already used.');
    return trip;
  }
  const { next, preview } = plan(trip, review.input);
  check(JSON.stringify(review) === JSON.stringify(preview), 'This charge changed. Review the latest amount and shares.');
  return next;
}

export function releaseHold(trip, expenseId) {
  const records = trip.reconciliation ?? [];
  check(records.some(record => record.expenseId === expenseId && record.pending), 'Choose a pending authorization.');
  const next = { ...trip, reconciliation: records.filter(item => item.expenseId !== expenseId) };
  if (!next.reconciliation.length) delete next.reconciliation;
  return validateTrip(next);
}
