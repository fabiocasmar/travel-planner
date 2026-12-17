import { site } from './site.mjs';
import {
  deleteMonitor, pauseMonitor, quoteReview, quoteStatus, recordFailure, recordQuote, startMonitor,
} from '../domain/quotes.mjs';
import { categoryLabels } from '../domain/scenarios.mjs';
import { endDateFor, parseAmount } from '../domain/trips.mjs';
import { saveApprovedEstimate, saveScenarios } from '../storage/scenarios.mjs';
import { button, editor, el, field, money, select } from './controls.mjs';

const display = (minor, currency) => minor === null ? 'Unknown' : money(minor, currency);
const instant = value => value ? new Date(value + 'Z').toISOString() : '';
const stamp = value => value ? value.slice(0, 19).replace('T', ' ') + ' UTC' : 'Unknown';

function monitorForm(scenario, list, save) {
  editor('New monitor', 'Start monitoring', [
    el('p', 'Track one flight or stay per monitor. The first complete, current offer that matches this scenario becomes the reference.', 'wide'),
    field('Monitor name', 'label', '', { required: true, maxLength: 150 }),
    select('Cost category', 'category', [['flights', 'Flights'], ['accommodation', 'Accommodation']]),
    field('Alert at or below', 'threshold', '', { inputMode: 'decimal' }),
    el('p', 'Optional group total in ' + scenario.currency + '. Each qualifying price triggers one local alert.', 'wide'),
  ], data => save(startMonitor(list, scenario.scenarioId, {
    category: data.category, label: data.label,
    thresholdMinor: data.threshold.trim() ? parseAmount(data.threshold, scenario.currency) : null,
  })));
}

function quoteForm(scenario, monitor, submit) {
  const flight = monitor.category === 'flights';
  const currency = field('Quote currency', 'currency', scenario.currency, { maxLength: 3 });
  currency.querySelector('input').setAttribute('list', 'currencies');
  const text = (label, key) => field(label, key, '', { maxLength: 500 });
  editor('Add quote', 'Record quote', [
    el('p', 'Enter the full group price. Leave unavailable details blank. Incomplete offers stay in history without triggering alerts.', 'wide'),
    text(flight ? 'Flight and route' : 'Property and location', 'offer'),
    text('Source', 'source'),
    el('small', 'Use a public source name or HTTPS page. Exclude personal details and account links.', 'wide'),
    field('Checked at (UTC)', 'checkedAt', new Date().toISOString().slice(0, 19),
      { type: 'datetime-local', step: 1, required: true }),
    field('Valid until (UTC)', 'expiresAt', '', { type: 'datetime-local', step: 1 }),
    field('Travel start', 'startDate', scenario.startDate, { type: 'date' }),
    field('Travel end', 'endDate', scenario.startDate ? endDateFor(scenario.startDate, scenario.days) : '', { type: 'date' }),
    field('Group size', 'people', scenario.people, { type: 'number', min: 1 }),
    currency, field('Total price', 'total', '', { inputMode: 'decimal' }),
    select('Taxes and fees', 'taxes', [['unknown', 'Unknown'], ['included', 'Included'], ['excluded', 'Excluded']]),
    flight ? text('Baggage allowance', 'baggage') : text('Room type', 'roomType'),
    text('Cancellation and refund policy', 'cancellation'),
    text(flight ? 'Fare conditions' : 'Stay conditions', 'conditions'),
  ], data => {
    const code = data.currency.trim().toUpperCase();
    return submit({
      source: data.source.trim(), offer: data.offer.trim(), currency: code,
      totalMinor: data.total.trim() ? parseAmount(data.total, code) : null,
      checkedAt: instant(data.checkedAt), expiresAt: instant(data.expiresAt),
      startDate: data.startDate, endDate: data.endDate, people: data.people ? Number(data.people) : null,
      baggage: data.baggage?.trim() ?? '', roomType: data.roomType?.trim() ?? '', taxes: data.taxes,
      cancellation: data.cancellation.trim(), conditions: data.conditions.trim(),
    });
  });
}

