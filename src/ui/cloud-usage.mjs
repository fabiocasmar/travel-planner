import { bindText, locale, t } from '../i18n/language.mjs';
import { button, el } from './controls.mjs';

const metrics = () => [
  ['requests', t('Requests')], ['pending', t('In progress')],
  ['sent', t('Bytes sent')], ['received', t('Bytes received')],
  ['failures', t('Failures')], ['timeouts', t('Timeouts')],
];

function showUsage(usage) {
  const dialog = el('dialog', null, 'cloud-usage');
  dialog.setAttribute('aria-label', t('Cloud usage'));
  const header = el('div', null, 'row');
  header.append(el('h2', t('Cloud usage')), button(t('Close'), () => dialog.close(), 'quiet'));
  const values = el('dl');
  values.setAttribute('aria-live', 'polite');
  values.setAttribute('aria-atomic', 'true');
  function render() {
    const totals = usage.snapshot();
    values.replaceChildren(...metrics().map(([key, label]) => {
      const row = el('div');
      row.append(el('dt', label), el('dd', totals[key].toLocaleString(locale())));
      return row;
    }));
  }
  const details = el('details');
  details.append(el('summary', t('How we count')),
    el('p', t('Bytes sent cover UTF-8 request bodies passed to the browser, even if delivery fails. Bytes received cover complete responses after decompression, including error bodies.')),
    el('p', t('Failures include timeouts, connection errors, HTTP errors and invalid JSON. These totals exclude headers, assets, sign-in and shared views.')));
  dialog.append(header,
    el('p', t('Planner API totals since page load or reset. In progress includes requests started before reset. These counters stay in this tab until reload or sign-out.')),
    values, button(t('Reset counters'), () => usage.reset()),
    el('h3', t('Free quotas')),
    el('p', t('Firestore quotas for document reads, writes and deletes reset daily. Storage has a separate limit.')),
    el('p', t('Vercel Hobby generally tracks data transfer and function invocations over a rolling window.')),
    el('p', t('Providers follow their own schedules. Resetting here leaves quotas unchanged. One request can trigger several operations, so this panel cannot show remaining quota or charges. Check Firebase and Vercel for project usage.')),
    details);
  render();
  const stop = usage.subscribe(render);
  dialog.onclose = () => {
    stop();
    dialog.remove();
  };
  document.body.append(dialog);
  dialog.showModal();
}

export function usageButton(usage) {
  const label = () => t('Cloud usage');
  const control = button(label(), () => showUsage(usage), 'cloud-badge');
  control.setAttribute('aria-haspopup', 'dialog');
  return bindText(control, label, label);
}
