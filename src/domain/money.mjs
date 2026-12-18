// The standalone owner, shared browser and server use the same integer
// conversions. This module has no storage, account or network dependency.
const currencies = new Set(Intl.supportedValuesOf('currency'));

function check(ok, message = 'Check the payer, shares and beneficiaries.') {
  if (!ok) throw new TypeError(message);
}

export function parseAmount(text, currency) {
  check(currencies.has(currency), 'Select a currency before entering an amount.');
  const format = new Intl.NumberFormat('en', { style: 'currency', currency });
  const digits = format.resolvedOptions().maximumFractionDigits;
  check(typeof text === 'string' && text.length <= 40, 'Invalid or oversized text field.');
  const value = text.trim();
  const [whole, fraction = ''] = value.split('.');
  check(/^\d+(?:\.\d+)?$/.test(value) && fraction.length <= digits,
    `Enter a nonnegative amount with up to ${digits} decimal places.`);
  const minor = Number(whole + fraction.padEnd(digits, '0'));
  check(Number.isSafeInteger(minor) && minor >= 0, 'Amount is too large.');
  return minor;
}

export function splitEqually(amountMinor, ids) {
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0 || !Array.isArray(ids)
      || !ids.length || new Set(ids).size !== ids.length) {
    throw new TypeError('Enter a positive amount and choose at least one traveler.');
  }
  const share = Math.floor(amountMinor / ids.length);
  const remainder = amountMinor % ids.length;
  return ids.map((budgetOwnerId, index) => ({
    budgetOwnerId, amountMinor: share + (index < remainder ? 1 : 0),
  }));
}

// Only this calculation is available offline. The server rechecks the
// current roster, trip, permissions and final allocations before a write.
export function sharedPayment(currency, participants, draft) {
  const { expenseId, description, amount, payerId, split, shares, beneficiaryIds, reimburse } = draft;
  const ids = new Set(participants.map(person => person.id));
  const amountMinor = parseAmount(amount, currency);
  check(typeof description === 'string' && description.length <= 300 && description.trim());
  check(ids.has(payerId) || (payerId === 'shared-fund' && !reimburse));
  check(amountMinor > 0 && Array.isArray(shares) && typeof reimburse === 'boolean');
  check(Array.isArray(beneficiaryIds) && new Set(beneficiaryIds).size === beneficiaryIds.length
    && beneficiaryIds.every(id => ids.has(id)));
  let allocations;
  if (split === 'payer') {
    check(shares.length === 0);
    allocations = [{ budgetOwnerId: payerId, amountMinor }];
  } else {
    check((split === 'equal' || split === 'exact') && shares.length && shares.length <= ids.size);
    const chosen = new Map(shares.map(item => [item.id, item.amount]));
    // Remainders follow the stored roster, independent of checkbox order.
    const selected = [...ids].filter(id => chosen.has(id));
    check(selected.length === shares.length);
    allocations = split === 'equal' ? splitEqually(amountMinor, selected) : selected.map(budgetOwnerId => ({
      budgetOwnerId, amountMinor: parseAmount(chosen.get(budgetOwnerId), currency),
    }));
    check(allocations.reduce((sum, part) => sum + part.amountMinor, 0) === amountMinor);
  }
  return { expenseId, description: description.trim(), amountMinor, payerId, allocations,
    ...(beneficiaryIds.length && { beneficiaryIds: [...beneficiaryIds] }), reimburse };
}
