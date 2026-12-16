import { nextAdventure } from '../domain/ideas.mjs';
import { placeTemplate, saveReflection, tripSummary } from '../domain/wrap-up.mjs';
import { button, editor, el, field, money } from './controls.mjs';

export function adventureForm(trip, save) {
  const { completed, skipped } = tripSummary(trip);
  const options = [...skipped, ...completed];
  const fields = [field('Trip name', 'title', '', { maxLength: 200, required: true }),
    el('p', 'Choose places to bring into one new planning day, or leave everything unchecked. Only place names and cities carry over.', 'wide')];
  for (const [label, visits] of [['Skipped', skipped], ['Completed', completed]]) {
    if (!visits.length) continue;
    fields.push(el('strong', label, 'wide'));
    for (const v of visits) {
      const row = field('Bring ' + v.name, 'place-' + v.visitId, 'yes', { type: 'checkbox' });
      row.className = 'choice wide';
      fields.push(row);
    }
  }
  editor('Next adventure', 'Save idea', fields, data => {
    const ids = options.filter(v => data['place-' + v.visitId]).map(v => v.visitId);
    return save(nextAdventure(trip, data.title, ids));
  });
}

function showSummary(trip, save, wishlist) {
  const { completed, skipped, categories, spentMinor } = tripSummary(trip);
  const fields = [];
  if (trip.currency) {
    const cost = value => value === null ? 'Unknown' : money(value, trip.currency);
    fields.push(el('strong', 'Actual total · ' + cost(spentMinor), 'wide'));
    for (const [name, { actual, planned }] of Object.entries(categories)) {
      fields.push(el('p', name + ' · Planned ' + cost(planned) + ' · Actual ' + cost(actual), 'wide'));
    }
    fields.push(el('small', 'Planned uses the saved schedule, including completed stops. A missing price keeps its category unknown. Actual includes late charges and refunds.', 'wide'));
  }
  for (const [label, visits] of [['Completed', completed], ['Skipped', skipped]]) {
    fields.push(el('strong', label + ' · ' + visits.length, 'wide'));
    for (const { name, city } of visits) {
      const row = el('div', null, 'row wide');
      row.append(el('span', [name, city].filter(Boolean).join(' · ')),
        button('Save ' + name + ' to wishlist', () => wishlist.saveVisit({ name, city }), 'quiet'));
      fields.push(row);
    }
  }
  const label = el('label', 'Private reflection', 'wide');
  const input = el('textarea');
  Object.assign(input, { name: 'reflection', maxLength: 4000, rows: 3, value: trip.wrapUp?.reflection ?? '' });
  label.append(input);
  fields.push(label, el('small', 'Included in the private backup. Use Next adventure to bring selected places into another idea.', 'wide'));
  if (trip.days.length) {
    const error = el('p', '', 'error wide');
    error.role = 'alert';
    error.hidden = true;
    fields.push(button('Download places', () => {
      try {
        const template = placeTemplate(trip);
        const file = new Blob([JSON.stringify(template)], { type: 'application/json' });
        if (file.size > 1024 * 1024) throw new Error('This itinerary exceeds the template size limit.');
        const details = template.days.map(d => el('p', 'Day ' + (d.offset + 1) + ' · ' +
          d.stops.map(s => [s.name, s.city, s.kind === 'meal' ? 'Meal' : ''].filter(Boolean).join(' · ')).join(', '), 'wide'));
        editor('Review places', 'Save template', [
          el('p', 'Check names and cities for personal details. Only the scheduled stops below and their order enter the file.', 'wide'),
          ...details,
        ], () => {
          const link = el('a');
          link.download = 'itinerary.json';
          link.href = URL.createObjectURL(file);
          link.click();
          setTimeout(() => URL.revokeObjectURL(link.href), 1000);
        });
      } catch (cause) {
        error.textContent = cause.message;
        error.hidden = false;
      }
    }), error);
  }
  editor('Trip summary', 'Save reflection', fields, data => save(saveReflection(trip, data.reflection.trim())));
}

export function summaryButton(trip, save, wishlist) {
  return button('Trip summary', () => showSummary(trip, save, wishlist), 'quiet');
}
