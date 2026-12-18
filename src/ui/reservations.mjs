import { calendarDate, t } from '../i18n/language.mjs';
import { site } from './site.mjs';
import {
  recordRefund, removeReservation, reservationConflict, reservationPayment, saveReservation,
} from '../domain/reservations.mjs';
import { importBookings } from './import-reservations.mjs';
import { pasteConfirmation, paymentPicker, providerTools, reminderControls } from './provider-review.mjs';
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
  const picker = select(t('Activity'), 'visit', visits.map(v => [v.visitId, v.name]));
  const zone = field(t('Time zone'), 'zone', current?.timeZone ?? visit.timeZone, { required: true });
  zone.lastChild.setAttribute('list', 'zones');
  const amount = (label, name, value, required = false) =>
    field(label, name, decimal(value, currency), { inputMode: 'decimal', required });
  const payments = paymentPicker(trip, current);
  const consent = choice(t('I verified this status with the provider'), 'verified');
  consent.lastChild.required = true;
  const fields = [
    current ? el('strong', visit.name, 'wide') : picker,
    select(t('Provider status'), 'status', [['confirmed', t('Confirmed')], ['canceled', t('Canceled')]], current?.status),
    field(t('Confirmed date'), 'date', current?.date ?? day.date, { type: 'date', required: true }),
    field(t('Confirmed time'), 'time', current?.time ?? visit.time, { type: 'time', required: true }),
    zone, field(t('Cancellation deadline'), 'deadline', current?.deadline, { type: 'datetime-local' }),
    field(t('Provider confirmation'), 'reference', current?.providerReference, { maxLength: 200, autocomplete: 'off' }),
    el('small', t('The confirmation stays ') + site.privateLocation + t(' and is omitted from backups. Enter times in the provider’s local time zone.'), 'wide'),
    el('strong', t('Attendees'), 'wide'),
    ...trip.participants.map(({ id, name }, i) => choice(name || t('Traveler ') + (i + 1), 'person-' + id,
      current ? current.attendeeIds.includes(id) : true)),
    el('strong', t('Costs · ') + currency, 'wide'),
    amount(t('Total cost'), 'total', current?.amountMinor ?? visit.estimateMinor, true),
    amount(t('Deposit'), 'deposit', current?.depositMinor),
    amount(t('Potential penalty'), 'penalty', current?.penaltyMinor),
    amount(t('Actual cancellation fee'), 'fee', current?.feeMinor),
    el('small', t('The deposit is part of the total. Record payments in Expenses. A potential penalty does not change the forecast.'), 'wide'),
    payments.panel, consent,
  ];
  const form = editor(current ? t('Edit reservation') : t('Add reservation'), t('Save reservation'), fields, data => {
    const read = text => text?.trim() ? parseAmount(text, currency) : 0;
    const dateDay = trip.days.find(d => d.date === data.date);
    const values = {
      ...current, dayId: dateDay?.dayId ?? current?.dayId ?? day.dayId, visitId: current?.visitId ?? data.visit,
      date: data.date, time: data.time, timeZone: data.zone.trim(), deadline: data.deadline,
      status: data.status, providerReference: data.reference.trim(),
      amountMinor: read(data.total), depositMinor: read(data.deposit),
      penaltyMinor: read(data.penalty), feeMinor: read(data.fee),
      attendeeIds: trip.participants.filter(p => data['person-' + p.id]).map(p => p.id),
      paymentIds: payments.read(data),
    };
    return save(saveReservation(trip, values));
  });

  picker.onchange = () => {
    const target = visits.find(v => v.visitId === picker.lastChild.value);
    form.elements.time.value = target.time ?? '';
    form.elements.zone.value = target.timeZone;
    form.elements.total.value = decimal(target.estimateMinor, currency);
    payments.selectVisit(target.visitId);
  };
  form.elements.status.onchange = () => {
    form.elements.fee.disabled = form.elements.status.value !== 'canceled';
    consent.lastChild.checked = false;
  };
  form.oninput = event => {
    if (event.target !== consent.lastChild) consent.lastChild.checked = false;
  };
  form.elements.status.onchange();
  payments.selectVisit(visit.visitId);
}

