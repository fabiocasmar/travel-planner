import { convertMinor } from './exchange.mjs';
import { requireFields, requiredText } from './validation.mjs';

function check(valid, message = 'Check the receipt details.') {
  if (!valid) throw new TypeError(message);
}

export function receiptTotal(entry, currency) {
  requireFields(entry, ['entryId', 'kind', 'currency', 'subtotalMinor', 'tipMinor', 'rate', 'rateDate', 'date']);
  check(['authorization', 'final'].includes(entry.kind));
  check([entry.subtotalMinor, entry.tipMinor].every(n => Number.isSafeInteger(n) && n >= 0),
    'Enter a nonnegative subtotal and tip.');
  if (entry.currency === currency) {
    check(entry.rate === '1' && entry.rateDate === '', 'Use the original amount for the trip currency.');
  } else {
    check(entry.rateDate, 'Enter the date the exchange rate applied.');
  }
  const total = convertMinor(entry.subtotalMinor + entry.tipMinor, entry.currency, { currency, rate: entry.rate });
  check(total > 0, 'The converted total must be positive.');
  return total;
}

// Pending authorizations own a future expense ID. Once a charge posts, the
// same ID points to the only ledger record and the private history stays here.
export function validateReconciliation(trip, { register, midnight, dayIds, people, payments, sharedFund }) {
  if (!Object.hasOwn(trip, 'reconciliation')) return;
  check(Array.isArray(trip.reconciliation) && trip.startDate && trip.currency,
    'Keep dates and a currency for all reconciled items.');
  const claimed = new Set();
  const owner = id => people.has(id) || id === sharedFund;
  for (const record of trip.reconciliation) {
    requireFields(record, ['expenseId', 'entries', 'pending']);
    const { expenseId, entries, pending } = record;
    check(!claimed.has(expenseId) && Array.isArray(entries) && entries.length);
    claimed.add(expenseId);
    let latest;
    for (const [index, entry] of entries.entries()) {
      latest = receiptTotal(entry, trip.currency);
      register(entry.entryId);
      midnight(entry.date);
      if (entry.currency !== trip.currency) midnight(entry.rateDate);
      check(index === 0 || entry.kind === 'final', 'An authorization can be followed only by a posted charge.');
    }
    if (pending !== null) {
      register(expenseId);
      requireFields(pending, ['dayId', 'description', 'payerId', 'budgetOwnerId']);
      requiredText(pending.description, 300);
      check(entries.at(-1).kind === 'authorization');
      check(dayIds.has(pending.dayId) && owner(pending.payerId) && owner(pending.budgetOwnerId),
        'Keep the day and travelers linked to a pending authorization. Finalize or release the hold first.');
    } else {
      const payment = payments.get(expenseId);
      check(entries.at(-1).kind === 'final' && payment && payment.amountMinor === latest
        && payment.date === entries.at(-1).date, 'Use Reconcile charge to change the recorded amount or date.');
    }
  }
}
