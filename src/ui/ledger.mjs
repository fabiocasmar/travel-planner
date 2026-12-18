import { site } from './site.mjs';
import { reconciliationTools } from './reconciliation.mjs';
import { addExpense, expenseCategories, parseAmount } from '../domain/trips.mjs';
import {
  allocationsOf, correctExpense, groupBalances, ledgerSummary, recordSettlement, reverseSettlement,
  setPersonalBudgets, sharedFund, splitEqually,
} from '../domain/ledger.mjs';
import { button, decimal, editor, el, field, money, select } from './controls.mjs';

const travelers = trip => trip.participants.map(({ id, name }, i) => [id, name || 'Traveler ' + (i + 1)]);
const plannedItems = trip => [
  ...trip.days.flatMap(day => day.visits.map(visit => [visit.visitId, 'Day ' + (day.offset + 1) + ' · ' + visit.name])),
  ...(trip.pendingVisits ?? []).map(visit => [visit.visitId, 'Pending · ' + visit.name]),
];

function choice(label, name, checked) {
  const wrapper = el('label', null, 'choice');
  const input = el('input');
  Object.assign(input, { type: 'checkbox', name, checked });
  wrapper.append(input, el('span', label));
  return wrapper;
}

function budgetsForm(trip, day, save) {
  const names = new Map(travelers(trip));
  const fields = trip.participants.map(({ id, budgetMinor }) =>
    field('Budget for ' + names.get(id), id, decimal(budgetMinor, trip.currency), { inputMode: 'decimal' }));
  editor('Personal budgets · ' + trip.currency, 'Save budgets', [
    el('p', 'Leave a field blank for no limit. These budgets are separate from the trip limit.', 'wide'),
    ...fields,
  ], data => {
    const amounts = Object.entries(data).map(([id, text]) => [id, text.trim() ? parseAmount(text, trip.currency) : null]);
    return save(setPersonalBudgets(trip, Object.fromEntries(amounts)), day.offset);
  });
}

function splitFields(trip, expense, people, owner, onChange) {
  const split = select('Split', 'split', [
    ['one', 'One budget'], ['equal', 'Equal shares'], ['exact', 'Exact amounts'],
  ], expense?.allocations ? 'exact' : 'one');
  const shares = new Map(expense?.allocations?.map(a => [a.budgetOwnerId, a.amountMinor]));
  const equal = people.map(([id, name]) => choice('Share with ' + name, 'equal-' + id, true));
  const exact = people.map(([id, name]) =>
    field('Share for ' + name, 'exact-' + id, decimal(shares.get(id), trip.currency), { inputMode: 'decimal' }));
  const box = el('div', null, 'wide');
  const update = () => {
    const mode = split.querySelector('select').value;
    box.replaceChildren();
    if (mode === 'one') box.append(owner);
    if (mode === 'equal') {
      box.append(el('small', 'Extra minor units go to the first selected travelers in order.'), ...equal);
    }
    if (mode === 'exact') box.append(...exact);
    onChange();
  };
  split.onchange = update;
  update();
  return [split, box];
}

function allocations(data, people, amount, currency) {
  if (data.split === 'equal') {
    return splitEqually(amount, people.filter(([id]) => data['equal-' + id]).map(([id]) => id));
  }
  if (data.split === 'exact') {
    return people.filter(([id]) => data['exact-' + id].trim()).map(([id]) => ({
      budgetOwnerId: id, amountMinor: parseAmount(data['exact-' + id], currency),
    }));
  }
}

