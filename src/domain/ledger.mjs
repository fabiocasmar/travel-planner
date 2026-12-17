import { netExpenses } from './reserved-stops.mjs';
import { addExpense, allocationsOf, sharedFund, validateTrip } from './trips.mjs';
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
  const debts = [];
  let spentMinor = 0;
  for (const expense of netExpenses(trip)) {
    spentMinor += expense.amountMinor;
    account(expense.payerId).paidMinor += expense.amountMinor;
    for (const { budgetOwnerId, amountMinor } of allocationsOf(expense)) {
      account(budgetOwnerId).spentMinor += amountMinor;
      if (expense.reimburse && budgetOwnerId !== expense.payerId && amountMinor) {
        debts.push({ fromId: budgetOwnerId, toId: expense.payerId, amountMinor });
      }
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
