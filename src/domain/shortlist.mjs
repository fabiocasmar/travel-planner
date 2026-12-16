import { selectPreferences } from './preferences.mjs';
import { requireFields, requiredText, validateId } from './validation.mjs';

export const scopeKeys = ['departureCity', 'departureAirports', 'interests', 'accessibility', 'transport', 'pace'];
const standardRules = { noOvernight: false, stepFree: false, withinBudget: false, additional: '' };
const descriptions = ['window', 'departure', 'interests', 'accessibility', 'transport', 'pace', 'seasonal', 'restrictions', 'tradeoff'];
const fields = ['destination', ...descriptions, 'overnight', 'stepFree', 'currency', 'estimateMinor', 'source', 'checkedOn'];
const manualFields = [...fields, 'reviewed', 'meetsAdditional'];
const statuses = ['considering', 'saved', 'dismissed'];
const currencies = new Set(Intl.supportedValuesOf('currency'));
const validAmount = amount => Number.isSafeInteger(amount) && amount >= 0;

function check(valid, message = 'Invalid shortlist details.') {
  if (!valid) throw new TypeError(message);
}

function allow(record, keys) {
  check(record && Object.getPrototypeOf(record) === Object.prototype && Object.keys(record).every(key => keys.includes(key)),
    'Unexpected details. Check the allowed fields.');
}

function text(value, length = 500) {
  check(typeof value === 'string' && value.length <= length, 'Invalid or oversized description.');
  return value.trim();
}

function validateRequest(request) {
  requireFields(request, ['schemaVersion', 'kind', 'requestId', 'brief', 'preferences', 'window', 'budget', 'rules']);
  check(request.schemaVersion === 1 && request.kind === 'destination-brief');
  validateId(request.requestId);
  text(request.brief, 2000);
  text(request.window, 200);
  allow(request.preferences, scopeKeys);
  for (const value of Object.values(request.preferences)) requiredText(value, 500);
  if (request.budget !== null) {
    requireFields(request.budget, ['currency', 'limitMinor']);
    check(currencies.has(request.budget.currency) && validAmount(request.budget.limitMinor), 'Choose a trip budget first.');
  }
  const rules = request.rules;
  requireFields(rules, Object.keys(standardRules));
  check([rules.noOvernight, rules.stepFree, rules.withinBudget].every(value => typeof value === 'boolean'));
  text(rules.additional);
  check(!rules.withinBudget || request.budget, 'Include the trip budget to enforce a spending limit.');
  return request;
}

export function createRequest(trip, { brief = '', selected = [], preferences = {}, rules = {} } = {}) {
  check(Array.isArray(selected) && selected.every(key => [...scopeKeys, 'window', 'budget'].includes(key)));
  const window = trip.planning?.timeWindow;
  return validateRequest({
    schemaVersion: 1, kind: 'destination-brief', requestId: crypto.randomUUID(),
    brief: text(brief, 2000),
    preferences: selectPreferences(preferences, selected.filter(key => scopeKeys.includes(key))),
    window: selected.includes('window') ? requiredText(window, 200) : '',
    budget: selected.includes('budget') ? { currency: trip.currency, limitMinor: trip.budgetMinor } : null,
    rules: { ...standardRules, ...rules, additional: text(rules.additional ?? '') },
  });
}

export function emptyShortlist(tripId) {
  return { tripId: validateId(tripId), revision: null, request: null, candidates: [] };
}

export function setRequest(list, request) {
  return validateShortlist({
    ...list, request: structuredClone(validateRequest(request)),
    candidates: list.candidates.map(item => ({ ...item, meetsAdditional: false })),
  });
}

