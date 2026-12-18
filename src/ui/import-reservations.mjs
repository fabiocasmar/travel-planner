import { bookingFileLimit, readBookingFile, reviewBookings } from '../domain/import-reservations.mjs';
import { calendarDate, decimalText, feedback, t } from '../i18n/language.mjs';
import { button, editor, el, field, money, readFields, select } from './controls.mjs';
import { paymentPicker } from './provider-review.mjs';

function choice(label, name, checked = false) {
  const control = field(label, name, 'yes', { type: 'checkbox', checked });
  control.className = 'wide choice';
  return control;
}

export function importBookings(trip, save) {
  const opener = document.activeElement;
  const label = el('label', t('Booking file'), 'wide');
  const input = el('input');
  Object.assign(input, { type: 'file', accept: '.txt,.ics', required: true });
  label.append(input);
  const form = editor(t('Import reservations'), t('Read file'), [
    el('p', t('Review up to 20 confirmed bookings locally. The original file stays on this device.'), 'wide'),
    label,
    el('small', t('Choose a UTF-8 .txt or .ics file up to 64 KiB. Use dated activities and explicit time zones.'), 'wide'),
    el('small', t('For text, use Activity, Date (YYYY-MM-DD), Time (HH:MM), Time zone, Currency, Total, Deposit, Penalty and Cancel by. Separate entries with --- on its own line.'), 'wide'),
  ], async () => {
    const file = input.files?.[0];
    if (!file?.size || file.size > bookingFileLimit) throw new TypeError('Choose a nonempty file of up to 64 KiB.');
    input.disabled = true;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const rows = readBookingFile(trip, file.name, bytes);
      if (form.closest('dialog')?.open) selectionForm(trip, rows, save, opener, /\.ics$/i.test(file.name));
    } finally {
      input.value = '';
      input.disabled = false;
    }
  });
  form.closest('dialog').addEventListener('close', () => { input.value = ''; });
}

function entry(trip, row, index) {
  const prefix = 'entry-' + index + '-';
  const group = el('div', null, 'wide comparison');
  const include = choice(t('Include entry {0}', index + 1), prefix + 'selected');
  group.append(include);
  if (row.label) group.append(el('strong', row.label));
  const timing = el('div');
  timing.setAttribute('aria-live', 'polite');
  group.append(timing);
  const when = value => [calendarDate(value.date), value.time, value.timeZone].join(' · ');
  function showTime(value) {
    timing.replaceChildren(el('p', when(value)),
      el('p', value.deadline ? t('Cancel by ') + calendarDate(value.deadline).replace('T', ' ')
        + ' ' + value.timeZone : t('No cancellation deadline supplied.')));
  }
  showTime(row);
  const options = new Map(row.choices.map(slot => [slot.visitId, slot]));
  const reserved = new Set(trip.reservations?.map(r => r.visitId));
  const available = trip.days.flatMap(day => day.visits.filter(visit =>
    options.has(visit.visitId) && !reserved.has(visit.visitId)));
  if (row.duplicate || !available.length) {
    include.lastChild.disabled = true;
    group.append(el('p', row.duplicate ? t('Already reserved or repeated in this file.')
      : t('No available activity on this date.'), 'notice'));
    return { group, read: () => null };
  }

  const inputs = el('fieldset', null, 'fields');
  inputs.disabled = true;
  const names = new Map();
  for (const { name } of available) names.set(name, (names.get(name) ?? 0) + 1);
  const labels = available.map((visit, index) => {
    const slot = options.get(visit.visitId);
    const detail = available.length > 1 ? ' · ' + when({ ...slot, time: visit.time || slot.time }) : '';
    const number = names.get(visit.name) > 1 ? (index + 1) + ' · ' : '';
    return [visit.visitId, number + visit.name + detail];
  });
  const visit = select(t('Activity'), prefix + 'visit', [['', t('Choose an activity')], ...labels], row.visitId);
  visit.lastChild.required = true;
  const price = (label, name) => field(label, prefix + name, decimalText(row[name]),
    { inputMode: 'decimal', required: true, maxLength: 40 });
  const payments = paymentPicker(trip, undefined, prefix);
  inputs.append(el('legend', t('Costs · ') + trip.currency), visit, price(t('Total cost'), 'total'),
    price(t('Deposit'), 'deposit'), price(t('Potential penalty'), 'penalty'), el('strong', t('Attendees'), 'wide'),
    ...trip.participants.map((person, i) => choice(person.name || t('Traveler ') + (i + 1),
      prefix + person.id, row.attendeeIds.includes(person.id))), payments.panel);
  group.append(inputs);
  function refresh() {
    inputs.disabled = !include.lastChild.checked;
    showTime(options.get(visit.lastChild.value) ?? row);
    if (!inputs.disabled) payments.selectVisit(visit.lastChild.value);
  }
  include.lastChild.oninput = visit.lastChild.oninput = refresh;
  function read(values) {
    if (!values[prefix + 'selected']) return null;
    return { index, visitId: values[prefix + 'visit'],
      attendeeIds: trip.participants.filter(p => values[prefix + p.id]).map(p => p.id),
      total: values[prefix + 'total'], deposit: values[prefix + 'deposit'], penalty: values[prefix + 'penalty'],
      paymentIds: payments.read(values) };
  }
  return { group, read };
}

