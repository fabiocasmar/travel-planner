import {
  recordRefund, removeReservation, reservationConflict, reservationPayment, saveReservation,
} from '../domain/reservations.mjs';
import { pasteConfirmation, providerTools, reminderControls } from './provider-review.mjs';
import { paymentTargets } from '../domain/forecast.mjs';
import { parseAmount } from '../domain/trips.mjs';
import { button, decimal, editor, el, field, money, select } from './controls.mjs';

function choice(label, name, checked = false) {
  const row = field(label, name, 'yes', { type: 'checkbox', checked });
  row.className = 'choice wide';
  return row;
}

function reservationForm(trip, day, choices, save, current) {
  const { currency } = trip;
  const visits = current ? [...day.visits, ...(trip.pendingVisits ?? [])].filter(v => v.visitId === current.visitId) : choices;
  const visit = visits[0];
  const picker = select('Activity', 'visit', visits.map(v => [v.visitId, v.name]));
  const zone = field('Time zone', 'zone', current?.timeZone ?? visit.timeZone, { required: true });
  zone.lastChild.setAttribute('list', 'zones');
  const amount = (label, name, value, required = false) =>
    field(label, name, decimal(value, currency), { inputMode: 'decimal', required });
  const payments = el('div', null, 'wide');
  const consent = choice('I verified this status with the provider', 'verified');
  consent.lastChild.required = true;
  const fields = [
    current ? el('strong', visit.name, 'wide') : picker,
    select('Provider status', 'status', [['confirmed', 'Confirmed'], ['canceled', 'Canceled']], current?.status),
    field('Confirmed date', 'date', current?.date ?? day.date, { type: 'date', required: true }),
    field('Confirmed time', 'time', current?.time ?? visit.time, { type: 'time', required: true }),
    zone, field('Cancellation deadline', 'deadline', current?.deadline, { type: 'datetime-local' }),
    field('Provider confirmation', 'reference', current?.providerReference, { maxLength: 200, autocomplete: 'off' }),
    el('small', 'The confirmation stays in this browser and is omitted from backups. Enter times in the provider’s local time zone.', 'wide'),
    el('strong', 'Attendees', 'wide'),
    ...trip.participants.map(({ id, name }, i) => choice(name || 'Traveler ' + (i + 1), 'person-' + id,
      current ? current.attendeeIds.includes(id) : true)),
    el('strong', 'Costs · ' + currency, 'wide'),
    amount('Total cost', 'total', current?.amountMinor ?? visit.estimateMinor, true),
    amount('Deposit', 'deposit', current?.depositMinor),
    amount('Potential penalty', 'penalty', current?.penaltyMinor),
    amount('Actual cancellation fee', 'fee', current?.feeMinor),
    el('small', 'The deposit is part of the total. Record payments in Expenses. A potential penalty does not change the forecast.', 'wide'),
    payments, consent,
  ];
  const form = editor(current ? 'Edit reservation' : 'Add reservation', 'Save reservation', fields, data => {
    const read = text => text?.trim() ? parseAmount(text, currency) : 0;
    const dateDay = trip.days.find(d => d.date === data.date);
    const values = {
      ...current, dayId: dateDay?.dayId ?? current?.dayId ?? day.dayId, visitId: current?.visitId ?? data.visit,
      date: data.date, time: data.time, timeZone: data.zone.trim(), deadline: data.deadline,
      status: data.status, providerReference: data.reference.trim(),
      amountMinor: read(data.total), depositMinor: read(data.deposit),
      penaltyMinor: read(data.penalty), feeMinor: read(data.fee),
      attendeeIds: trip.participants.filter(p => data['person-' + p.id]).map(p => p.id),
      paymentIds: trip.expenses.filter(e => data['payment-' + e.expenseId]).map(e => e.expenseId),
    };
    return save(saveReservation(trip, values));
  });

  const targets = paymentTargets(trip);
  function updatePayments(target) {
    payments.replaceChildren(el('strong', 'Existing payments'));
    for (const e of trip.expenses) {
      const linked = targets.get(e.expenseId);
      if (linked && linked !== target.visitId) continue;
      const detail = [e.description, e.date, money(e.amountMinor, currency)].join(' · ');
      if (linked && !current?.paymentIds.includes(e.expenseId)) {
        payments.append(el('small', 'Already linked · ' + detail));
      } else {
        payments.append(choice(detail, 'payment-' + e.expenseId, !!linked));
      }
    }
    if (payments.children.length === 1) payments.append(el('small', 'No payments available to link.'));
  }
  picker.onchange = () => {
    const target = visits.find(v => v.visitId === picker.lastChild.value);
    form.elements.time.value = target.time ?? '';
    form.elements.zone.value = target.timeZone;
    form.elements.total.value = decimal(target.estimateMinor, currency);
    updatePayments(target);
  };
  form.elements.status.onchange = () => {
    form.elements.fee.disabled = form.elements.status.value !== 'canceled';
    consent.lastChild.checked = false;
  };
  form.oninput = event => {
    if (event.target !== consent.lastChild) consent.lastChild.checked = false;
  };
  form.elements.status.onchange();
  updatePayments(visit);
}

