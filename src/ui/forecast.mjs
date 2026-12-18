import { calendarDate, t } from '../i18n/language.mjs';
import {
  forecast, forecastSettings, paidForItem, paymentTargets, setCommitment, setDayClosed, setForecastSettings,
} from '../domain/forecast.mjs';
import { parseAmount } from '../domain/trips.mjs';
import { button, decimal, editor, el, field, money, select } from './controls.mjs';

function amountField(label, name, value, currency) {
  return field(label, name, decimal(value, currency), { inputMode: 'decimal' });
}

function choice(label, name, checked) {
  const wrapper = el('label', null, 'choice wide');
  const input = el('input');
  Object.assign(input, { type: 'checkbox', name, checked });
  wrapper.append(input, el('span', label));
  return wrapper;
}

function settingsForm(trip, persist) {
  const { currency } = trip;
  const s = forecastSettings(trip);
  editor(t('Forecast settings'), t('Save settings'), [
    field(t('Cutoff date'), 'cutoff', s.cutoffDate, { type: 'date' }),
    amountField(t('Cash available'), 'cash', s.cashAvailableMinor, currency),
    amountField(t('Buffer'), 'buffer', s.bufferMinor, currency),
    el('small', t('The cutoff includes that day. Leave it blank for the whole trip. Without a cash amount, the calculation uses the remaining budget.'), 'wide'),
  ], data => persist(setForecastSettings(trip, {
    cutoffDate: data.cutoff,
    cashAvailableMinor: data.cash.trim() ? parseAmount(data.cash, currency) : null,
    bufferMinor: data.buffer.trim() ? parseAmount(data.buffer, currency) : 0,
  })));
}

function commitmentForm(trip, day, persist, legs, item) {
  const { currency } = trip;
  const settings = forecastSettings(trip);
  const locked = new Set(settings.items.map(entry => entry.itemId));
  for (const record of trip.reservations ?? []) locked.add(record.visitId);
  const plans = new Map();
  const names = new Map(day.visits.map(visit => [visit.visitId, visit.name]));
  for (const visit of day.visits) {
    if (!locked.has(visit.visitId)) plans.set(visit.visitId, { label: visit.name, kind: 'visit' });
  }
  for (const leg of legs.filter(leg => leg.dayId === day.dayId)) {
    if (locked.has(leg.legId)) continue;
    const label = (names.get(leg.fromId) ?? t('Base')) + ' → ' + (names.get(leg.toId) ?? t('Base'));
    plans.set(leg.legId, { label: label.slice(0, 200), kind: 'leg' });
  }
  const fields = [];
  const manual = el('div', null, 'wide');
  const name = field(t('Commitment name'), 'label', item?.label, { maxLength: 200, required: true });
  const estimate = amountField(t('Estimate'), 'estimate', item?.estimateMinor, currency);
  const showManual = visible => manual.replaceChildren(...(visible ? [name, estimate] : []));
  if (item) {
    if (item.kind !== 'manual') fields.push(el('strong', item.label, 'wide'));
    showManual(item.kind === 'manual');
  } else {
    const picker = select(t('Planned item'), 'itemId', [['', t('New category')], ...[...plans].map(([key, p]) => [key, p.label])]);
    picker.onchange = event => showManual(!event.target.value);
    fields.push(picker);
    showManual(true);
  }
  const outstanding = item ? Math.max(0, item.minimumMinor - paidForItem(trip, item)) : null;
  fields.push(manual, amountField(t('Amount still committed'), 'remaining', outstanding, currency),
    choice(t('Release unused estimate'), 'released', item?.released ?? false),
    el('small', t('The commitment is what you still owe. Release the rest of the estimate if it is no longer needed.'), 'wide'));

  const used = paymentTargets(trip, settings.items.filter(other => other !== item));
  const payments = trip.expenses.filter(e => !used.get(e.expenseId) || item?.paymentIds.includes(e.expenseId));
  if (payments.length) {
    const details = el('details', null, 'wide');
    details.append(el('summary', t('Link payments already recorded')));
    for (const e of payments) {
      details.append(choice([e.description, calendarDate(e.date), money(e.amountMinor, currency)].join(' · '),
        'paid-' + e.expenseId, item?.paymentIds.includes(e.expenseId) ?? false));
    }
    fields.push(details);
  }
  editor(item ? t('Adjust commitment') : t('Add commitment'), t('Save commitment'), fields, data => {
    const plan = item ?? plans.get(data.itemId);
    const kind = plan?.kind ?? 'manual';
    return persist(setCommitment(trip, {
      kind, dayId: day.dayId, itemId: item?.itemId ?? (data.itemId || crypto.randomUUID()),
      label: kind === 'manual' ? data.label.trim() : plan.label,
      estimateMinor: data.estimate?.trim() ? parseAmount(data.estimate, currency) : null,
      remainingMinor: data.remaining.trim() ? parseAmount(data.remaining, currency) : 0,
      released: !!data.released, paymentIds: payments.filter(e => data['paid-' + e.expenseId]).map(e => e.expenseId),
    }));
  });
}

