import { calendarDate, locale, money, t } from '../i18n/language.mjs';
import { button, el, field } from './controls.mjs';
import { assignedCountry } from '../domain/journal.mjs';
import { redactedRecap } from '../domain/travel-stats.mjs';

export function placeLabel(visit) {
  return [visit.name, visit.city].filter(Boolean).join(' · ');
}

export function countryName(code) {
  if (!assignedCountry(code)) return t('Code {0} excluded from country totals', code);
  try { return new Intl.DisplayNames(locale(), { type: 'region' }).of(code) || code; }
  catch { return code; }
}

export function reportPanel(report) {
  const personal = typeof report.visits === 'number';
  const visits = personal ? report.visits : report.visits.length;
  const panel = el('div', null, 'journal-report');
  const figures = el('dl');
  function metric(label, value) {
    const row = el('div');
    row.append(el('dt', label), el('dd', String(value)));
    figures.append(row);
  }
  if (personal) metric(t('Completed trips'), report.trips);
  metric(t('Confirmed visits'), visits);
  metric(t('Distinct places'), report.places);
  metric(t('Days with visits'), report.days);
  metric(t('Favorite places'), report.favorites);
  if (personal) metric(t('Countries or regions'), report.countries.length);
  panel.append(figures);
  if (report.countries.length) panel.append(el('p', report.countries.map(countryName).join(' · ')));
  const missing = personal ? report.missingCountries : report.visits.filter(visit => !visit.country).length;
  if (missing) panel.append(el('p', t('Visits without a country or region · {0}', missing)));

  const totals = el('div', null, 'journal-totals');
  const spending = personal ? report.spending : [{ amountMinor: report.spentMinor, currency: report.currency }];
  totals.append(el('strong', t('Net trip spending')));
  for (const { currency, amountMinor } of spending) {
    if (currency) totals.append(el('strong', money(amountMinor, currency)));
  }
  const unknown = personal ? report.unknownCurrency : Number(!report.currency);
  if (unknown) totals.append(el('small', t('Trips without a currency · {0}', unknown)));
  totals.append(el('small', t('All recorded expenses minus refunds, grouped by currency.')));
  panel.append(totals);
  if (personal) {
    panel.append(el('p', t('Visits count separately. Each saved place and calendar day counts once across trips.')));
    return panel;
  }

  panel.append(el('h3', t('Visit highlights')));
  if (!visits) panel.append(el('p', t('Confirm a visit to add it to your recap.')));
  const list = el('ol');
  for (const visit of report.visits) {
    const item = el('li');
    const when = el('time', calendarDate(visit.date));
    when.dateTime = visit.date;
    const place = el('div');
    place.append(el('strong', placeLabel(visit)));
    if (visit.country) place.append(el('small', countryName(visit.country)));
    item.append(when, place);
    if (visit.favorite) item.append(el('span', '★ ' + t('Favorite')));
    list.append(item);
  }
  panel.append(list);
  return panel;
}

export function exportReview(trip, verify, back) {
  // Keep exactly the reviewed bytes. Recheck both source revisions and
  // access before triggering a download, even if the review sat open.
  const text = JSON.stringify(redactedRecap(trip), null, 2);
  const panel = el('div');
  const confirm = field(t('I reviewed these counts and want to download them.'), 'review', 'yes', { type: 'checkbox' });
  confirm.className = 'choice';
  const download = button(t('Download redacted recap'), () => {
    if (confirm.lastChild.checked) verify(() => {
      const link = el('a');
      link.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
      link.download = 'travel-recap.json';
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 60000);
      confirm.lastChild.checked = false;
      download.disabled = true;
    });
  }, '');
  download.disabled = true;
  confirm.lastChild.onchange = () => { download.disabled = !confirm.lastChild.checked; };
  const actions = el('div', null, 'actions tools');
  actions.append(button(t('Cancel'), back, 'quiet'), download);
  panel.append(el('h3', t('Review redacted export')),
    el('p', t('This JSON file contains only counts of confirmed visits, distinct places and days with visits. Nothing is published.')),
    el('pre', text), confirm, actions);
  return panel;
}