function pasteQuote(submit) {
  const label = el('label', 'Quote JSON', 'wide');
  const area = el('textarea');
  Object.assign(area, { name: 'response', maxLength: 12000, required: true, rows: 7 });
  label.append(area);
  editor('Paste quote', 'Record quote', [
    label, el('p', 'Paste one quote from the documented format. Use integer minor units and UTC times. Check the source and remove private details first.', 'wide'),
  ], ({ response }) => {
    let data;
    try { data = JSON.parse(response); } catch { throw new Error('Paste a single JSON quote.'); }
    return submit(data);
  });
}

function quoteDetails(quote, category) {
  const box = el('div', null, 'comparison wide');
  const { missing, expired } = quoteStatus(quote, category);
  const detail = category === 'flights' ? 'Baggage · ' + (quote.baggage || 'Unknown') : 'Room · ' + (quote.roomType || 'Unknown');
  box.append(el('strong', quote.offer || 'Unknown offer'),
    el('p', display(quote.totalMinor, quote.currency) + ' · ' + (quote.people || 'Unknown') + ' travelers'),
    el('small', (quote.startDate || 'Unknown') + ' – ' + (quote.endDate || 'Unknown')),
    el('small', 'Source · ' + (quote.source || 'Unknown')),
    el('small', 'Checked · ' + stamp(quote.checkedAt)),
    el('small', 'Valid until · ' + stamp(quote.expiresAt)),
    el('small', detail + ' · Taxes and fees ' + quote.taxes),
    el('small', 'Cancellation · ' + (quote.cancellation || 'Unknown')),
    el('small', 'Conditions · ' + (quote.conditions || 'Unknown')));
  if (expired) box.append(el('strong', 'Expired'));
  if (missing.length) box.append(el('strong', 'Incomplete · ' + missing.join(', ')));
  return box;
}

function reviewEstimate(scenario, monitor, review, approve) {
  const before = display(review.previousMinor, scenario.currency);
  const after = display(review.latest.totalMinor, scenario.currency);
  editor('Review estimate', 'Approve estimate', [
    el('strong', scenario.name + ' · ' + categoryLabels[monitor.category] + ' · ' + before + ' → ' + after, 'wide'),
    quoteDetails(review.latest, monitor.category),
    el('p', 'Check these dates, terms and group total. Approval changes only this scenario estimate. Payments, bookings and previously created trips stay unchanged.', 'wide'),
  ], () => approve(review.approval));
}

