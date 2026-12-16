import { approveCharge, previewCharge, releaseHold } from '../domain/reconciliation.mjs';
import { receiptTotal } from '../domain/receipts.mjs';
import { parseAmount } from '../domain/trips.mjs';
import { button, decimal, editor, el, field, money, select } from './controls.mjs';

function breakdown(entry, currency) {
  const { kind, subtotalMinor, tipMinor, date, rate, rateDate } = entry;
  const row = el('div', null, 'comparison wide');
  const amount = value => money(value, entry.currency);
  row.append(el('strong', (kind === 'authorization' ? 'Authorization' : 'Final charge') + ' · ' + date),
    el('p', amount(subtotalMinor) + ' + ' + amount(tipMinor) + ' tip = ' + amount(subtotalMinor + tipMinor)));
  if (entry.currency !== currency) row.append(el('small', '1 ' + entry.currency + ' = ' + rate + ' ' + currency + ' · ' + rateDate));
  row.append(el('p', 'Trip amount · ' + money(receiptTotal(entry, currency), currency)));
  return row;
}

function review(trip, day, save, names, preview, pending) {
  const { entry } = preview.input;
  const hold = entry.kind === 'authorization';
  const amount = value => money(value, trip.currency);
  const fields = [
    el('strong', preview.description, 'wide'), breakdown(entry, trip.currency),
    el('p', 'Payer · ' + names.get(preview.payerId), 'wide'),
  ];
  if (preview.previousMinor !== null) {
    fields.push(el('p', (pending ? 'Finalize the pending hold of ' : 'Replace the existing payment of ')
      + amount(preview.previousMinor) + ' dated ' + preview.previousDate + ' with ' + amount(preview.amountMinor) + '.', 'wide notice'));
  }
  if (preview.similarHolds) {
    fields.push(el('p', 'A similar authorization is pending. If this is the same purchase, cancel and use Finalize charge on that hold.', 'wide notice'));
  }
  if (preview.similar) {
    fields.push(el('p', 'Another payment has the same amount. Continue only for a separate charge or a correction to this item.', 'wide notice'));
  }
  if (preview.allocations.length > 1) {
    fields.push(el('p', 'Shares keep their previous proportions. Extra minor units go to the largest remainders.', 'wide'));
  }
  for (const part of preview.allocations) {
    const before = preview.previousAllocations.find(item => item.budgetOwnerId === part.budgetOwnerId);
    fields.push(el('strong', names.get(part.budgetOwnerId) + ' · '
      + (before ? amount(before.amountMinor) + ' → ' : '') + amount(part.amountMinor), 'wide'));
  }
  fields.push(el('p', hold ? 'A hold remains outside spending until you approve the final charge.'
    : 'Approval updates your local ledger only. No payment will be sent.', 'wide'));
  editor('Review receipt', hold ? 'Approve hold' : 'Approve charge', fields,
    () => save(approveCharge(trip, preview, { confirmed: true }), day.offset));
}

