import { calendarDate, feedback, t } from './i18n/language.mjs';
import { modes } from './transport.mjs';

const keys = ['time', 'durationMinutes', 'timeZone', 'location', 'city', 'mode'];

function schedule(dayId, visit) {
  const values = Object.fromEntries(keys.map(key => [key, String(visit[key] ?? '')]));
  return { ...values, dayId };
}

export function scheduleDraft(dayId, visit) {
  const original = schedule(dayId, visit);
  return { type: 'reschedule', title: () => t('Edit schedule {0}', visit.name), visitId: visit.visitId, original, ...original };
}

export function travelDetails(visit) {
  const known = modes.find(item => item.id === visit.mode);
  const mode = known ? t(known.label) : visit.mode;
  return [visit.timeZone, visit.durationMinutes && t('{0} min', visit.durationMinutes), visit.city, mode]
    .filter(Boolean).join(' · ');
}

function dayLabel(day) {
  return [t('Day {0}', day.offset + 1), calendarDate(day.date)].filter(Boolean).join(' · ');
}

// Compare the value that would actually be sent. A trailing space or
// a leading zero in the duration must not win over a newer saved value.
function fieldValue(key, raw) {
  const value = String(raw ?? '').trim();
  return key === 'durationMinutes' ? (value ? Number(value) : null) : value;
}

function changed(draft, key) {
  return fieldValue(key, draft[key]) !== fieldValue(key, draft.original[key]);
}

function changes(draft) {
  const patch = {};
  for (const key of keys) {
    if (changed(draft, key)) patch[key] = fieldValue(key, draft[key]);
  }
  return patch;
}

function describe(trip, fields) {
  const day = trip.days.find(item => item.dayId === fields.dayId);
  return [day ? dayLabel(day) : t('Day unavailable'), fields.time, fields.location, travelDetails(fields)]
    .filter(Boolean).join(' · ');
}

export function renderSchedule(panel, {
  state, draft, client, el, input, command, stale, waiting, refresh, cancel, rebase, reportDraftError, showDraftError,
}) {
  const { trip } = state;
  const source = trip.days.find(day => day.visits.some(visit => visit.visitId === draft.visitId));
  const visit = source?.visits.find(item => item.visitId === draft.visitId);
  const days = trip.days.filter(day => day.scheduleEditable !== false);
  const controls = el('div', null, 'line');
  const notice = text => panel.append(el('p', feedback(text), 'notice'));
  const button = (key, label, run) => {
    const submit = command(key, t(label), run);
    submit.className = 'primary';
    controls.append(submit);
    return submit;
  };
  const online = state.phase === 'confirmed';
  if (!visit || visit.fixed || trip.visitFacts.some(record => record.visitId === draft.visitId)) {
    notice('This activity is no longer editable. Cancel and check the latest itinerary.');
  } else if (source.scheduleEditable === false || trip.days.some(day => day.dayId === draft.dayId && day.scheduleEditable === false)) {
    notice('Schedule changes are unavailable on this day.');
  } else if (stale) {
    notice('The saved schedule changed. Compare before reviewing again.');
    const latest = schedule(source.dayId, visit);
    panel.append(el('h3', t('Saved schedule')), el('p', describe(trip, latest)),
      el('h3', t('Your draft')), el('p', describe(trip, draft)));
    button('compare-latest', 'Compare with latest', () => {
      // Rebase only the edited fields. Always require another server review.
      for (const key of Object.keys(latest)) {
        if (!changed(draft, key)) draft[key] = latest[key];
      }
      if (!days.some(day => day.dayId === draft.dayId)) draft.dayId = '';
      draft.title = () => t('Edit schedule {0}', visit.name);
      draft.original = latest;
      draft.review = null;
      draft.accepted = false;
      rebase();
    }).disabled = !online;
  } else if (draft.review) {
    const { operation, blockers, warnings } = draft.review;
    panel.append(el('h3', t('Saved schedule')), el('p', describe(trip, draft.original)),
      el('h3', t('Proposed schedule')), el('p', describe(trip, draft)));
    for (const message of [...blockers, ...warnings]) notice(message);
    if (!blockers.length && operation) {
      const submit = button('schedule-save', 'Save schedule', () => {
        // apply synchronously replaces this button with the pending view.
        // Keep focus until then and ignore a second click on the old node.
        if (submit.disabled || !submit.isConnected) return;
        void client.apply({ ...operation, confirmed: true }, draft.base);
      });
      submit.disabled = !online || (warnings.length > 0 && !draft.accepted);
      if (warnings.length) {
        const label = el('label', null, 'schedule-confirm');
        const consent = el('input');
        consent.type = 'checkbox';
        consent.id = 'schedule-consent';
        consent.checked = Boolean(draft.accepted);
        consent.onchange = () => {
          draft.accepted = consent.checked;
          submit.disabled = !online || !draft.accepted;
        };
        label.append(consent, el('span', t('I reviewed the scheduling warnings.')));
        panel.append(label);
      }
    }
    controls.append(command('schedule-details', t('Edit details'), () => {
      draft.review = null;
      draft.accepted = false;
      refresh();
    }));
  } else {
    const picker = input(t('Trip day'), 'dayId', 'select', days.map(day => [day.dayId, dayLabel(day)]));
    picker.required = true;
    if (!draft.dayId) {
      picker.add(Object.assign(new Option(t('Choose a day from this trip.'), ''), { disabled: true }), 0);
      picker.value = '';
    }
    input(t('Local time'), 'time', 'time');
    const duration = input(t('Duration in minutes'), 'durationMinutes', 'number');
    Object.assign(duration, { min: 1, max: 1440, step: 1 });
    input(t('Time zone'), 'timeZone').maxLength = 100;
    input(t('Destination'), 'location').maxLength = 300;
    input(t('City'), 'city').maxLength = 150;
    const transport = [['', t('Choose travel mode')], ...modes.map(item => [item.id, t(item.label)])];
    // Keep a legacy label intact unless a supported replacement is chosen.
    if (!transport.some(([id]) => id === draft.original.mode)) {
      transport.push([draft.original.mode, draft.original.mode]);
    }
    input(t('Transport'), 'mode', 'select', transport);
    button('schedule-review', 'Review schedule', async () => {
      if (draft.loading || !picker.reportValidity() || !duration.reportValidity()) return;
      const patch = changes(draft);
      if (draft.dayId === draft.original.dayId && Object.keys(patch).length === 0) {
        reportDraftError(draft, 'Change a schedule detail before reviewing.');
        return refresh();
      }
      draft.loading = true;
      draft.accepted = false;
      draft.error = '';
      refresh();
      try {
        draft.review = await client.reviewSchedule({
          base: draft.base, visitId: draft.visitId, dayId: draft.dayId, changes: patch,
        });
      } catch (error) {
        if (error.status === 409) draft.conflict = true;
        else reportDraftError(draft, error.status === 422 ? 'Check your details or ask the owner about protected stops.'
          : 'Could not review the schedule. Reconnect and try again.');
      } finally {
        draft.loading = false;
        refresh();
      }
    }).disabled = !online;
  }
  if (draft.error) showDraftError();
  if (!online && !waiting) notice('Reconnect to review or save this schedule.');
  controls.append(command('cancel', t('Cancel draft'), cancel));
  panel.append(controls);
  if (waiting) for (const control of panel.querySelectorAll('input,select,button')) control.disabled = true;
}