export function expenseForm(trip, day, save, expense, recovered) {
  const { currency } = trip;
  const people = travelers(trip);
  const payers = [...people, [sharedFund, 'Shared fund']];
  const payer = select('Paid by', 'payerId', payers, expense?.payerId);
  const owner = select('Budget owner', 'budgetOwnerId', payers, expense?.budgetOwnerId);
  const reimburse = choice('Track repayments to the payer', 'reimburse', !!expense?.reimburse);
  const reconciled = !!expense && !!trip.reconciliation?.some(item => item.expenseId === expense.expenseId);
  const fields = [
    field('Description', 'description', expense?.description, { required: true, maxLength: 300 }),
    field('Amount', 'amount', decimal(expense?.amountMinor, currency), { required: true, inputMode: 'decimal', readOnly: reconciled }),
    payer, field('Payment date', 'date', expense?.date ?? day.date, { type: 'date', required: true, readOnly: reconciled }),
  ];
  if (reconciled) {
    fields.push(el('p', 'Use Reconcile charge to change the recorded amount or date.', 'wide'));
  }
  const updateDebt = () => {
    const input = reimburse.querySelector('input');
    input.disabled = payer.querySelector('select').value === sharedFund
      || (owner.parentNode && owner.querySelector('select').value === sharedFund);
    if (input.disabled) input.checked = false;
  };
  payer.onchange = owner.onchange = updateDebt;
  if (people.length > 1) fields.push(...splitFields(trip, expense, people, owner, updateDebt));
  else fields.push(owner);

  const benefits = el('details', null, 'wide');
  benefits.append(el('summary', 'Who benefits?'),
    el('small', 'Leave unchecked to use the travelers whose budgets cover this expense.'));
  for (const [id, name] of people) {
    benefits.append(choice(name, 'benefit-' + id, expense?.beneficiaryIds?.includes(id) ?? false));
  }
  if (people.length > 1) fields.push(benefits, reimburse);

  fields.push(select('Expense category', 'category',
    [['', 'Automatic'], ...expenseCategories.map(value => [value, value])], expense?.category));
  const items = plannedItems(trip);
  const planned = select('Planned item', 'plannedItemId', [['', 'Unlinked'], ...items], expense?.plannedItemId);
  if (items.length) fields.push(planned);

  const type = select('Payment type', 'type', [['purchase', 'Purchase'], ['deposit', 'Deposit']],
    expense?.isDeposit ? 'deposit' : 'purchase');
  fields.push(type);
  const used = new Set(trip.expenses.filter(e => e.expenseId !== expense?.expenseId).map(e => e.depositId));
  const deposits = trip.expenses.filter(e => e.isDeposit && e.expenseId !== expense?.expenseId && !used.has(e.expenseId));
  if (deposits.length) {
    const apply = select('Apply deposit', 'depositId', [['', 'None'], ...deposits.map(e =>
      [e.expenseId, [e.description, money(e.amountMinor, currency), e.date].join(' · ')])], expense?.depositId);
    const input = apply.querySelector('select');
    const note = el('p', 'Enter only the remaining payment in Amount. The deposit already counts toward spending.', 'wide');
    const update = () => {
      input.disabled = type.querySelector('select').value === 'deposit';
      note.hidden = input.disabled || !input.value;
      const deposit = deposits.find(item => item.expenseId === input.value);
      if (!input.disabled && deposit?.plannedItemId) planned.querySelector('select').value = deposit.plannedItemId;
    };
    type.onchange = input.onchange = update;
    update();
    fields.push(apply, note);
  }

  const expenseId = expense?.expenseId ?? recovered?.expenseId ?? crypto.randomUUID();
  editor((expense ? 'Edit' : 'Add') + ' expense · ' + currency, 'Save expense', fields, data => {
    const amountMinor = parseAmount(data.amount, currency);
    const beneficiaries = people.filter(([id]) => data['benefit-' + id]).map(([id]) => id);
    const values = {
      category: data.category || undefined, expenseId, description: data.description, amountMinor, date: data.date, payerId: data.payerId,
      budgetOwnerId: data.budgetOwnerId, allocations: allocations(data, people, amountMinor, currency),
      beneficiaryIds: beneficiaries.length ? beneficiaries : undefined, reimburse: !!data.reimburse,
      plannedItemId: data.plannedItemId || undefined, isDeposit: data.type === 'deposit',
      depositId: data.depositId || undefined,
    };
    return save(expense ? correctExpense(trip, expenseId, values) : addExpense(trip, day.dayId, values), day.offset);
  }, site.drafts?.watch({ kind: 'expense', tripId: trip.tripId, revision: trip.revision,
    dayId: day.dayId, itemId: expense?.expenseId, expenseId }, recovered));
}

