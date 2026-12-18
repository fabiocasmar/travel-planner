import { calendarDate, feedback, t } from '../i18n/language.mjs';
import { adventureForm } from './wrap-up.mjs';
import { deadlinePreview } from './checklist.mjs';
import { createTrip, updateTrip } from '../domain/trips.mjs';
import { datedCopy, dateImpact, planningOf, setPlanning, stages } from '../domain/ideas.mjs';
import { button, editor, el, field, select, tripAlert } from './controls.mjs';

export function ideaFields(trip) {
  const { timeWindow, notes } = planningOf(trip);
  const fields = [];
  if (!trip?.startDate) {
    fields.push(field(t('Time window'), 'timeWindow', timeWindow, { maxLength: 200 }),
      field(t('Approximate days'), 'relativeDays', trip?.days.length || '',
        { type: 'number', min: 1, max: 36600, step: 1 }));
  }
  const label = el('label', t('Notes'), 'wide');
  const input = el('textarea');
  Object.assign(input, { name: 'notes', value: notes, rows: 3, maxLength: 4000 });
  label.append(input);
  fields.push(label);
  return fields;
}

function reviewDates(before, after, apply) {
  const { days, budget } = dateImpact(before, after);
  const period = value => value.split(' – ').map(part => calendarDate(t(part))).join(' – ');
  const fields = [el('p', t('Budget period · ') + period(budget.before) + ' → ' + period(budget.after), 'wide')];
  if (before.expenses.length) fields.push(el('p', t('Existing payments keep their actual dates.'), 'wide'));
  const detail = el('ul', null, 'wide');
  for (const day of days) {
    const from = day.before === null ? t('New day') : calendarDate(day.before) || t('Undated');
    const to = day.after === null ? t('Removed') : calendarDate(day.after) || t('Undated');
    const info = [t('Day ') + (day.offset + 1), from + ' → ' + to];
    if (day.visits) info.push(day.visits + (day.visits === 1 ? t(' activity') : t(' activities')));
    if (day.fixed.length) info.push(t('Fixed stops · ') + day.fixed.join(', '));
    detail.append(el('li', info.join(' · ')));
  }
  fields.push(detail, ...deadlinePreview(before, after));
  if (days.some(day => day.fixed.length)) {
    fields.push(el('p', t('Check fixed stops before accepting their new dates.'), 'wide'));
  }
  // Keep the original editor open until the review successfully commits.
  return new Promise((resolve, reject) => {
    const form = editor(t('Review date changes'), t('Apply dates'), fields, async () => {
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
    dialog.addEventListener('close', () => reject(new Error(t('No dates changed.'))));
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
  const help = length ? t(' Leave the end date blank to use the current length of {0} days.', length) : '';
  editor(t('Add dates'), t('Create dated trip'), [
    el('p', t('Keep this idea and make a separate trip with its activities, notes and trip preferences.') + help, 'wide'),
    field(t('Start date'), 'startDate', '', { type: 'date', required: true }),
    field(t('End date'), 'endDate', '', { type: 'date', required: !length }),
  ], async dates => {
    const next = await datedCopy(trip, dates);
    return reviewDates(trip, next, () => save(next, 0, preferences.getTrip(trip.tripId), true));
  });
}

export function ideaPanel(trip, index, save, preferences) {
  const { stage, timeWindow, archived, notes } = planningOf(trip);
  const panel = el('section', null, 'panel idea-panel');
  const heading = el('div', null, 'row');
  heading.append(el('h2', archived ? t('Archived · ') + t(stage) : t(stage)));
  const actions = el('div', null, 'actions tools');
  const change = patch => save(setPlanning(trip, patch), index);
  actions.append(button(t('Change stage'), () => editor(t('Change stage'), t('Save stage'), [
    select(t('Stage'), 'stage', stages.map(value => [value, t(value)]), stage),
  ], data => change({ stage: data.stage })), 'quiet'));
  if (!trip.startDate) {
    actions.append(button(t('Add dates'), () => addDates(trip, save, preferences)));
  }
  if (stage === 'Completed') {
    actions.append(button(t('Next adventure'), () => adventureForm(trip, save)));
  }
  const message = tripAlert(trip, 'archive');
  const archive = button(archived ? t('Unarchive') : t('Archive'), () => message.run(async () => {
    try {
      await change({ archived: !archived });
    } catch (error) {
      message.show(() => feedback(error.message) || t('Could not change archive status.'));
    }
  }), 'quiet');
  message.bindPending(busy => { archive.disabled = busy; });
  actions.append(archive);
  heading.append(actions);
  panel.append(heading, message.node);
  if (timeWindow && !trip.startDate) panel.append(el('p', timeWindow));
  if (notes) panel.append(el('p', notes, 'notes'));
  if (!trip.days.length) panel.append(el('p', t('Choose Edit trip to plan relative days or Add dates to create a dated copy.')));
  return panel;
}
