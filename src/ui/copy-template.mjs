import { t } from '../i18n/language.mjs';
import { copyTemplate } from '../domain/copy-template.mjs';
import { editor, el, field } from './controls.mjs';

export function copyTemplateForm(template, save, preview) {
  const count = template.days.length;
  editor(t('Copy itinerary'), t('Create trip'), [
    el('p', template.schemaVersion === 2 ? t('Copy places and their order without prices, payments or private trip data.') : t('Copy {0} {1} with estimates in {2}. No payments will be recorded.', count, count === 1 ? t('day') : t('days'), template.currency), 'wide'),
    field(t('Trip name'), 'title', template.title, { required: true, maxLength: 200 }),
    field(t('Destination'), 'destination', '', { maxLength: 150, placeholder: t('Optional city') }),
    field(t('Start date'), 'startDate', '', { type: 'date', required: true }),
    field(t('Travelers'), 'travelers', '', { placeholder: t('Names, separated by commas') }),
    el('p', t('Check the areas, exact addresses, opening hours and prices before visiting.'), 'wide'),
  ], async ({ title, destination, startDate, travelers }) => {
    const participants = travelers.split(',').map(name => name.trim());
    const trip = copyTemplate(template, { title, destination, startDate, participants });
    await save(trip);
    preview.close();
  });
}
