import { copyTemplate } from '../domain/copy-template.mjs';
import { editor, el, field } from './controls.mjs';

export function copyTemplateForm(template, save, preview) {
  const count = template.days.length;
  editor('Copy itinerary', 'Create trip', [
    el('p', template.schemaVersion === 2 ? 'Copy places and their order without prices, payments or private trip data.' : `Copy ${count} ${count === 1 ? 'day' : 'days'} with estimates in ${template.currency}. No payments will be recorded.`, 'wide'),
    field('Trip name', 'title', template.title, { required: true, maxLength: 200 }),
    field('Destination', 'destination', '', { maxLength: 150, placeholder: 'Optional city' }),
    field('Start date', 'startDate', '', { type: 'date', required: true }),
    field('Travelers', 'travelers', '', { placeholder: 'Names, separated by commas' }),
    el('p', 'Check the areas, exact addresses, opening hours and prices before visiting.', 'wide'),
  ], async ({ title, destination, startDate, travelers }) => {
    const participants = travelers.split(',').map(name => name.trim());
    const trip = copyTemplate(template, { title, destination, startDate, participants });
    await save(trip);
    preview.close();
  });
}
