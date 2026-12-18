import { calendarDate, decimalText, feedback, t } from '../i18n/language.mjs';
import { site } from './site.mjs';
import {
  disableReservationReminders, planCancellation, readConfirmation, reviewConfirmation, setDeadlineReminder,
} from '../domain/provider-review.mjs';
import { paymentTargets } from '../domain/forecast.mjs';
import { readFields, button, editor, el, field, money, select, tripAlert } from './controls.mjs';

function toggle(label, name, checked = false) {
  const row = field(label, name, 'yes', { type: 'checkbox', checked });
  row.className = 'choice wide';
  return row;
}

// The ledger assigns a deposit and its balance to the same item. Show both
// charges under one choice and preserve the original IDs when editing a link.
export function paymentPicker(trip, current, prefix = '') {
  const panel = el('div', null, 'wide');
  const targets = paymentTargets(trip);
  const balances = new Map(trip.expenses.filter(e => e.depositId).map(e => [e.depositId, e]));
  const describe = e => [e.description, calendarDate(e.date), money(e.amountMinor, trip.currency)].join(' · ');
  const choices = new Map();
  let activity;
  function selectVisit(visitId) {
    if (visitId === activity) return;
    activity = visitId;
    choices.clear();
    panel.replaceChildren(el('strong', t('Existing payments')));
    for (const entry of trip.expenses) {
      const linked = targets.get(entry.expenseId);
      if (entry.depositId || (linked && linked !== visitId)) continue;
      const balance = balances.get(entry.expenseId);
      const group = balance ? [entry, balance] : [entry];
      const detail = group.map(describe).join(' + ');
      const ids = group.map(e => e.expenseId);
      const existing = ids.filter(id => current?.paymentIds.includes(id));
      if (linked && !existing.length) {
        panel.append(el('small', t('Already linked · ') + detail));
      } else {
        const name = prefix + 'payment-' + entry.expenseId;
        choices.set(name, existing.length ? existing : ids);
        panel.append(toggle(detail, name, !!linked));
      }
    }
    if (panel.children.length === 1) panel.append(el('small', t('No payments available to link.')));
  }
  function read(data) {
    return [...choices].flatMap(([name, ids]) => data[name] === 'yes' ? ids : []);
  }
  return { panel, selectVisit, read };
}

function reviewForm(trip, day, visits, save, draft) {
  const consent = toggle(t('I verified the date, time zone, attendees and charges with the provider'), 'verified');
  consent.lastChild.required = true;
  const reminder = toggle(t('Remind me about this deadline'), 'remind');
  const summary = el('div', null, 'wide comparison');
  summary.setAttribute('aria-live', 'polite');
  const currency = trip.currency;
  const payments = paymentPicker(trip);
  const zone = field(t('Time zone'), 'zone', draft.timeZone, { required: true, maxLength: 100 });
  zone.lastChild.setAttribute('list', 'zones');
  const price = (label, name) => field(label, name, decimalText(draft[name]), { inputMode: 'decimal', required: true, maxLength: 40 });
  const form = editor(t('Review confirmation'), t('Save reservation'), [
    el('small', t('Check these details against the provider’s confirmation. Only the reviewed fields will be saved. No payment or provider action will occur.'), 'wide'),
    select(t('Activity'), 'visit', visits.map(v => [v.visitId, v.name])),
    field(t('Confirmed date'), 'date', draft.date, { type: 'date', required: true }),
    field(t('Confirmed time'), 'time', draft.time, { type: 'time', required: true }), zone,
    field(t('Cancellation deadline'), 'deadline', draft.deadline, { type: 'datetime-local' }),
    reminder, el('small', t('Optional reminders appear in this trip only. The first selected attendee is responsible.'), 'wide'),
    el('strong', t('Attendees'), 'wide'),
    ...trip.participants.map((person, i) => toggle(person.name || t('Traveler ') + (i + 1), 'person-' + person.id,
      draft.attendeeIds.includes(person.id))),
    el('strong', t('Charges · ') + currency, 'wide'),
    el('small', t('Fill in missing or ambiguous amounts in the trip currency. Enter zero only if verified. The deposit is included in the total.'), 'wide'),
    price(t('Total cost'), 'total'), price(t('Deposit'), 'deposit'), price(t('Potential penalty'), 'penalty'),
    payments.panel, summary, consent,
  ], data => save(review(data).approve(data.verified === 'yes')));
  form.autocomplete = 'off';
  function review(data) {
    return reviewConfirmation(trip, day.dayId, {
      visitId: data.visit, date: data.date, time: data.time, timeZone: data.zone.trim(), deadline: data.deadline,
      attendeeIds: trip.participants.filter(p => data['person-' + p.id]).map(p => p.id),
      paymentIds: payments.read(data),
      total: data.total, deposit: data.deposit, penalty: data.penalty, remind: !!data.remind,
    });
  }
  const submit = form.querySelector('button[type=submit]');
  function refresh(event) {
    if (event?.target !== consent.lastChild) consent.lastChild.checked = false;
    payments.selectVisit(form.elements.visit.value);
    reminder.lastChild.disabled = !form.elements.deadline.value;
    if (reminder.lastChild.disabled) reminder.lastChild.checked = false;
    submit.disabled = true;
    try {
      const result = review(readFields(form));
      const formatted = value => money(value, currency);
      summary.replaceChildren(el('strong', [form.elements.visit.selectedOptions[0].text, calendarDate(result.date),
        result.time, result.timeZone].join(' · ')), el('p', t('Attending · ') + result.attendees.join(', ')),
      el('p', t('Total ') + formatted(result.amountMinor) + t(' · Deposit ') + formatted(result.depositMinor)),
      el('p', t('Paid ') + formatted(result.paidMinor) + t(' · Due ') + formatted(result.dueMinor)),
      el('p', t('Potential penalty ') + formatted(result.penaltyMinor)));
      if (result.paidMinor > result.amountMinor) {
        summary.append(el('p', t('Linked payments exceed the total. Check the amounts and payment links.'), 'notice'));
      }
      if (result.deadline) summary.append(el('p', t('Cancel by ') + calendarDate(result.deadline).replace('T', ' ') + ' ' + result.timeZone));
      if (result.warning) summary.append(el('p', t(result.warning), 'notice'));
      submit.disabled = !consent.lastChild.checked;
    } catch (error) {
      summary.replaceChildren(el('p', feedback(error.message)));
    }
  }
  form.oninput = refresh;
  refresh();
}