export function openPriceTracker(trip, list, scenarioId, onChange) {
  const dialog = el('dialog');
  dialog.setAttribute('aria-label', 'Track prices');
  const heading = el('div', null, 'row');
  heading.append(el('h2', 'Track prices'), button('Done', () => dialog.close()));
  const content = el('div');
  const error = el('p', null, 'error');
  error.role = 'alert';
  error.hidden = true;
  dialog.append(heading, el('p', 'Manual checks only. No provider access, scheduled lookups or fees. Alerts and history stay ' + site.privateLocation + ', outside trip backups.'), error, content);
  let timer;
  dialog.onclose = () => {
    clearTimeout(timer);
    dialog.remove();
  };
  document.body.append(dialog);
  dialog.showModal();

  function render(current) {
    clearTimeout(timer);
    error.hidden = true;
    function committed(next) {
      onChange(next);
      if (dialog.open) render(next);
    }
    const save = next => saveScenarios(next, trip.revision).then(committed);
    const approve = approval => saveApprovedEstimate(current, trip.revision, approval).then(committed);
    const scenario = current.scenarios.find(s => s.scenarioId === scenarioId);
    const monitors = (current.monitors ?? []).filter(m => m.scenarioId === scenarioId);
    const tools = el('div', null, 'actions tools');
    tools.append(button('New monitor', () => monitorForm(scenario, current, save), ''));
    content.replaceChildren(el('h3', scenario.name), tools);
    if (!monitors.length) content.append(el('p', 'No monitors yet. Start one to compare a flight or stay.'));
    function action(name, operation) {
      return button(name, async () => {
        try { await save(operation()); } catch (cause) {
          error.textContent = cause.message || 'Could not save the change.';
          error.hidden = false;
          error.scrollIntoView({ block: 'nearest' });
        }
      });
    }
    let refresh = Infinity;
    for (const monitor of monitors) {
      const { monitorId, category, quotes, alerts, paused } = monitor;
      const review = quoteReview(current, monitorId);
      const { reference, latest, issues, savingsMinor } = review;
      const panel = el('article', null, 'panel');
      panel.setAttribute('aria-label', monitor.label);
      panel.append(el('h3', monitor.label), el('small', categoryLabels[category] + ' · ' + monitor.destination),
        el('p', 'Current estimate · ' + display(review.previousMinor, scenario.currency)),
        el('small', 'Alert target · ' + display(monitor.thresholdMinor, monitor.currency)));
      if (reference) panel.append(el('p', 'Reference price · ' + display(reference.totalMinor, reference.currency)));
      if (latest) {
        panel.append(el('p', 'Last successful check · ' + stamp(latest.checkedAt)), quoteDetails(latest, category));
        for (const expiry of [Date.parse(latest.expiresAt), Date.parse(latest.startDate) + 86_400_000]) {
          if (expiry > Date.now()) refresh = Math.min(refresh, expiry);
        }
      }
      if (monitor.failedAt) panel.append(el('small', 'Failed attempt · ' + stamp(monitor.failedAt)));
      if (issues.length) panel.append(el('p', issues.join(' '), 'notice'));
      if (savingsMinor !== null) panel.append(el('p', savingsMinor === 0 ? 'Unchanged from reference'
        : money(Math.abs(savingsMinor), latest.currency) + (savingsMinor > 0 ? ' below reference' : ' above reference')));
      if (!issues.length && !review.approval) panel.append(el('p', 'Already matches the scenario estimate.'));
      const byId = new Map(quotes.map(q => [q.quoteId, q]));
      for (const quoteId of alerts) {
        const quote = byId.get(quoteId);
        panel.append(el('small', 'Threshold alert · ' + display(quote.totalMinor, quote.currency) + ' · ' + stamp(quote.checkedAt)));
      }
      if (quotes.length > 1) {
        const history = el('details');
        history.append(el('summary', 'Earlier quotes (' + (quotes.length - 1) + ')'));
        for (const quote of quotes.slice(0, -1).reverse()) history.append(quoteDetails(quote, category));
        panel.append(history);
      }
      const controls = el('div', null, 'actions tools');
      const submit = input => {
        const next = recordQuote(current, monitorId, input);
        if (next !== current) return save(next);
      };
      if (!paused) controls.append(
        button('Add quote', () => quoteForm(scenario, monitor, submit)),
        button('Paste quote', () => pasteQuote(submit)),
        action('Record failed check', () => recordFailure(current, monitorId)),
      );
      if (review.approval) controls.append(button('Review estimate', () => reviewEstimate(scenario, monitor, review, approve), ''));
      controls.append(action(paused ? 'Resume' : 'Pause', () => pauseMonitor(current, monitorId, !paused)),
        button('Delete monitor', () => editor('Delete monitor?', 'Delete price history', [
          el('p', 'Remove all quotes and alerts for ' + monitor.label + '. Existing scenario estimates are preserved.', 'wide'),
        ], () => save(deleteMonitor(current, monitorId))), 'quiet danger'));
      panel.append(controls);
      content.append(panel);
    }
    if (Number.isFinite(refresh)) {
      timer = setTimeout(() => render(current), Math.min(Math.max(refresh - Date.now(), 1), 2147483647));
    }
  }
  render(list);
}
