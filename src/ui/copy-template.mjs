import { t } from '../i18n/language.mjs';
import { communityTemplate, copyTemplate, templateDraft } from '../domain/copy-template.mjs';
import { button, editor, el, field } from './controls.mjs';

export function copyTemplateForm(template, save, preview) {
  const count = template.days.length;
  let pending, inputs;
  editor(t('Copy itinerary'), t('Create trip'), [
    el('p', template.schemaVersion !== 1 ? t('Copy places and their order without prices, payments or private trip data.') : t('Copy {0} {1} with estimates in {2}. No payments will be recorded.', count, count === 1 ? t('day') : t('days'), template.currency), 'wide'),
    field(t('Trip name'), 'title', template.title, { required: true, maxLength: 200 }),
    field(t('Destination'), 'destination', '', { maxLength: 150, placeholder: t('Optional city') }),
    field(t('Start date'), 'startDate', '', { type: 'date', required: true }),
    field(t('Travelers'), 'travelers', '', { placeholder: t('Names, separated by commas') }),
    el('p', t('Check the areas, exact addresses, opening hours and prices before visiting.'), 'wide'),
  ], async ({ title, destination, startDate, travelers }) => {
    const participants = travelers.split(',').map(name => name.trim());
    const options = { title, destination, startDate, participants };
    // A lost acknowledgment must not turn an unchanged retry into two trips.
    const signature = JSON.stringify(options);
    if (inputs !== signature) {
      pending = copyTemplate(template, options);
      inputs = signature;
    }
    await save(pending, 0, {}, true);
    preview.close();
  });
}

function checkbox(label, checked = false) {
  const wrapper = el('label', label, 'choice wide');
  const control = el('input');
  control.type = 'checkbox';
  control.checked = checked;
  wrapper.prepend(control);
  return { wrapper, control };
}

function reviewExport(trip) {
  const draft = templateDraft(trip);
  const fields = [
    el('p', t('Only the public title, credit, day order, selected places, cities and meal labels enter this file.'), 'wide'),
    el('p', t('Dates, travelers, addresses, bookings, prices, payments, private notes, pending stops and access are excluded.'), 'wide'),
    field(t('Public title'), 'title', t('Saved itinerary'), { maxLength: 150, required: true }),
    field(t('Public credit'), 'attribution', t('Anonymous'), { maxLength: 100, required: true }),
  ];
  if (draft.redacted) fields.push(el('p', t('Some names or cities were cleared for privacy. Replace them with public labels or leave the stops out.'), 'wide notice'));
  const choices = draft.days.map(({ offset, stops }) => {
    fields.push(el('h3', t('Day {0}', offset + 1), 'wide'));
    if (!stops.length) fields.push(el('small', t('Empty day'), 'wide'));
    return stops.map((stop, index) => {
      const day = offset + 1, number = index + 1;
      const include = checkbox(t('Include day {0} · Stop {1}', day, number), Boolean(stop.name));
      const id = offset + '-' + index;
      const name = field(t('Day {0} · Stop {1} · Name', day, number), 'name-' + id, stop.name, { maxLength: 200 });
      const city = field(t('Day {0} · Stop {1} · City', day, number), 'city-' + id, stop.city, { maxLength: 150 });
      const nameInput = name.querySelector('input');
      const cityInput = city.querySelector('input');
      const update = () => { nameInput.required = include.control.checked; };
      update();
      include.control.onchange = update;
      fields.push(include.wrapper);
      if (stop.kind === 'meal') fields.push(el('small', t('Meal'), 'wide'));
      fields.push(name, city);
      return () => include.control.checked ? { name: nameInput.value, city: cityInput.value } : null;
    });
  });
  const approval = checkbox(t('I checked the title, credit and every included stop for personal details.'));
  approval.control.required = true;
  const summary = el('section', null, 'wide template-summary');
  summary.setAttribute('aria-label', t('Included in the file'));
  fields.push(summary, approval.wrapper);
  const form = editor(t('Export template'), t('Download template'), fields, ({ title, attribution }) => {
    const days = choices.map(items => items.map(read => read()));
    if (!days.some(day => day.some(Boolean))) throw new Error(t('Include at least one public stop.'));
    const data = communityTemplate(trip, { title, attribution, days }, { reviewed: approval.control.checked });
    const file = new Blob([JSON.stringify(data)], { type: 'application/json' });
    if (file.size > 1024 * 1024) throw new Error(t('This itinerary exceeds the template size limit.'));
    const link = el('a');
    link.download = 'itinerary-template.json';
    link.href = URL.createObjectURL(file);
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  });
  // Wrap the complete values for review even when a phone's input can
  // show only a few characters. Excluded stops never enter the summary.
  function preview() {
    summary.replaceChildren(el('h3', t('Included in the file')), el('strong', form.elements.title.value.trim()),
      el('p', form.elements.attribution.value.trim()));
    choices.forEach((items, offset) => {
      const names = items.map((read, index) => {
        const stop = read();
        if (!stop) return '';
        const meal = draft.days[offset].stops[index].kind === 'meal';
        return (meal ? t('Meal · ') : '') + [stop.name.trim(), stop.city.trim()].filter(Boolean).join(' · ');
      }).filter(Boolean);
      summary.append(el('p', t('Day {0}', offset + 1) + ' · ' + (names.join(', ') || t('Empty day'))));
    });
  }
  form.oninput = event => {
    if (event.target === approval.control) return;
    approval.control.checked = false;
    preview();
  };
  preview();
}

export function exportTemplateButton(trip) {
  return button(t('Export template'), () => reviewExport(trip), 'quiet');
}