function selectionForm(trip, rows, save, opener, calendar) {
  const entries = rows.map((row, i) => entry(trip, row, i));
  const preview = el('div', null, 'wide comparison');
  preview.role = 'status';
  preview.tabIndex = -1;
  const verified = choice(t('I verified the date, time zone, attendees and charges with the provider'), 'verified');
  const check = verified.lastChild;
  check.required = true;
  const review = button(t('Review selection'), () => {
    clear();
    try {
      if (!form.reportValidity()) return;
      const choices = selected(readFields(form));
      const result = reviewBookings(trip, rows, choices);
      result.summaries.forEach((info, i) => {
        const choice = choices[i];
        const day = trip.days.find(day => day.date === info.date);
        const visit = day.visits.find(v => v.visitId === choice.visitId);
        const price = n => money(n, trip.currency);
        preview.append(el('strong', [visit.name, calendarDate(info.date), info.time, info.timeZone].join(' · ')),
          el('p', t('Attending · ') + info.attendees.join(', ')),
          el('p', t('Total ') + price(info.amountMinor) + t(' · Deposit ') + price(info.depositMinor)),
          el('p', t('Potential penalty ') + price(info.penaltyMinor)),
          el('p', t('Paid ') + price(info.paidMinor) + t(' · Due ') + price(info.dueMinor)));
        if (info.deadline) preview.append(el('p', t('Cancel by ') + calendarDate(info.deadline).replace('T', ' ') + ' ' + info.timeZone));
        if (info.warning) preview.append(el('p', t(info.warning), 'notice'));
      });
      reviewed = { result, signature: JSON.stringify(choices) };
      check.disabled = false;
    } catch (error) {
      preview.replaceChildren(el('p', feedback(error.message), 'error'));
    }
    preview.focus();
  });
  let reviewed;
  const canSubmit = () => Boolean(reviewed && check.checked);
  const selected = data => entries.map(row => row.read(data)).filter(Boolean);
  const form = editor(t('Review reservations'), t('Save selected reservations'), [
    el('p', t('Choose entries and check the linked activities and charges. No payment or provider action will occur.'), 'wide'),
    ...(calendar ? [el('p', t('Calendar times use this device’s time zone rules. Embedded offsets and rules are ignored. Verify each local time and deadline.'), 'wide notice')] : []),
    ...entries.map(item => item.group), review, preview, verified,
  ], async data => {
    if (!reviewed || JSON.stringify(selected(data)) !== reviewed.signature || !data.verified) {
      clear();
      throw new TypeError('Review your selection again.');
    }
    const grid = form.querySelector('.fields');
    grid.inert = true;
    try { await save(reviewed.result.approve(true)); }
    finally { grid.inert = false; }
  }, undefined, {
    canSubmit,
    // The file picker dialog is gone. A save also rebuilds the trip and
    // collapses Reservations, leaving its summary as the visible control.
    returnTo: () => opener.isConnected ? opener : document.querySelector('#trip-bookings summary'),
  });
  form.autocomplete = 'off';
  const submit = form.querySelector('button[type=submit]');
  function clear() {
    reviewed = undefined;
    check.checked = false;
    submit.disabled = check.disabled = true;
    preview.replaceChildren();
    form.querySelector(':scope > [role=alert]').hidden = true;
  }
  form.oninput = event => {
    if (event.target !== check) clear();
    else submit.disabled = !canSubmit();
  };
  clear();
}
