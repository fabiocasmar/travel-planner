import { button, el } from './controls.mjs';

const metrics = [
  ['requests', 'Requests'], ['pending', 'In progress'],
  ['sent', 'Bytes sent'], ['received', 'Bytes received'],
  ['failures', 'Failures'], ['timeouts', 'Timeouts'],
];

function showUsage(usage) {
  const dialog = el('dialog', null, 'cloud-usage');
  dialog.setAttribute('aria-label', 'Cloud usage');
  const header = el('div', null, 'row');
  header.append(el('h2', 'Cloud usage'), button('Close', () => dialog.close(), 'quiet'));
  const values = el('dl');
  values.setAttribute('aria-live', 'polite');
  values.setAttribute('aria-atomic', 'true');
  function render() {
    const totals = usage.snapshot();
    values.replaceChildren(...metrics.map(([key, label]) => {
      const row = el('div');
      row.append(el('dt', label), el('dd', totals[key].toLocaleString('en')));
      return row;
    }));
  }
  const details = el('details');
  details.append(el('summary', 'How we count'),
    el('p', 'Bytes sent cover UTF-8 request bodies passed to the browser, even if delivery fails. Bytes received cover complete responses after decompression, including error bodies.'),
    el('p', 'Failures include timeouts, connection errors, HTTP errors and invalid JSON. These totals exclude headers, assets, sign-in and shared views.'));
  dialog.append(header,
    el('p', 'Planner API totals since page load or reset. In progress includes requests started before reset. These counters stay in this tab until reload or sign-out.'),
    values, button('Reset counters', () => usage.reset()),
    el('h3', 'Free quotas'),
    el('p', 'Firestore quotas for document reads, writes and deletes reset daily. Storage has a separate limit.'),
    el('p', 'Vercel Hobby generally tracks data transfer and function invocations over a rolling window.'),
    el('p', 'Providers follow their own schedules. Resetting here leaves quotas unchanged. One request can trigger several operations, so this panel cannot show remaining quota or charges. Check Firebase and Vercel for project usage.'),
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
  const control = button('Cloud usage', () => showUsage(usage), 'cloud-badge');
  control.setAttribute('aria-haspopup', 'dialog');
  return control;
}
