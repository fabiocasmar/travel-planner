import { calendarChoices, exportCalendar } from '../domain/calendar.mjs';
import { button, editor, el } from './controls.mjs';

const problems = {
  clock: 'This local time is missing or repeated. Edit the activity to choose a different time.',
  zone: 'Set a time zone for this activity or day.',
  range: 'Choose a date within the calendar range.',
};

function activityRow(event) {
  const row = el('label', null, 'choice');
  const input = el('input');
  input.type = 'checkbox';
  input.disabled = Boolean(event.problem);
  const details = el('span');
  const duration = event.time && event.durationMinutes ? event.durationMinutes + ' min' : '';
  details.append(el('strong', event.name), el('br'),
    [event.time || 'All day', event.zone, duration, event.location].filter(Boolean).join(' · '));
  if (event.problem) details.append(el('br'), el('small', problems[event.problem]));
  if (event.conflict) details.append(el('br'), el('small', 'The itinerary differs from the confirmed reservation. Check the schedule before exporting.'));
  row.append(input, details);
  return row;
}

function choose(trip) {
  const rows = el('div', null, 'wide');
  const inputs = new Map();
  let date, group;
  for (const event of calendarChoices(trip)) {
    if (event.date !== date) {
      date = event.date;
      group = el('div');
      group.setAttribute('role', 'group');
      group.setAttribute('aria-label', date);
      group.append(el('h3', date));
      rows.append(group);
    }
    const row = activityRow(event);
    group.append(row);
    if (!event.problem) inputs.set(event.visitId, row.querySelector('input'));
  }
  if (!rows.hasChildNodes()) {
    rows.append(el('p', trip.startDate ? 'Add an activity to the itinerary before exporting.' : 'Add dates to this idea before exporting.'));
  }
  const fields = [rows];
  if (inputs.size) {
    const tools = el('div', null, 'actions tools wide');
    const change = checked => { for (const input of inputs.values()) input.checked = checked; };
    tools.append(button('Select all', () => change(true), 'quiet'),
      button('Clear selection', () => change(false), 'quiet'));
    fields.unshift(
      el('p', 'Choose activities from the displayed itinerary. Review names, locations and times before sharing. Notes, payments and confirmation codes stay out of the file.', 'wide'),
      tools);
  }
  const form = editor('Export calendar', 'Download .ics', fields, async () => {
    const selected = [...inputs.keys()].filter(id => inputs.get(id).checked);
    if (!selected.length) throw new Error('Choose at least one activity.');
    if (!globalThis.crypto?.subtle) throw new Error('Open the planner over HTTPS or from the local file to export.');
    try {
      const text = await exportCalendar(trip, selected);
      const file = new Blob([text], { type: 'text/calendar;charset=utf-8' });
      const link = el('a');
      link.href = URL.createObjectURL(file);
      link.download = 'itinerary.ics';
      const url = link.href;
      link.hidden = true;
      document.body.append(link);
      try {
        link.click();
      } finally {
        link.remove();
        // WebKit may wait for the user to confirm the download.
        setTimeout(() => URL.revokeObjectURL(url), 60000);
      }
    } catch {
      throw new Error('Could not create the calendar file. Check the itinerary and try again.');
    }
  });
  if (!inputs.size) form.querySelector('button[type=submit]').disabled = true;
}

export function calendarButton(trip) {
  return button('Export calendar', () => choose(trip), 'quiet');
}