function receiptForm(trip, day, save, names, expense, record) {
  const current = record?.entries.at(-1);
  const source = current?.currency ?? trip.currency;
  const existing = expense ?? record?.pending;
  const fields = [];
  if (existing) {
    fields.push(el('strong', existing.description, 'wide'), el('small',
      'Enter the final amount for this payment only. Existing payer, budget owners and payment links are preserved.', 'wide'));
    if (expense?.depositId) fields.push(el('p', 'Exclude the deposit already recorded for this purchase.', 'wide notice'));
  } else {
    fields.push(
      select('Charge status', 'kind', [['final', 'Final charge'], ['authorization', 'Pending authorization']]),
      field('Description', 'description', '', { required: true, maxLength: 300 }),
      select('Paid by', 'payerId', names), select('Budget owner', 'budgetOwnerId', names),
    );
  }
  const currency = field('Receipt currency', 'currency', source, { required: true, maxLength: 3 });
  currency.querySelector('input').setAttribute('list', 'currencies');
  const exchange = el('div', null, 'fields wide');
  const rate = field('Exchange rate', 'rate', current?.rateDate ? current.rate : '', { required: true, inputMode: 'decimal' });
  const date = field('Rate date', 'rateDate', current?.rateDate, { required: true, type: 'date' });
  const explain = el('small', '', 'wide');
  function showExchange() {
    const code = currency.querySelector('input').value.trim().toUpperCase();
    exchange.replaceChildren();
    exchange.hidden = !code || code === trip.currency;
    if (!exchange.hidden) {
      explain.textContent = 'Enter the value of one ' + code + ' in ' + trip.currency + ' and the date that rate applied.';
      exchange.append(explain, rate, date);
    }
  }
  fields.push(currency,
    field('Payment date', 'date', current?.date ?? expense?.date ?? day.date, { type: 'date', required: true }),
    field('Amount before tip', 'subtotal', decimal(current?.subtotalMinor ?? expense?.amountMinor, source),
      { required: true, inputMode: 'decimal' }),
    field('Tip', 'tip', current?.tipMinor ? decimal(current.tipMinor, source) : '0', { inputMode: 'decimal' }),
    exchange, el('small', 'Only type amounts and dates. Receipt images and documents stay outside the ledger.', 'wide'));
  showExchange();
  currency.oninput = () => {
    rate.querySelector('input').value = '';
    date.querySelector('input').value = '';
    showExchange();
  };
  const expenseId = expense?.expenseId ?? record?.expenseId ?? crypto.randomUUID();
  const entryId = crypto.randomUUID();
  editor(existing ? 'Reconcile receipt' : 'Enter receipt', 'Review charge', fields, data => {
    const code = data.currency.trim().toUpperCase();
    const entry = {
      entryId, kind: data.kind ?? 'final', currency: code, date: data.date,
      subtotalMinor: parseAmount(data.subtotal, code), tipMinor: data.tip.trim() ? parseAmount(data.tip, code) : 0,
      rate: code === trip.currency ? '1' : data.rate.trim(), rateDate: code === trip.currency ? '' : data.rateDate,
    };
    const payment = existing ? null : {
      dayId: day.dayId, description: data.description.trim(), payerId: data.payerId, budgetOwnerId: data.budgetOwnerId,
    };
    const preview = previewCharge(trip, { expenseId, payment, entry });
    review(trip, day, save, names, preview, record?.pending);
  });
}

export function reconciliationTools(trip, day, save, names) {
  const records = new Map((trip.reconciliation ?? []).map(item => [item.expenseId, item]));
  const panel = el('div');
  const controls = el('div', null, 'actions tools');
  controls.append(button('Enter receipt', () => receiptForm(trip, day, save, names)));
  panel.append(controls);
  const holds = [...records.values()].filter(item => item.pending?.dayId === day.dayId);
  if (holds.length) panel.append(el('h3', 'Pending authorizations'), el('small', 'Excluded from spending until finalized.'));
  for (const record of holds) {
    const buttons = el('div', null, 'actions tools');
    buttons.append(button('Finalize charge', () => receiptForm(trip, day, save, names, null, record)),
      button('Release hold', () => editor('Release this hold?', 'Remove authorization', [
        el('p', 'This removes the local hold only. It does not contact the merchant or your bank.', 'wide'),
      ], () => save(releaseHold(trip, record.expenseId), day.offset)), 'quiet'));
    panel.append(el('strong', record.pending.description), breakdown(record.entries[0], trip.currency), buttons);
  }
  return {
    panel,
    attach(expense, description, row) {
      const record = records.get(expense.expenseId);
      if (record) {
        const history = el('details');
        history.append(el('summary', 'Receipt history'));
        for (const entry of record.entries) history.append(breakdown(entry, trip.currency));
        description.append(history);
      }
      row.append(button('Reconcile charge', () => receiptForm(trip, day, save, names, expense, record), 'quiet'));
    },
  };
}
