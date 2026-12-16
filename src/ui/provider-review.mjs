import {
  disableReservationReminders, planCancellation, readConfirmation, reviewConfirmation, setDeadlineReminder,
} from '../domain/provider-review.mjs';
import { button, editor, el, field, money, select } from './controls.mjs';

function toggle(label, name, checked = false) {
  const row = field(label, name, 'yes', { type: 'checkbox', checked });
  row.className = 'choice wide';
  return row;
}

function reviewForm(trip, day, visits, save, draft) {
  const consent = toggle('I verified the date, time zone, attendees and charges with the provider', 'verified');
  consent.lastChild.required = true;
  const reminder = toggle('Remind me about this deadline', 'remind');
  const summary = el('div', null, 'wide comparison');
  summary.setAttribute('aria-live', 'polite');
  const currency = trip.currency;
  const zone = field('Time zone', 'zone', draft.timeZone, { required: true, maxLength: 100 });
  zone.lastChild.setAttribute('list', 'zones');
  const price = (label, name) => field(label, name, draft[name], { inputMode: 'decimal', required: true, maxLength: 40 });
  const form = editor('Review confirmation', 'Save reservation', [
    el('small', 'Check these details against the provider’s confirmation. Only the reviewed fields will be saved. No payment or provider action will occur.', 'wide'),
    select('Activity', 'visit', visits.map(v => [v.visitId, v.name])),
    field('Confirmed date', 'date', draft.date, { type: 'date', required: true }),
    field('Confirmed time', 'time', draft.time, { type: 'time', required: true }), zone,
    field('Cancellation deadline', 'deadline', draft.deadline, { type: 'datetime-local' }),
    reminder, el('small', 'Optional reminders appear in this trip only. The first selected attendee is responsible.', 'wide'),
    el('strong', 'Attendees', 'wide'),
    ...trip.participants.map((person, i) => toggle(person.name || 'Traveler ' + (i + 1), 'person-' + person.id,
      draft.attendeeIds.includes(person.id))),
    el('strong', 'Charges · ' + currency, 'wide'),
    el('small', 'Fill in missing or ambiguous amounts in the trip currency. Enter zero only if verified. The deposit is included in the total.', 'wide'),
    price('Total cost', 'total'), price('Deposit', 'deposit'), price('Potential penalty', 'penalty'),
    summary, consent,
  ], data => save(review(data).approve(data.verified === 'yes')));
  form.autocomplete = 'off';
  function review(data) {
    return reviewConfirmation(trip, day.dayId, {
      visitId: data.visit, date: data.date, time: data.time, timeZone: data.zone.trim(), deadline: data.deadline,
      attendeeIds: trip.participants.filter(p => data['person-' + p.id]).map(p => p.id),
      total: data.total, deposit: data.deposit, penalty: data.penalty, remind: !!data.remind,
    });
  }
  const submit = form.querySelector('button[type=submit]');
  function refresh(event) {
    if (event?.target !== consent.lastChild) consent.lastChild.checked = false;
    reminder.lastChild.disabled = !form.elements.deadline.value;
    if (reminder.lastChild.disabled) reminder.lastChild.checked = false;
    submit.disabled = true;
    try {
      const result = review(Object.fromEntries(new FormData(form)));
      const formatted = value => money(value, currency);
      summary.replaceChildren(el('strong', [form.elements.visit.selectedOptions[0].text, result.date,
        result.time, result.timeZone].join(' · ')), el('p', 'Attending · ' + result.attendees.join(', ')),
      el('p', 'Total ' + formatted(result.amountMinor) + ' · Deposit ' + formatted(result.depositMinor)),
      el('p', 'Due ' + formatted(result.dueMinor) + ' · Potential penalty ' + formatted(result.penaltyMinor)));
      if (result.deadline) summary.append(el('p', 'Cancel by ' + result.deadline.replace('T', ' ') + ' ' + result.timeZone));
      if (result.warning) summary.append(el('p', result.warning, 'notice'));
      submit.disabled = !consent.lastChild.checked;
    } catch (error) {
      summary.replaceChildren(el('p', error.message));
    }
  }
  form.oninput = refresh;
  refresh();
}

export function pasteConfirmation(trip, day, visits, save) {
  const area = el('textarea');
  Object.assign(area, { rows: 8, maxLength: 16384, autocomplete: 'off', spellcheck: false, required: true });
  area.setAttribute('autocorrect', 'off');
  const label = el('label', 'Confirmation text', 'wide');
  label.append(area);
  const form = editor('Paste confirmation', 'Read details', [
    el('p', 'Paste only the relevant lines. Omit credentials, contact details and provider codes. The original text is discarded after reading or closing.', 'wide'),
    label,
    el('small', 'Use one label and value per line, separated by a colon. Dates use YYYY-MM-DD and times use HH:MM.', 'wide'),
    el('small', 'Labels include Date, Time, Time zone, Attendees (comma-separated), Total, Deposit, Potential penalty and Cancellation deadline. Include the currency code with each amount or use a Currency line.', 'wide'),
  ], () => {
    const draft = readConfirmation(trip, area.value);
    area.value = '';
    reviewForm(trip, day, visits, save, draft);
  });
  form.closest('dialog').addEventListener('close', () => { area.value = ''; });
}

function localAction(label, change, save) {
  const control = button(label, async () => {
    control.disabled = true;
    try {
      await save(change());
    } catch {
      control.disabled = false;
      const error = el('p', 'Not saved. Reopen this trip and check the latest reservation.', 'error');
      error.role = 'alert';
      control.after(error);
    }
  }, 'quiet');
  return control;
}

export function reminderControls(trip, details, save) {
  if (trip.checklist?.some(t => t.reservationId && t.remind)) {
    details.append(localAction('Turn off all reservation reminders', () => disableReservationReminders(trip), save));
  }
}

export function providerTools(trip, record, tools, save) {
  if (record.status !== 'confirmed') return;
  const id = record.reservationId;
  if (record.deadline) {
    const task = trip.checklist?.find(t => t.reservationId === id);
    const active = task?.remind && task.status === 'open';
    tools.append(localAction(active ? 'Turn off deadline reminder' : 'Enable deadline reminder',
      () => setDeadlineReminder(trip, id, !active), save));
  }
  if (record.cancellationPlanned) {
    tools.append(el('p', 'Cancellation planned locally. The reservation and its costs remain active. Contact the provider and verify the result before changing its status.', 'notice'),
      localAction('Clear cancellation intention', () => planCancellation(trip, id, false), save));
  } else {
    tools.append(button('Plan to cancel', () => editor('Plan to cancel?', 'Save cancellation intention', [
      el('p', 'This is a private note on this device. The reservation stays confirmed. You must contact the provider yourself.', 'wide'),
      el('p', 'Potential penalty · ' + money(record.penaltyMinor, trip.currency), 'wide'),
    ], () => save(planCancellation(trip, id, true))), 'quiet'));
  }
}