export function renderForecast(trip, day, save, options = {}) {
  const panel = el('section', null, 'panel');
  const { currency } = trip;
  if (!currency || !day) {
    panel.hidden = true;
    return panel;
  }
  const settings = forecastSettings(trip);
  const persist = next => save(next, day.offset);
  const plan = options.plan ?? forecast(trip, options);
  const current = plan.days.find(row => row.dayId === day.dayId);
  const display = value => value == null ? t('Unknown') : (value < 0 ? '−' : '') + money(Math.abs(value), currency);
  const heading = el('div', null, 'row');
  heading.append(el('h2', t('Spending forecast')), button(t('Forecast settings'), () => settingsForm(trip, persist)));
  const list = el('ul');
  function line(label, value) {
    const row = el('li', null, 'row');
    row.append(el('span', label), el('strong', display(value)));
    list.append(row);
  }
  if (plan.budgetMinor != null) line(t('Initial budget'), plan.budgetMinor);
  line(t('Paid so far'), plan.paidMinor);
  if (plan.remainingMinor != null) line(t('Current balance'), plan.remainingMinor);
  line(t('Unpaid commitments'), plan.committedMinor);
  line(t('Remaining estimates'), plan.estimatedMinor);
  line(plan.incomplete ? t('Known subtotal') : t('Forecast'), plan.knownMinor);
  line(t('Buffer'), plan.bufferMinor);
  if (plan.budgetMinor != null) line(t('Projected balance after buffer'), plan.projectedRemainingMinor);
  if (plan.finalMinor !== null) line(t('Final spending'), plan.finalMinor);
  panel.append(heading, list);
  if (plan.incomplete) panel.append(el('p', t('Incomplete forecast. Missing prices for ') + plan.missing.join(', ') + '.'));
  const cutoff = plan.cutoffDate ? t(' through ') + calendarDate(plan.cutoffDate) : t(' for the trip');
  panel.append(el('p', t('Extra cash needed') + cutoff + ' · ' + display(plan.cashNeededMinor)),
    el('small', t('Includes the buffer. Payments stay on their assigned itinerary days.')));

  const daily = el('details');
  daily.id = 'trip-daily-breakdown';
  daily.append(el('summary', t('Daily breakdown')));
  for (const [index, row] of plan.days.entries()) {
    daily.append(el('small', t('Day ') + (index + 1) + (row.closed ? t(' · Closed') : '')
      + t(' · Paid ') + display(row.paidMinor) + t(' · Forecast ') + display(row.forecastMinor)));
  }
  panel.append(daily, el('h3', t('Day ') + (day.offset + 1) + (current.closed ? t(' · Closed') : '')));
  for (const item of settings.items.filter(entry => entry.dayId === day.dayId)) {
    if (trip.reservations?.some(record => record.visitId === item.itemId)) {
      panel.append(el('small', item.label + t(' · The reservation replaces this estimate. Review it in Reservations.')));
      continue;
    }
    const row = el('div', null, 'row');
    const remaining = Math.max(0, item.minimumMinor - paidForItem(trip, item));
    row.append(el('strong', item.label + ' · ' + display(remaining) + t(' due')),
      button(t('Adjust commitment'), () => commitmentForm(trip, day, persist, options.legs ?? [], item), 'quiet'),
      button(t('Remove commitment'), () => editor(t('Remove commitment?'), t('Confirm removal'), [
        el('p', t('Keep existing payments and resume using the current itinerary estimate.'), 'wide'),
      ], () => persist(setForecastSettings(trip, { items: settings.items.filter(other => other !== item) }))), 'quiet danger'));
    panel.append(row);
  }
  const actions = el('div', null, 'actions tools');
  actions.append(button(t('Add commitment'), () => commitmentForm(trip, day, persist, options.legs ?? [])));
  if (day.date) {
    if (current.closed) actions.append(button(t('Reopen day'), () => editor(t('Reopen this day?'), t('Confirm reopening'), [
      el('p', t('Include open estimates in the forecast again. Recorded spending stays unchanged.'), 'wide'),
    ], () => persist(setDayClosed(trip, day.dayId, false)))));
    else actions.append(button(t('Close day'), () => editor(t('Close this day?'), t('Confirm closure'), [
      el('p', t('Recorded spending is ') + display(current.paidMinor) +
        t('. Close the day to release unused estimates. Unpaid commitments stay due, and you can record later corrections.'), 'wide'),
    ], () => persist(setDayClosed(trip, day.dayId, true)))));
  }
  if (options.onExport) actions.append(button(t('Export forecast'), options.onExport, 'quiet'));
  panel.append(actions);
  return panel;
}