function validateSource(item) {
  const { source, checkedOn, reviewed } = item;
  if (source) {
    let link;
    try { link = new URL(source); } catch { /* Show an actionable validation error below. */ }
    check(source.startsWith('https://') && link?.hostname.includes('.') && !link.username && !link.password && !/[?#\s\\]/.test(source),
      'Use a public HTTPS source without login details, query or fragment.');
  }
  if (checkedOn) {
    const date = new Date(checkedOn);
    check(/^\d{4}-\d{2}-\d{2}$/.test(checkedOn) && checkedOn >= '0001'
      && Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === checkedOn
      && checkedOn <= new Date().toISOString().slice(0, 10), 'Enter a valid date checked, today or earlier.');
  }
  check(typeof reviewed === 'boolean' && (!reviewed || (source && checkedOn)),
    'Add the source and date you checked before marking details as reviewed.');
}

function candidate(input, origin, previous) {
  allow(input, origin === 'suggestion' ? fields : manualFields);
  const item = {
    candidateId: previous?.candidateId ?? crypto.randomUUID(),
    origin: previous?.origin ?? origin, status: previous?.status ?? 'considering',
    destination: requiredText(input.destination, 150),
    ...Object.fromEntries(descriptions.map(key => [key, text(input[key] ?? '')])),
    overnight: input.overnight ?? 'unknown', stepFree: input.stepFree ?? 'unknown',
    currency: text(input.currency ?? '', 3).toUpperCase(), estimateMinor: input.estimateMinor ?? null,
    source: text(input.source ?? '', 1000), checkedOn: text(input.checkedOn ?? '', 10),
    reviewed: input.reviewed ?? false, meetsAdditional: input.meetsAdditional ?? false,
  };
  for (const answer of [item.overnight, item.stepFree]) check(['unknown', 'yes', 'no'].includes(answer));
  check(!item.currency || currencies.has(item.currency), 'Choose a valid currency code.');
  check(item.estimateMinor === null || (item.currency && validAmount(item.estimateMinor)), 'Enter an estimate with currency.');
  validateSource(item);
  check(typeof item.meetsAdditional === 'boolean' && (!item.meetsAdditional || item.reviewed),
    'Review the source before confirming additional requirements.');
  return item;
}

export function validateShortlist(list) {
  requireFields(list, ['tripId', 'revision', 'request', 'candidates']);
  validateId(list.tripId);
  if (list.revision !== null) validateId(list.revision);
  if (list.request !== null) validateRequest(list.request);
  check(Array.isArray(list.candidates) && list.candidates.length <= 200, 'Keep up to 200 options per trip.');
  const keys = new Set();
  const ids = new Set();
  for (const item of list.candidates) {
    requireFields(item, ['candidateId', 'origin', 'status', ...manualFields]);
    const { candidateId, origin, status, ...input } = item;
    check(!ids.has(validateId(candidateId)) && ['manual', 'suggestion'].includes(origin) && statuses.includes(status));
    const normalized = candidate(input, 'manual', item);
    check(manualFields.every(key => normalized[key] === item[key]));
    check(!item.meetsAdditional || list.request?.rules.additional);
    const key = JSON.stringify([item.destination, item.window]).normalize().toLowerCase();
    check(!keys.has(key), 'This destination and travel window already exist. Edit the existing option.');
    keys.add(key);
    ids.add(candidateId);
  }
  return list;
}

export function upsertCandidate(list, input, id) {
  const previous = list.candidates.find(item => item.candidateId === id);
  check(!id || previous, 'Option no longer available.');
  const next = candidate(input, 'manual', previous);
  return validateShortlist({ ...list, candidates: previous
    ? list.candidates.map(item => item === previous ? next : item)
    : [...list.candidates, next] });
}

export function importSuggestions(list, response) {
  requireFields(response, ['schemaVersion', 'kind', 'requestId', 'candidates']);
  check(list.request && response.schemaVersion === 1 && response.kind === 'destination-options'
    && response.requestId === list.request.requestId, 'Use suggestions for the current comparison request.');
  check(Array.isArray(response.candidates) && response.candidates.length && response.candidates.length <= 20,
    'Supply 1–20 options. If none fit, add a destination manually or clarify the departure point and dates.');
  const options = response.candidates.map(input => candidate(input, 'suggestion'));
  return validateShortlist({ ...list, candidates: [...list.candidates, ...options] });
}

export function assessCandidate(request, item) {
  const { rules = standardRules, budget } = request ?? {};
  const blockers = [];
  const remainingMinor = budget && item.estimateMinor != null && budget.currency === item.currency
    ? budget.limitMinor - item.estimateMinor : null;
  if (rules.noOvernight && item.overnight !== 'no') blockers.push('A journey without overnight transfers is required.');
  if (rules.stepFree && item.stepFree !== 'yes') blockers.push('Step-free access is required.');
  if (rules.withinBudget && (remainingMinor === null || remainingMinor < 0)) {
    blockers.push(remainingMinor === null ? 'An estimate in the budget currency is required.' : 'Over budget.');
  }
  if (rules.additional && !item.meetsAdditional) blockers.push('Check the additional requirements.');
  if (Object.values(rules).some(Boolean) && !item.reviewed) blockers.push('Review the conditions and price at a dated source.');
  return { blockers, remainingMinor };
}

export function changeStatus(list, id, status) {
  const item = list.candidates.find(entry => entry.candidateId === id);
  check(item && statuses.includes(status));
  if (status === 'saved') {
    const { blockers } = assessCandidate(list.request, item);
    check(!blockers.length, blockers.join(' '));
  }
  return { ...list, candidates: list.candidates.map(entry => entry === item ? { ...entry, status } : entry) };
}

export function savedCandidates(list) {
  return structuredClone(validateShortlist(list).candidates.filter(item =>
    item.status === 'saved' && !assessCandidate(list.request, item).blockers.length));
}