export function pasteConfirmation(trip, day, visits, save) {
  const area = el('textarea');
  Object.assign(area, { rows: 8, maxLength: 16384, autocomplete: 'off', spellcheck: false, required: true });
  area.setAttribute('autocorrect', 'off');
  const label = el('label', t('Confirmation text'), 'wide');
  label.append(area);
  const form = editor(t('Paste confirmation'), t('Read details'), [
    el('p', t('Paste only the relevant lines. Omit credentials, contact details and provider codes. The original text is discarded after reading or closing.'), 'wide'),
    label,
    el('small', t('Use one label and value per line, separated by a colon. Dates use YYYY-MM-DD and times use HH:MM.'), 'wide'),
    el('small', t('Labels include Date, Time, Time zone, Attendees (comma-separated), Total, Deposit, Potential penalty and Cancellation deadline. Include the currency code with each amount or use a Currency line.'), 'wide'),
  ], () => {
    const draft = readConfirmation(trip, area.value);
    area.value = '';
    reviewForm(trip, day, visits, save, draft);
  });
  form.closest('dialog').addEventListener('close', () => { area.value = ''; });
}

function localAction(trip, key, label, change, save) {
  const error = tripAlert(trip, key);
  const control = button(label, () => error.run(async () => {
    try {
      await save(change());
    } catch {
      error.show(() => t('Not saved. Reopen this trip and check the latest reservation.'));
    }
  }), 'quiet');
  error.bindPending(busy => { control.disabled = busy; });
  const group = document.createDocumentFragment();
  group.append(control, error.node);
  return group;
}

export function reminderControls(trip, details, save) {
  if (trip.checklist?.some(t => t.reservationId && t.remind)) {
    details.append(localAction(trip, 'reminders', t('Turn off all reservation reminders'), () => disableReservationReminders(trip), save));
  }
}

export function providerTools(trip, record, tools, save) {
  if (record.status !== 'confirmed') return;
  const id = record.reservationId;
  if (record.deadline) {
    const task = trip.checklist?.find(t => t.reservationId === id);
    const active = task?.remind && task.status === 'open';
    tools.append(localAction(trip, 'deadline-' + id, active ? t('Turn off deadline reminder') : t('Enable deadline reminder'),
      () => setDeadlineReminder(trip, id, !active), save));
  }
  if (record.cancellationPlanned) {
    tools.append(el('p', site.cancellation + t(' The reservation and its costs remain active. Contact the provider and verify the result before changing its status.'), 'notice'),
      localAction(trip, 'cancel-' + id, t('Clear cancellation intention'), () => planCancellation(trip, id, false), save));
  } else {
    tools.append(button(t('Plan to cancel'), () => editor(t('Plan to cancel?'), t('Save cancellation intention'), [
      el('p', t('This note stays ') + site.privateLocation + t('. The reservation stays confirmed. You must contact the provider yourself.'), 'wide'),
      el('p', t('Potential penalty · ') + money(record.penaltyMinor, trip.currency), 'wide'),
    ], () => save(planCancellation(trip, id, true))), 'quiet'));
  }
}
