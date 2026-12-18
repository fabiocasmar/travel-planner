import { endDateFor } from './trips.mjs';
import { requireFields, requiredText, validateId } from './validation.mjs';

export const taxChoices = Object.freeze(['included', 'excluded', 'unknown']);
const terms = {
  offer: 'Flight or property', currency: 'Currency', startDate: 'Start date', endDate: 'End date',
  people: 'Group size', baggage: 'Baggage', roomType: 'Room type', taxes: 'Taxes',
  cancellation: 'Cancellation and refund policy', conditions: 'Fare or stay conditions',
};
const fields = [...Object.keys(terms), 'source', 'totalMinor', 'checkedAt', 'expiresAt'];
const currencies = new Set(Intl.supportedValuesOf('currency'));
const amount = n => n === null || (Number.isSafeInteger(n) && n >= 0);
const id = () => crypto.randomUUID();

function check(valid, message = 'Check the price tracking details.') {
  if (!valid) throw new TypeError(message);
}

function timestamp(value) {
  check(typeof value === 'string' && Number.isFinite(Date.parse(value))
    && new Date(value).toISOString() === value, 'Enter a valid UTC timestamp.');
}

function validateQuote(quote, category) {
  requireFields(quote, ['quoteId', ...fields]);
  validateId(quote.quoteId);
  timestamp(quote.checkedAt);
  if (quote.expiresAt !== '') {
    timestamp(quote.expiresAt);
    check(quote.expiresAt > quote.checkedAt, 'Validity must end after the recorded check.');
  }
  for (const key of ['offer', 'source', 'baggage', 'roomType', 'cancellation', 'conditions']) {
    const value = quote[key];
    check(typeof value === 'string' && value === value.trim() && value.length <= 500);
  }
  if (quote.source.includes('://')) {
    let url;
    try { url = new URL(quote.source); } catch { /* Reject below. */ }
    check(quote.source.startsWith('https://') && url?.hostname && !url.username && !url.password
      && !/[?#\s\\]/.test(quote.source), 'Use a source name or a public HTTPS URL without credentials, query or fragment.');
  }
  check(category === 'flights' ? quote.roomType === '' : quote.baggage === '');
  check(taxChoices.includes(quote.taxes));
  check(quote.people === null || (Number.isSafeInteger(quote.people) && quote.people > 0));
  check(quote.currency === '' || currencies.has(quote.currency), 'Use a valid three-letter currency.');
  check(amount(quote.totalMinor) && (quote.totalMinor === null || quote.currency), 'Check the total and currency.');
  for (const date of [quote.startDate, quote.endDate]) {
    if (date !== '') endDateFor(date, 1);
  }
  check(!quote.startDate || !quote.endDate || quote.startDate <= quote.endDate, 'Check the travel dates.');
}

export function quoteStatus(quote, category, now = Date.now()) {
  const missing = [];
  const extra = category === 'flights' ? 'baggage' : 'roomType';
  for (const key of ['offer', 'currency', 'startDate', 'endDate', 'people', extra, 'cancellation', 'conditions']) {
    if (!quote[key]) missing.push(terms[key]);
  }
  if (!quote.source) missing.push('Source');
  if (!quote.expiresAt) missing.push('Expiry');
  if (quote.totalMinor === null) missing.push('Total');
  if (quote.taxes !== 'included') missing.push('Total including taxes and fees');
  const expired = Boolean(quote.expiresAt && Date.parse(quote.expiresAt) <= now)
    || Boolean(quote.startDate && quote.startDate < new Date(now).toISOString().slice(0, 10));
  return { missing, expired };
}

function scenarioOf(list, scenarioId) {
  const scenario = list.scenarios.find(item => item.scenarioId === scenarioId);
  check(scenario, 'This scenario no longer exists.');
  return scenario;
}

function monitorOf(list, monitorId) {
  const monitor = list.monitors?.find(item => item.monitorId === monitorId);
  check(monitor, 'Choose an existing price monitor.');
  return monitor;
}

export function validateMonitors(list) {
  if (!Object.hasOwn(list, 'monitors')) return;
  check(Array.isArray(list.monitors));
  const seen = new Set();
  for (const m of list.monitors) {
    requireFields(m, ['monitorId', 'scenarioId', 'label', 'category', 'currency', 'destination', 'thresholdMinor',
      'paused', 'quotes', 'alerts', 'referenceId', 'failedAt']);
    check(!seen.has(validateId(m.monitorId)));
    seen.add(m.monitorId);
    scenarioOf(list, m.scenarioId);
    requiredText(m.label, 150);
    requiredText(m.destination, 150);
    check(['flights', 'accommodation'].includes(m.category) && currencies.has(m.currency));
    check(amount(m.thresholdMinor) && typeof m.paused === 'boolean');
    if (m.failedAt !== '') timestamp(m.failedAt);
    check(Array.isArray(m.quotes) && Array.isArray(m.alerts));
    const quotes = new Map();
    let previous = '';
    for (const q of m.quotes) {
      validateQuote(q, m.category);
      check(!seen.has(q.quoteId) && q.checkedAt >= previous);
      previous = q.checkedAt;
      seen.add(q.quoteId);
      quotes.set(q.quoteId, q);
    }
    if (m.referenceId !== null) {
      const reference = quotes.get(m.referenceId);
      check(reference && reference.currency === m.currency
        && !quoteStatus(reference, m.category, Date.parse(reference.checkedAt)).missing.length);
    }
    const totals = new Set();
    for (const quoteId of m.alerts) {
      const q = quotes.get(quoteId);
      check(q && m.referenceId && q.currency === m.currency && q.totalMinor !== null
        && m.thresholdMinor !== null && q.totalMinor <= m.thresholdMinor && !totals.has(q.totalMinor));
      totals.add(q.totalMinor);
    }
  }
}

function update(list, monitor) {
  const next = { ...list, monitors: list.monitors.map(m => m.monitorId === monitor.monitorId ? monitor : m) };
  validateMonitors(next);
  return next;
}

export function startMonitor(list, scenarioId, { category, label, thresholdMinor }) {
  const s = scenarioOf(list, scenarioId);
  check(!s.archived, 'Restore the scenario first.');
  const monitor = {
    monitorId: id(), scenarioId, category, label: requiredText(label, 150), currency: s.currency,
    destination: s.destination, thresholdMinor, paused: false, quotes: [], alerts: [], referenceId: null, failedAt: '',
  };
  const next = { ...list, monitors: [...(list.monitors ?? []), monitor] };
  validateMonitors(next);
  return next;
}

export function pauseMonitor(list, monitorId, paused) {
  return update(list, { ...monitorOf(list, monitorId), paused });
}

export function deleteMonitor(list, monitorId) {
  const monitor = monitorOf(list, monitorId);
  return { ...list, monitors: list.monitors.filter(m => m !== monitor) };
}

function active(list, monitorId) {
  const m = monitorOf(list, monitorId);
  check(!m.paused && !scenarioOf(list, m.scenarioId).archived, 'Resume monitoring before recording a check.');
  return m;
}

export function recordFailure(list, monitorId, now = Date.now()) {
  return update(list, { ...active(list, monitorId), failedAt: new Date(now).toISOString() });
}

function compare(m, s, quote, now) {
  const issues = [];
  const { missing, expired } = quoteStatus(quote, m.category, now);
  if (missing.length) issues.push('Incomplete · ' + missing.join(', '));
  if (expired) issues.push('Offer expired.');
  if (Date.parse(quote.checkedAt) > now) issues.push('Check time is in the future.');
  if (s.destination !== m.destination) issues.push('Scenario destination changed.');
  if (s.people !== quote.people) issues.push('Group size differs from the scenario.');
  if (quote.currency !== s.currency || m.currency !== s.currency) issues.push('Currency differs from the scenario or target.');
  if ((s.startDate && quote.startDate !== s.startDate)
    || (quote.startDate && quote.endDate !== endDateFor(quote.startDate, s.days))) {
    issues.push('Travel dates or duration differ from the scenario.');
  }
  // Compare against the first usable observation, even after that offer expires.
  const reference = m.quotes.find(q => q.quoteId === m.referenceId);
  if (reference) {
    for (const [key, label] of Object.entries(terms)) {
      if (reference[key] !== quote[key]) issues.push(label + ' differs from the reference.');
    }
  }
  return { issues, reference };
}

export function recordQuote(list, monitorId, input, now = Date.now()) {
  const m = active(list, monitorId);
  requireFields(input, fields);
  const quote = { ...input, quoteId: id() };
  validateQuote(quote, m.category);
  if (m.quotes.some(q => fields.every(key => q[key] === quote[key]))) return list;
  check(Date.parse(quote.checkedAt) <= now && quote.checkedAt >= (m.quotes.at(-1)?.checkedAt ?? '')
    && (!m.failedAt || quote.checkedAt > m.failedAt), 'Use a check time after the previous attempt and no later than now.');
  const { issues } = compare(m, scenarioOf(list, m.scenarioId), quote, now);
  const next = { ...m, quotes: [...m.quotes, quote], failedAt: '' };
  if (!issues.length) {
    next.referenceId ??= quote.quoteId;
    const alerted = new Set(m.alerts);
    const repeated = m.quotes.some(q => alerted.has(q.quoteId) && q.totalMinor === quote.totalMinor);
    if (!repeated && m.thresholdMinor !== null && quote.totalMinor <= m.thresholdMinor) {
      next.alerts = [...m.alerts, quote.quoteId];
    }
  }
  return update(list, next);
}

export function quoteReview(list, monitorId, now = Date.now()) {
  const monitor = monitorOf(list, monitorId);
  const scenario = scenarioOf(list, monitor.scenarioId);
  const latest = monitor.quotes.at(-1);
  const { issues, reference } = latest ? compare(monitor, scenario, latest, now) : { issues: ['No quote recorded.'] };
  if (monitor.failedAt) issues.push('Check failed. Record a new successful check.');
  if (monitor.paused || scenario.archived) issues.push('Monitoring paused.');
  const savingsMinor = !issues.length && reference && reference !== latest ? reference.totalMinor - latest.totalMinor : null;
  if (scenario.packageMinor !== null) issues.push('Switch to separate scenario estimates before updating one category.');
  const previousMinor = scenario.costs[monitor.category];
  const approval = !issues.length && reference && latest.totalMinor !== previousMinor ? {
    monitorId, scenarioRevision: scenario.revisionId, quoteId: latest.quoteId, listRevision: list.revision,
  } : null;
  return { latest, reference, issues, savingsMinor, previousMinor, approval };
}