function refundForm(trip, record, payments, save) {
  const choices = payments.map(e => [e.expenseId, [e.description, calendarDate(e.date), money(e.amountMinor, trip.currency)].join(' · ')]);
  const refundId = crypto.randomUUID();
  editor(t('Record refund'), t('Save refund'), [
    el('p', t('Only enter a refund already received. This does not request money from the provider.'), 'wide'),
    select(t('Original payment'), 'payment', choices),
    field(t('Refund date'), 'date', '', { type: 'date', required: true }),
    field(t('Refund amount'), 'amount', '', { inputMode: 'decimal', required: true }),
  ], data => save(recordRefund(trip, record.reservationId, {
    refundId, date: data.date, amountMinor: parseAmount(data.amount, trip.currency), expenseId: data.payment,
  })));
}

export function editReservation(trip, record, save) {
  const bookedDay = trip.days.find(day => day.visits.some(visit => visit.visitId === record.visitId))
    ?? trip.days.find(day => day.dayId === record.dayId);
  reservationForm(trip, bookedDay, [], save, record);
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
  details.id = 'trip-bookings';
  details.append(el('summary', t('Reservations')),
    el('small', t('Manual records only. No action here books, changes or cancels anything with a provider.')));
  const open = day.visits.filter(v => !records.some(r => r.visitId === v.visitId));
  if (!trip.currency) details.append(el('p', t('Set the trip currency before adding a reservation.')));
  else if (open.length) {
    const actions = el('div', null, 'actions tools');
    actions.append(button(t('Add reservation'), () => reservationForm(trip, day, open, persist)),
      button(t('Paste confirmation'), () => pasteConfirmation(trip, day, open, persist)));
    details.append(actions);
  }
  else if (!records.length) details.append(el('p', t('Choose a day with an activity to link a reservation.')));

  if (trip.currency && scheduled.length) {
    details.append(button(t('Import reservations'), () => importBookings(trip, persist)));
  }
  reminderControls(trip, details, persist);
  const price = n => money(n, trip.currency);
  for (const record of records) {
    const visit = all.find(v => v.visitId === record.visitId);
    const conflict = reservationConflict(trip, record);
    if (conflict) panel.append(el('p', visit.name + ' · ' + t(conflict), 'error'));
    const payment = reservationPayment(trip, record);
    const status = record.status === 'confirmed' ? t('Confirmed') : t('Canceled');
    details.append(el('h3', visit.name + ' · ' + status),
      el('small', [calendarDate(record.date), record.time, record.timeZone, record.attendeeIds.length + t(' attending')].join(' · ')),
      el('small', t('Total ') + price(record.amountMinor) + t(' · Deposit ') + price(record.depositMinor)),
      el('p', [t(payment.status), t('Paid ') + price(payment.paidMinor), t('Refunds ') + price(payment.refundedMinor),
        t('Due ') + price(payment.dueMinor)].join(' · ')));
    if (record.deadline) details.append(el('small', t('Cancellation deadline · ') + calendarDate(record.deadline).replace('T', ' ') + ' ' + record.timeZone));
    details.append(el('small', record.status === 'confirmed' ? t('Potential penalty · ') + price(record.penaltyMinor)
      : t('Cancellation fee · ') + price(record.feeMinor)));
    for (const refund of record.refunds) details.append(el('small', t('Refund · ') + calendarDate(refund.date) + ' · ' + price(refund.amountMinor)));
    const tools = el('div', null, 'actions tools');
    tools.append(button(t('Edit reservation'), () => editReservation(trip, record, persist)));
    if (payment.netMinor > 0) tools.append(button(t('Record refund'), () => refundForm(trip, record, payment.payments, persist)));
    if (!record.refunds.length) tools.append(button(t('Remove reservation'), () => editor(t('Remove local record?'), t('Confirm removal'), [
      el('p', t('This removes the local record and restores the activity estimate. Existing payments stay recorded. A provider booking remains active until you cancel it directly.'), 'wide'),
    ], () => persist(removeReservation(trip, record.reservationId))), 'quiet danger'));
    providerTools(trip, record, tools, persist);
    details.append(tools);
  }
  panel.append(details);
  return panel;
}
