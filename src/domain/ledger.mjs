import { netExpenses } from './reserved-stops.mjs';
import { allocationsOf, sharedFund, validateTrip } from './trips.mjs';

export { allocationsOf, correctExpense, sharedFund } from './trips.mjs';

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
