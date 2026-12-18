import { modes } from './transport.mjs';

const keys = ['time', 'durationMinutes', 'timeZone', 'location', 'city', 'mode'];

function schedule(dayId, visit) {
  const values = Object.fromEntries(keys.map(key => [key, String(visit[key] ?? '')]));
  return { ...values, dayId };
}

export function scheduleDraft(dayId, visit) {
  const original = schedule(dayId, visit);
  return { type: 'reschedule', title: 'Edit schedule ' + visit.name, visitId: visit.visitId, original, ...original };
}

export function travelDetails(visit) {
  const mode = modes.find(item => item.id === visit.mode)?.label ?? visit.mode;
  return [visit.timeZone, visit.durationMinutes && visit.durationMinutes + ' min', visit.city, mode]
    .filter(Boolean).join(' · ');
}

function dayLabel(day) {
  return ['Day ' + (day.offset + 1), day.date].filter(Boolean).join(' · ');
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
  return [day ? dayLabel(day) : 'Day unavailable', fields.time, fields.location, travelDetails(fields)]
    .filter(Boolean).join(' · ');
}

export function renderSchedule(panel, {
  state, draft, client, el, input, action, stale, waiting, refresh, cancel, rebase,
}) {
  const { trip } = state;
  const source = trip.days.find(day => day.visits.some(visit => visit.visitId === draft.visitId));
  const visit = source?.visits.find(item => item.visitId === draft.visitId);
  const controls = el('div', null, 'line');
  const notice = text => panel.append(el('p', text, 'notice'));
  const button = (label, run) => {
    const submit = action(label, run);
    submit.className = 'primary';
    controls.append(submit);
    return submit;
  };
  const online = state.phase === 'confirmed';
  if (!visit || visit.fixed || trip.visitFacts.some(record => record.visitId === draft.visitId)) {
    notice('This activity is no longer editable. Cancel and check the latest itinerary.');
  } else if (stale) {
    notice('The saved schedule changed. Compare before reviewing again.');
    const latest = schedule(source.dayId, visit);
    panel.append(el('h3', 'Saved schedule'), el('p', describe(trip, latest)),
      el('h3', 'Your draft'), el('p', describe(trip, draft)));
    button('Compare with latest', () => {
      // Rebase only the edited fields. Always require another server review.
      for (const key of Object.keys(latest)) {
        if (!changed(draft, key)) draft[key] = latest[key];
      }
      if (!trip.days.some(day => day.dayId === draft.dayId)) draft.dayId = source.dayId;
      draft.title = 'Edit schedule ' + visit.name;
      draft.original = latest;
      draft.review = null;
      rebase();
    }).disabled = !online;
  } else if (draft.review) {
    const { operation, blockers, warnings } = draft.review;
    panel.append(el('h3', 'Saved schedule'), el('p', describe(trip, draft.original)),
      el('h3', 'Proposed schedule'), el('p', describe(trip, draft)));
    for (const message of [...blockers, ...warnings]) notice(message);
    if (!blockers.length && operation) {
      const submit = button('Save schedule', () => {
        submit.disabled = true;
        void client.apply({ ...operation, confirmed: true }, draft.base);
      });
      submit.disabled = !online || warnings.length > 0;
      if (warnings.length) {
        const label = el('label', null, 'schedule-confirm');
        const consent = el('input');
        consent.type = 'checkbox';
        consent.onchange = () => { submit.disabled = !online || !consent.checked; };
        label.append(consent, el('span', 'I reviewed the scheduling warnings.'));
        panel.append(label);
      }
    }
    controls.append(action('Edit details', () => { draft.review = null; refresh(); }));
  } else {
    input('Trip day', 'dayId', 'select', trip.days.map(day => [day.dayId, dayLabel(day)]));
    input('Local time', 'time', 'time');
    const duration = input('Duration in minutes', 'durationMinutes', 'number');
    Object.assign(duration, { min: 1, max: 1440, step: 1 });
    input('Time zone', 'timeZone').maxLength = 100;
    input('Destination', 'location').maxLength = 300;
    input('City', 'city').maxLength = 150;
    const transport = [['', 'Choose travel mode'], ...modes.map(item => [item.id, item.label])];
    // Keep a legacy label intact unless a supported replacement is chosen.
    if (!transport.some(([id]) => id === draft.original.mode)) {
      transport.push([draft.original.mode, draft.original.mode]);
    }
    input('Transport', 'mode', 'select', transport);
    button('Review schedule', async () => {
      if (draft.loading || !duration.reportValidity()) return;
      const patch = changes(draft);
      if (draft.dayId === draft.original.dayId && Object.keys(patch).length === 0) {
        draft.error = 'Change a schedule detail before reviewing.';
        return refresh();
      }
      draft.loading = true;
      draft.error = '';
      refresh();
      try {
        draft.review = await client.reviewSchedule({
          base: draft.base, visitId: draft.visitId, dayId: draft.dayId, changes: patch,
        });
      } catch (error) {
        if (error.status === 409) draft.conflict = true;
        else draft.error = error.status === 422 ? 'Check your details or ask the owner about protected stops.'
          : 'Could not review the schedule. Reconnect and try again.';
      } finally {
        draft.loading = false;
        refresh();
      }
    }).disabled = !online;
  }
  if (draft.error) notice(draft.error);
  if (!online && !waiting) notice('Reconnect to review or save this schedule.');
  controls.append(action('Cancel draft', cancel));
  panel.append(controls);
  if (waiting) for (const control of panel.querySelectorAll('input,select,button')) control.disabled = true;
}
