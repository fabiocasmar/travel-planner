import { feedback, t } from '../i18n/language.mjs';
import { nextAdventure } from '../domain/ideas.mjs';
import { placeTemplate, saveReflection, tripSummary } from '../domain/wrap-up.mjs';
import { button, editor, el, field, money } from './controls.mjs';

export function adventureForm(trip, save) {
  const { completed, skipped } = tripSummary(trip);
  const options = [...skipped, ...completed];
  const fields = [field(t('Trip name'), 'title', '', { maxLength: 200, required: true }),
    el('p', t('Choose places to bring into one new planning day, or leave everything unchecked. Only place names and cities carry over.'), 'wide')];
  for (const [label, visits] of [[t('Skipped'), skipped], [t('Completed'), completed]]) {
    if (!visits.length) continue;
    fields.push(el('strong', label, 'wide'));
    for (const v of visits) {
      const row = field(t('Bring ') + v.name, 'place-' + v.visitId, 'yes', { type: 'checkbox' });
      row.className = 'choice wide';
      fields.push(row);
    }
  }
  editor(t('Next adventure'), t('Save idea'), fields, data => {
    const ids = options.filter(v => data['place-' + v.visitId]).map(v => v.visitId);
    return save(nextAdventure(trip, data.title, ids));
  });
}

function showSummary(trip, save, wishlist) {
  const { completed, skipped, categories, spentMinor } = tripSummary(trip);
  const fields = [];
  if (trip.currency) {
    const cost = value => value === null ? t('Unknown') : money(value, trip.currency);
    fields.push(el('strong', t('Actual total · ') + cost(spentMinor), 'wide'));
    for (const [name, { actual, planned }] of Object.entries(categories)) {
      fields.push(el('p', t(name) + t(' · Planned ') + cost(planned) + t(' · Actual ') + cost(actual), 'wide'));
    }
    fields.push(el('small', t('Planned uses the saved schedule, including completed stops. A missing price keeps its category unknown. Actual includes late charges and refunds.'), 'wide'));
  }
  for (const [label, visits] of [[t('Completed'), completed], [t('Skipped'), skipped]]) {
    fields.push(el('strong', label + ' · ' + visits.length, 'wide'));
    for (const { name, city } of visits) {
      const row = el('div', null, 'row wide');
      row.append(el('span', [name, city].filter(Boolean).join(' · ')),
        button(t('Save ') + name + t(' to wishlist'), () => wishlist.saveVisit({ name, city }), 'quiet'));
      fields.push(row);
    }
  }
  const label = el('label', t('Private reflection'), 'wide');
  const input = el('textarea');
  Object.assign(input, { name: 'reflection', maxLength: 4000, rows: 3, value: trip.wrapUp?.reflection ?? '' });
  label.append(input);
  fields.push(label, el('small', t('Included in the private backup. Use Next adventure to bring selected places into another idea.'), 'wide'));
  if (trip.days.length) {
    const error = el('p', '', 'error wide');
    error.role = 'alert';
    error.hidden = true;
    fields.push(button(t('Download places'), () => {
      try {
        const template = placeTemplate(trip);
        const file = new Blob([JSON.stringify(template)], { type: 'application/json' });
        if (file.size > 1024 * 1024) throw new Error(t('This itinerary exceeds the template size limit.'));
        const details = template.days.map(d => el('p', t('Day ') + (d.offset + 1) + ' · ' +
          d.stops.map(s => [s.name, s.city, s.kind === 'meal' ? t('Meal') : ''].filter(Boolean).join(' · ')).join(', '), 'wide'));
        editor(t('Review places'), t('Save template'), [
          el('p', t('Check names and cities for personal details. Only the scheduled stops below and their order enter the file.'), 'wide'),
          ...details,
        ], () => {
          const link = el('a');
          link.download = 'itinerary.json';
          link.href = URL.createObjectURL(file);
          link.click();
          setTimeout(() => URL.revokeObjectURL(link.href), 1000);
        });
      } catch (cause) {
        error.textContent = feedback(cause.message);
        error.hidden = false;
      }
    }), error);
  }
  editor(t('Trip summary'), t('Save reflection'), fields, data => save(saveReflection(trip, data.reflection.trim())));
}

export function summaryButton(trip, save, wishlist) {
  return button(t('Trip summary'), () => showSummary(trip, save, wishlist), 'quiet');
}
