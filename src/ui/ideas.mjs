import { adventureForm } from './wrap-up.mjs';
import { deadlinePreview } from './checklist.mjs';
import { createTrip, updateTrip } from '../domain/trips.mjs';
import { datedCopy, dateImpact, planningOf, setPlanning, stages } from '../domain/ideas.mjs';
import { button, editor, el, field, select } from './controls.mjs';

export function ideaFields(trip) {
  const { timeWindow, notes } = planningOf(trip);
  const fields = [];
  if (!trip?.startDate) {
    fields.push(field('Time window', 'timeWindow', timeWindow, { maxLength: 200 }),
      field('Approximate days', 'relativeDays', trip?.days.length || '',
        { type: 'number', min: 1, max: 36600, step: 1 }));
  }
  const label = el('label', 'Notes', 'wide');
  const input = el('textarea');
  Object.assign(input, { name: 'notes', value: notes, rows: 3, maxLength: 4000 });
  label.append(input);
  fields.push(label);
  return fields;
}

function reviewDates(before, after, apply) {
  const { days, budget } = dateImpact(before, after);
  const fields = [el('p', 'Budget period · ' + budget.before + ' → ' + budget.after, 'wide')];
  if (before.expenses.length) fields.push(el('p', 'Existing payments keep their actual dates.', 'wide'));
  const detail = el('ul', null, 'wide');
  for (const day of days) {
    const from = day.before === null ? 'New day' : day.before || 'Undated';
    const to = day.after === null ? 'Removed' : day.after || 'Undated';
    const info = ['Day ' + (day.offset + 1), from + ' → ' + to];
    if (day.visits) info.push(day.visits + (day.visits === 1 ? ' activity' : ' activities'));
    if (day.fixed.length) info.push('Fixed stops · ' + day.fixed.join(', '));
    detail.append(el('li', info.join(' · ')));
  }
  fields.push(detail, ...deadlinePreview(before, after));
  if (days.some(day => day.fixed.length)) {
    fields.push(el('p', 'Check fixed stops before accepting their new dates.', 'wide'));
  }
  // Keep the original editor open until the review successfully commits.
  return new Promise((resolve, reject) => {
    const form = editor('Review date changes', 'Apply dates', fields, async () => {
      try {
        await apply();
        resolve();
      } catch (error) {
        // Keep an insert's reviewed copy (including its child IDs) for
        // retry. Only an existing trip edit has a revision to reconcile.
        if (!after.revision || error.status == null) throw error;
        reject(error);
      }
    });
    const dialog = form.closest('dialog');
    dialog.dataset.dateReview = '';
    dialog.addEventListener('close', () => reject(new Error('No dates changed.')));
  });
}

export function savePlan(trip, input, data, save, selected) {
  const current = planningOf(trip ?? input);
  const draft = {
    ...input, planning: {
      ...current, timeWindow: data.timeWindow?.trim() ?? current.timeWindow, notes: data.notes.trim(),
    },
  };
  if (data.relativeDays !== undefined) draft.relativeDays = Number(data.relativeDays);
  const next = trip ? updateTrip(trip, draft) : createTrip(draft);
  const commit = () => save(next, 0, selected);
  if (trip && (trip.startDate !== next.startDate || trip.endDate !== next.endDate)) {
    return reviewDates(trip, next, commit);
  }
  return commit();
}

function addDates(trip, save, preferences) {
  const length = trip.days.length;
  const help = length ? ` Leave the end date blank to use the current length of ${length} days.` : '';
  editor('Add dates', 'Create dated trip', [
    el('p', 'Keep this idea and make a separate trip with its activities, notes and trip preferences.' + help, 'wide'),
    field('Start date', 'startDate', '', { type: 'date', required: true }),
    field('End date', 'endDate', '', { type: 'date', required: !length }),
  ], async dates => {
    const next = await datedCopy(trip, dates);
    return reviewDates(trip, next, () => save(next, 0, preferences.getTrip(trip.tripId), true));
  });
}

export function ideaPanel(trip, index, save, preferences) {
  const { stage, timeWindow, archived, notes } = planningOf(trip);
  const panel = el('section', null, 'panel idea-panel');
  const heading = el('div', null, 'row');
  heading.append(el('h2', archived ? 'Archived · ' + stage : stage));
  const actions = el('div', null, 'actions tools');
  const change = patch => save(setPlanning(trip, patch), index);
  actions.append(button('Change stage', () => editor('Change stage', 'Save stage', [
    select('Stage', 'stage', stages.map(value => [value, value]), stage),
  ], data => change({ stage: data.stage })), 'quiet'));
  if (!trip.startDate) {
    actions.append(button('Add dates', () => addDates(trip, save, preferences)));
  }
  if (stage === 'Completed') {
    actions.append(button('Next adventure', () => adventureForm(trip, save)));
  }
  const message = el('p', '', 'error');
  message.role = 'alert';
  message.hidden = true;
  actions.append(button(archived ? 'Unarchive' : 'Archive', async () => {
    try {
      await change({ archived: !archived });
    } catch (error) {
      message.textContent = error.message || 'Could not change archive status.';
      message.hidden = false;
    }
  }, 'quiet'));
  heading.append(actions);
  panel.append(heading, message);
  if (timeWindow && !trip.startDate) panel.append(el('p', timeWindow));
  if (notes) panel.append(el('p', notes, 'notes'));
  if (!trip.days.length) panel.append(el('p', 'Choose Edit trip to plan relative days or Add dates to create a dated copy.'));
  return panel;
}
