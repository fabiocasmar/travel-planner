import { netExpenses } from './reserved-stops.mjs';
import { addExpense, allocationsOf, balanceAccounts, sharedFund, trackedDebts, validateTrip } from './trips.mjs';
import { sharedPayment } from './money.mjs';
import { requireFields, validateId } from './validation.mjs';

export { allocationsOf, correctExpense, sharedFund } from './trips.mjs';

export { splitEqually } from './money.mjs';

export function setPersonalBudgets(trip, budgets) {
  const next = structuredClone(trip);
  for (const [id, budget] of Object.entries(budgets)) {
    const person = next.participants.find(item => item.id === id);
    if (!person) throw new TypeError('Unknown traveler.');
    if (budget === null) delete person.budgetMinor;
    else person.budgetMinor = budget;
  }
  return validateTrip(next);
}

const remaining = (limit, spent) => limit == null ? null : limit - spent;

export function ledgerSummary(trip) {
  const accounts = new Map(trip.participants.map(person => [person.id, { ...person, paidMinor: 0, spentMinor: 0 }]));
  const fund = { paidMinor: 0, spentMinor: 0 };
  const account = id => id === sharedFund ? fund : accounts.get(id);
  const expenses = netExpenses(trip);
  const debts = trackedDebts(expenses);
  let spentMinor = 0;
  for (const expense of expenses) {
    spentMinor += expense.amountMinor;
    account(expense.payerId).paidMinor += expense.amountMinor;
    for (const { budgetOwnerId, amountMinor } of allocationsOf(expense)) {
      account(budgetOwnerId).spentMinor += amountMinor;
    }
  }
  const participants = [...accounts.values()].map(person => ({
    ...person, remainingMinor: remaining(person.budgetMinor, person.spentMinor),
  }));
  return {
    spentMinor, remainingMinor: remaining(trip.budgetMinor, spentMinor),
    sharedPaidMinor: fund.paidMinor, sharedSpentMinor: fund.spentMinor, participants, debts,
  };
}

// Normalize a shared draft on the server. Never let a missing choice reach
// the owner's convenience defaults for an unassigned local payment.
export function reviewSharedExpense(trip, dayId, draft) {
  requireFields(draft, ['expenseId', 'description', 'amount', 'payerId', 'split', 'shares', 'beneficiaryIds', 'reimburse']);
  validateId(dayId);
  validateId(draft.expenseId);
  validateId(draft.payerId);
  if (!trip.days.some(day => day.dayId === dayId && day.date)
    || trip.expenses.some(item => item.expenseId === draft.expenseId)) {
    throw new TypeError('Choose a dated day and a new expense ID.');
  }
  if (!Array.isArray(draft.shares)) throw new TypeError('Choose the shares.');
  for (const share of draft.shares) {
    requireFields(share, draft.split === 'equal' ? ['id'] : ['id', 'amount']);
    validateId(share.id);
  }
  const expense = sharedPayment(trip.currency, trip.participants, draft);
  // Use the owner's actual validator without modifying the original trip.
  addExpense(trip, dayId, expense);
  return expense;
}

// Only explicitly tracked shares enter the plan. Budget use,
// beneficiaries and shared funds stay separate.
export function groupBalances(trip, ledger = ledgerSummary(trip)) {
  const accounts = balanceAccounts(trip, ledger.debts);
  // Settle the largest positions first, breaking ties in roster order.
  // Each step clears at least one person, giving at most n - 1 entries.
  const positions = sign => accounts.filter(row => sign * row.balanceMinor > 0)
    .map(row => ({ id: row.id, left: Math.abs(row.balanceMinor) })).sort((a, b) => b.left - a.left);
  const payers = positions(-1), recipients = positions(1), plan = [];
  let next = 0;
  for (const payer of payers) {
    while (payer.left) {
      const recipient = recipients[next];
      const amountMinor = Math.min(payer.left, recipient.left);
      plan.push({ fromId: payer.id, toId: recipient.id, amountMinor });
      payer.left -= amountMinor;
      recipient.left -= amountMinor;
      if (!recipient.left) next++;
    }
  }
  return { accounts, plan };
}

export function recordSettlement(trip, input) {
  const fields = ['settlementId', 'fromId', 'toId', 'currency', 'amountMinor'];
  requireFields(input, fields);
  const { settlementId, fromId, toId, amountMinor } = input;
  validateId(settlementId);
  const prior = trip.settlements?.find(item => item.settlementId === settlementId);
  if (prior) {
    if (fields.every(key => input[key] === prior[key])) return trip;
    throw new TypeError('This settlement ID was already used.');
  }
  const { accounts } = groupBalances(trip);
  const balance = id => accounts.find(row => row.id === id)?.balanceMinor ?? 0;
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0
      || amountMinor > Math.min(-balance(fromId), balance(toId))) {
    throw new TypeError('Enter a positive amount within both outstanding balances.');
  }
  const settlements = [...(trip.settlements ?? []), { ...input, reversed: false }];
  return validateTrip({ ...trip, settlements });
}

export function reverseSettlement(trip, settlementId) {
  validateId(settlementId);
  const prior = trip.settlements?.find(item => item.settlementId === settlementId);
  if (!prior) throw new TypeError('Choose a recorded settlement.');
  if (prior.reversed) return trip;
  const settlements = trip.settlements.map(item => item === prior ? { ...item, reversed: true } : item);
  return validateTrip({ ...trip, settlements });
}
