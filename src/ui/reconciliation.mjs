import { calendarDate, decimalText, t } from '../i18n/language.mjs';
import { approveCharge, previewCharge, releaseHold } from '../domain/reconciliation.mjs';
import { receiptTotal } from '../domain/receipts.mjs';
import { parseAmount } from '../domain/trips.mjs';
import { button, decimal, editor, el, field, money, select } from './controls.mjs';

function breakdown(entry, currency) {
  const { kind, subtotalMinor, tipMinor, date, rate, rateDate } = entry;
  const row = el('div', null, 'comparison wide');
  const amount = value => money(value, entry.currency);
  row.append(el('strong', (kind === 'authorization' ? t('Authorization') : t('Final charge')) + ' · ' + calendarDate(date)),
    el('p', amount(subtotalMinor) + ' + ' + amount(tipMinor) + t(' tip = ') + amount(subtotalMinor + tipMinor)));
  if (entry.currency !== currency) row.append(el('small', '1 ' + entry.currency + ' = ' + decimalText(rate) + ' ' + currency + ' · ' + calendarDate(rateDate)));
  row.append(el('p', t('Trip amount · ') + money(receiptTotal(entry, currency), currency)));
  return row;
}

function review(trip, day, save, names, preview, pending) {
  const { entry } = preview.input;
  const hold = entry.kind === 'authorization';
  const amount = value => money(value, trip.currency);
  const fields = [
    el('strong', preview.description, 'wide'), breakdown(entry, trip.currency),
    el('p', t('Payer · ') + names.get(preview.payerId), 'wide'),
  ];
  if (preview.previousMinor !== null) {
    fields.push(el('p', (pending ? t('Finalize the pending hold of ') : t('Replace the existing payment of '))
      + amount(preview.previousMinor) + t(' dated ') + calendarDate(preview.previousDate) + t(' with ') + amount(preview.amountMinor) + '.', 'wide notice'));
  }
  if (preview.similarHolds) {
    fields.push(el('p', t('A similar authorization is pending. If this is the same purchase, cancel and use Finalize charge on that hold.'), 'wide notice'));
  }
  if (preview.similar) {
    fields.push(el('p', t('Another payment has the same amount. Continue only for a separate charge or a correction to this item.'), 'wide notice'));
  }
  if (preview.allocations.length > 1) {
    fields.push(el('p', t('Shares keep their previous proportions. Extra minor units go to the largest remainders.'), 'wide'));
  }
  for (const part of preview.allocations) {
    const before = preview.previousAllocations.find(item => item.budgetOwnerId === part.budgetOwnerId);
    fields.push(el('strong', names.get(part.budgetOwnerId) + ' · '
      + (before ? amount(before.amountMinor) + ' → ' : '') + amount(part.amountMinor), 'wide'));
  }
  fields.push(el('p', hold ? t('A hold remains outside spending until you approve the final charge.')
    : t('Approval updates your local ledger only. No payment will be sent.'), 'wide'));
  editor(t('Review receipt'), hold ? t('Approve hold') : t('Approve charge'), fields,
    () => save(approveCharge(trip, preview, { confirmed: true }), day.offset));
}

function receiptForm(trip, day, save, names, expense, record) {
  const current = record?.entries.at(-1);
  const source = current?.currency ?? trip.currency;
  const existing = expense ?? record?.pending;
  const fields = [];
  if (existing) {
    fields.push(el('strong', existing.description, 'wide'), el('small',
      t('Enter the final amount for this payment only. Existing payer, budget owners and payment links are preserved.'), 'wide'));
    if (expense?.depositId) fields.push(el('p', t('Exclude the deposit already recorded for this purchase.'), 'wide notice'));
  } else {
    fields.push(
      select(t('Charge status'), 'kind', [['final', t('Final charge')], ['authorization', t('Pending authorization')]]),
      field(t('Description'), 'description', '', { required: true, maxLength: 300 }),
      select(t('Paid by'), 'payerId', names), select(t('Budget owner'), 'budgetOwnerId', names),
    );
  }
  const currency = field(t('Receipt currency'), 'currency', source, { required: true, maxLength: 3 });
  currency.querySelector('input').setAttribute('list', 'currencies');
  const exchange = el('div', null, 'fields wide');
  const rate = field(t('Exchange rate'), 'rate', current?.rateDate ? decimalText(current.rate) : '', { required: true, inputMode: 'decimal' });
  const date = field(t('Rate date'), 'rateDate', current?.rateDate, { required: true, type: 'date' });
  const explain = el('small', '', 'wide');
  function showExchange() {
    const code = currency.querySelector('input').value.trim().toUpperCase();
    exchange.replaceChildren();
    exchange.hidden = !code || code === trip.currency;
    if (!exchange.hidden) {
      explain.textContent = t('Enter the value of one ') + code + t(' in ') + trip.currency + t(' and the date that rate applied.');
      exchange.append(explain, rate, date);
    }
  }
  fields.push(currency,
    field(t('Payment date'), 'date', current?.date ?? expense?.date ?? day.date, { type: 'date', required: true }),
    field(t('Amount before tip'), 'subtotal', decimal(current?.subtotalMinor ?? expense?.amountMinor, source),
      { required: true, inputMode: 'decimal' }),
    field(t('Tip'), 'tip', current?.tipMinor ? decimal(current.tipMinor, source) : '0', { inputMode: 'decimal' }),
    exchange, el('small', t('Only type amounts and dates. Receipt images and documents stay outside the ledger.'), 'wide'));
  showExchange();
  currency.oninput = () => {
    rate.querySelector('input').value = '';
    date.querySelector('input').value = '';
    showExchange();
  };
  const expenseId = expense?.expenseId ?? record?.expenseId ?? crypto.randomUUID();
  const entryId = crypto.randomUUID();
  editor(existing ? t('Reconcile receipt') : t('Enter receipt'), t('Review charge'), fields, data => {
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
  controls.append(button(t('Enter receipt'), () => receiptForm(trip, day, save, names)));
  panel.append(controls);
  const holds = [...records.values()].filter(item => item.pending?.dayId === day.dayId);
  if (holds.length) panel.append(el('h3', t('Pending authorizations')), el('small', t('Excluded from spending until finalized.')));
  for (const record of holds) {
    const buttons = el('div', null, 'actions tools');
    buttons.append(button(t('Finalize charge'), () => receiptForm(trip, day, save, names, null, record)),
      button(t('Release hold'), () => editor(t('Release this hold?'), t('Remove authorization'), [
        el('p', t('This removes the local hold only. It does not contact the merchant or your bank.'), 'wide'),
      ], () => save(releaseHold(trip, record.expenseId), day.offset)), 'quiet'));
    panel.append(el('strong', record.pending.description), breakdown(record.entries[0], trip.currency), buttons);
  }
  return {
    panel,
    attach(expense, description, row) {
      const record = records.get(expense.expenseId);
      if (record) {
        const history = el('details');
        history.id = 'trip-receipt-' + expense.expenseId;
        history.append(el('summary', t('Receipt history')));
        for (const entry of record.entries) history.append(breakdown(entry, trip.currency));
        description.append(history);
      }
      row.append(button(t('Reconcile charge'), () => receiptForm(trip, day, save, names, expense, record), 'quiet'));
    },
  };
}