function refundForm(trip, record, payments, save) {
  const choices = payments.map(e => [e.expenseId, [e.description, e.date, money(e.amountMinor, trip.currency)].join(' · ')]);
  const refundId = crypto.randomUUID();
  editor('Record refund', 'Save refund', [
    el('p', 'Only enter a refund already received. This does not request money from the provider.', 'wide'),
    select('Original payment', 'payment', choices),
    field('Refund date', 'date', '', { type: 'date', required: true }),
    field('Refund amount', 'amount', '', { inputMode: 'decimal', required: true }),
  ], data => save(recordRefund(trip, record.reservationId, {
    refundId, date: data.date, amountMinor: parseAmount(data.amount, trip.currency), expenseId: data.payment,
  })));
}

export function renderReservations(trip, day, save) {
  const panel = el('section', null, 'panel');
  const records = trip.reservations ?? [];
  const scheduled = trip.days.flatMap(d => d.visits);
  const all = [...scheduled, ...(trip.pendingVisits ?? [])];
  if (!day?.date || (!all.length && !records.length)) {
    panel.hidden = true;
    return panel;
  }
  const persist = next => save(next, day.offset);
  const details = el('details');
  details.append(el('summary', 'Reservations'),
    el('small', 'Manual records only. No action here books, changes or cancels anything with a provider.'));
  const open = day.visits.filter(v => !records.some(r => r.visitId === v.visitId));
  if (!trip.currency) details.append(el('p', 'Set the trip currency before adding a reservation.'));
  else if (open.length) {
    const actions = el('div', null, 'actions tools');
    actions.append(button('Add reservation', () => reservationForm(trip, day, open, persist)),
      button('Paste confirmation', () => pasteConfirmation(trip, day, open, persist)));
    details.append(actions);
  }
  else if (!records.length) details.append(el('p', 'Choose a day with an activity to link a reservation.'));

  reminderControls(trip, details, persist);
  const price = n => money(n, trip.currency);
  for (const record of records) {
    const visit = all.find(v => v.visitId === record.visitId);
    const conflict = reservationConflict(trip, record);
    if (conflict) panel.append(el('p', visit.name + ' · ' + conflict, 'error'));
    const payment = reservationPayment(trip, record);
    const status = record.status === 'confirmed' ? 'Confirmed' : 'Canceled';
    details.append(el('h3', visit.name + ' · ' + status),
      el('small', [record.date, record.time, record.timeZone, record.attendeeIds.length + ' attending'].join(' · ')),
      el('small', 'Total ' + price(record.amountMinor) + ' · Deposit ' + price(record.depositMinor)),
      el('p', [payment.status, 'Paid ' + price(payment.paidMinor), 'Refunds ' + price(payment.refundedMinor),
        'Due ' + price(payment.dueMinor)].join(' · ')));
    if (record.deadline) details.append(el('small', 'Cancellation deadline · ' + record.deadline.replace('T', ' ') + ' ' + record.timeZone));
    details.append(el('small', record.status === 'confirmed' ? 'Potential penalty · ' + price(record.penaltyMinor)
      : 'Cancellation fee · ' + price(record.feeMinor)));
    for (const refund of record.refunds) details.append(el('small', 'Refund · ' + refund.date + ' · ' + price(refund.amountMinor)));
    const tools = el('div', null, 'actions tools');
    const bookedDay = trip.days.find(d => d.visits.includes(visit)) ?? trip.days.find(d => d.dayId === record.dayId);
    tools.append(button('Edit reservation', () => reservationForm(trip, bookedDay, [], persist, record)));
    if (payment.netMinor > 0) tools.append(button('Record refund', () => refundForm(trip, record, payment.payments, persist)));
    if (!record.refunds.length) tools.append(button('Remove reservation', () => editor('Remove local record?', 'Confirm removal', [
      el('p', 'This removes the local record and restores the activity estimate. Existing payments stay recorded. A provider booking remains active until you cancel it directly.', 'wide'),
    ], () => persist(removeReservation(trip, record.reservationId))), 'quiet danger'));
    providerTools(trip, record, tools, persist);
    details.append(tools);
  }
  panel.append(details);
  return panel;
}