export function renderLedger(trip, day, save) {
  const ledger = el('div');
  if (!trip.currency) {
    ledger.append(el('p', 'Choose a currency in Edit trip to record expenses.'));
    return ledger;
  }
  const { currency } = trip;
  const names = new Map([...travelers(trip), [sharedFund, 'Shared fund']]);
  const items = new Map(plannedItems(trip));
  const payments = new Map(trip.expenses.map(e => [e.expenseId, e.description]));
  const totals = ledgerSummary(trip);
  const refunds = (trip.reservations ?? []).flatMap(record => record.refunds);
  if (refunds.length) {
    const credited = refunds.reduce((total, refund) => total + refund.amountMinor, 0);
    ledger.append(el('small', 'Net spending includes refunds of ' + money(credited, currency) + '. Original charges appear below.'));
  }
  const remaining = value => value == null ? 'No limit' :
    money(Math.abs(value), currency) + (value < 0 ? ' over budget' : ' remaining');
  ledger.append(el('p', 'Spent · ' + money(totals.spentMinor, currency)), el('small', remaining(totals.remainingMinor)));
  const receipts = reconciliationTools(trip, day, save, names);
  const charges = el('ul');
  for (const expense of trip.expenses.filter(item => item.dayId === day.dayId)) {
    const row = el('li', null, 'row');
    const description = el('div');
    const shares = allocationsOf(expense).map(a => names.get(a.budgetOwnerId) + ' ' + money(a.amountMinor, currency));
    description.append(el('strong', expense.description), el('small', expense.date + ' · Paid by ' + names.get(expense.payerId)),
      el('small', 'Budgets · ' + shares.join(', ')));
    if (expense.beneficiaryIds) description.append(el('small', 'For ' + expense.beneficiaryIds.map(id => names.get(id)).join(', ')));
    if (expense.plannedItemId) description.append(el('small', items.get(expense.plannedItemId)));
    for (const refund of refunds.filter(r => r.expenseId === expense.expenseId)) {
      description.append(el('small', 'Refund · ' + refund.date + ' · ' + money(refund.amountMinor, currency)));
    }
    if (expense.isDeposit) description.append(el('small', 'Deposit'));
    if (expense.depositId) description.append(el('small', 'Applied deposit · ' + payments.get(expense.depositId)));
    row.append(description, el('span', money(expense.amountMinor, currency)),
      button('Edit expense', () => expenseForm(trip, day, save, expense), 'quiet'));
    receipts.attach(expense, description, row);
    const name = description.querySelector('strong');
    name.id = 'charge-' + expense.expenseId;
    for (const action of row.querySelectorAll('button')) action.setAttribute('aria-describedby', name.id);
    charges.append(row);
  }
  ledger.append(charges.children.length ? charges : el('p', 'No expenses for this day.'));
  ledger.append(receipts.panel);
  const balances = el('ul');
  for (const person of totals.participants) {
    const row = el('li', null, 'row');
    row.append(el('strong', names.get(person.id)), el('span', money(person.spentMinor, currency)),
      el('small', remaining(person.remainingMinor) + ' · Paid ' + money(person.paidMinor, currency)));
    balances.append(row);
  }
  ledger.append(el('h3', 'Budget use across the trip'), balances);
  if (totals.sharedSpentMinor || totals.sharedPaidMinor) {
    ledger.append(el('small', 'Shared fund · Paid ' + money(totals.sharedPaidMinor, currency)
      + ' · Allocated ' + money(totals.sharedSpentMinor, currency)));
  }
  if (trip.expenses.some(item => item.reimburse) || trip.settlements?.length) {
    ledger.append(settlementPanel(trip, totals, save));
  }
  ledger.append(button('Personal budgets', () => budgetsForm(trip, day, save), 'quiet'));
  return ledger;
}

function settlementPanel(trip, totals, save) {
  const { currency } = trip;
  const { accounts, plan } = groupBalances(trip, totals);
  const names = new Map(trip.participants.map(({ id, name }, index) =>
    [id, 'Traveler ' + (index + 1) + (name ? ' · ' + name : '')]));
  const panel = el('section', null, 'settlements');
  const amount = value => money(value, currency);
  const instruction = 'Record only repayments already made. No money will be sent. Trip spending stays unchanged.';
  panel.append(el('h3', 'Group balances · ' + currency),
    el('small', 'Tracked shares include refunds and recorded settlements.'));
  for (const { id, balanceMinor } of accounts) {
    const status = balanceMinor > 0 ? 'Receives ' + amount(balanceMinor)
      : balanceMinor < 0 ? 'Pays ' + amount(-balanceMinor) : 'Even';
    panel.append(el('small', names.get(id) + ' · ' + status));
  }
  if (!plan.length) panel.append(el('p', 'All tracked balances are settled.'));
  else panel.append(el('h3', 'Settlement plan'), el('small', instruction));
  for (const item of plan) {
    const line = names.get(item.fromId) + ' owes ' + names.get(item.toId) + ' · ' + amount(item.amountMinor);
    const row = el('div', null, 'row');
    const record = button('Record settlement', () => {
      const settlementId = crypto.randomUUID();
      editor('Record settlement', 'Confirm settlement', [
        el('p', line, 'wide'),
        field('Settlement amount', 'amount', decimal(item.amountMinor, currency), { inputMode: 'decimal', required: true }),
        el('p', instruction, 'wide'),
      ], data => {
        const amountMinor = parseAmount(data.amount, currency);
        if (!amountMinor || amountMinor > item.amountMinor) {
          throw new TypeError('Enter a positive amount within the outstanding balance.');
        }
        return save(recordSettlement(trip, { ...item, amountMinor, settlementId, currency }));
      });
    }, 'quiet');
    record.setAttribute('aria-label', 'Record settlement · ' + line);
    row.append(el('strong', line), record);
    panel.append(row);
  }
  if (trip.settlements?.length) panel.append(el('h3', 'Settlement history'));
  for (const [index, item] of (trip.settlements ?? []).entries()) {
    const line = names.get(item.fromId) + ' paid ' + names.get(item.toId) + ' · ' + amount(item.amountMinor);
    const row = el('div', null, 'row');
    row.append(el('span', line));
    if (item.reversed) row.append(el('small', 'Reversed'));
    else {
      const reverse = button('Reverse settlement', () => editor('Reverse settlement', 'Confirm reversal', [
        el('p', line, 'wide'),
        el('p', 'This restores the balance. No money will be sent. Trip spending stays unchanged.', 'wide'),
      ], () => save(reverseSettlement(trip, item.settlementId))), 'quiet');
      reverse.setAttribute('aria-label', 'Reverse settlement · ' + (index + 1) + ' · ' + line);
      row.append(reverse);
    }
    panel.append(row);
  }
  return panel;
}
