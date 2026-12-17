import { site } from './site.mjs';
import { preferenceLabels } from '../domain/preferences.mjs';
import { parseAmount } from '../domain/trips.mjs';
import {
  assessCandidate, changeStatus, createRequest, importSuggestions, scopeKeys, setRequest, upsertCandidate,
} from '../domain/shortlist.mjs';
import { loadShortlist, saveShortlist } from '../storage/shortlist.mjs';
import { button, decimal, editor, el, field, money, select } from './controls.mjs';

const rules = {
  noOvernight: 'Exclude overnight transfers', stepFree: 'Require step-free access', withinBudget: 'Stay within budget',
};
const options = [['unknown', 'Unknown'], ['yes', 'Yes'], ['no', 'No']];
const descriptions = {
  window: 'Travel window', departure: 'Departure point', interests: 'Interests', accessibility: 'Access details',
  transport: 'Transport', pace: 'Pace', tradeoff: 'Trade-offs', restrictions: 'Restrictions', seasonal: 'Seasonal information',
};

function checkbox(label, name, checked = false) {
  const wrapper = field(label, name, 'yes', { type: 'checkbox', checked });
  wrapper.className = 'choice wide';
  wrapper.prepend(wrapper.lastChild);
  return wrapper;
}

function area(label, name, value = '', readOnly = false) {
  const wrapper = el('label', label, 'wide');
  const control = el('textarea');
  Object.assign(control, { name, value, readOnly, rows: readOnly ? 8 : 3,
    maxLength: name === 'brief' ? 2000 : name === 'additional' ? 500 : 100000 });
  wrapper.append(control);
  return wrapper;
}

function criteria(trip, preferences, list, save) {
  const old = list.request;
  const fields = [
    area('Comparison brief', 'brief', old?.brief),
    el('p', 'Describe your ideal break without naming a destination. Put firm requirements in the controls below.', 'wide'),
    el('h3', 'Choose what to include', 'wide'),
    el('p', 'Only selected details join this brief. Add missing details in Trip preferences or Edit trip.', 'wide'),
  ];
  let values = {};
  try {
    values = preferences.getTrip(trip.tripId);
  } catch {
    fields.push(el('p', 'Trip preferences unavailable. Enter any details you want to include in the brief.', 'wide notice'));
  }
  const available = scopeKeys.filter(key => values[key]);
  for (const key of available) {
    fields.push(checkbox(preferenceLabels[key] + ' · ' + values[key], key, old?.preferences[key] === values[key]));
  }
  const window = trip.planning?.timeWindow;
  if (window) {
    available.push('window');
    fields.push(checkbox('Travel window · ' + window, 'window', old?.window === window));
  }
  if (trip.budgetMinor != null) {
    available.push('budget');
    fields.push(checkbox('Budget · ' + money(trip.budgetMinor, trip.currency), 'budget',
      old?.budget?.currency === trip.currency && old.budget.limitMinor === trip.budgetMinor));
  }
  fields.push(el('h3', 'Strict requirements', 'wide'));
  for (const [key, label] of Object.entries(rules)) fields.push(checkbox(label, key, old?.rules[key]));
  fields.push(area('Additional requirements', 'additional', old?.rules.additional),
    el('p', 'Strict requirements block saving until you check a dated source. Changing criteria resets additional checks.', 'wide'));
  editor('Comparison criteria', 'Save criteria', fields, data => {
    const request = createRequest(trip, {
      brief: data.brief, selected: available.filter(key => data[key]), preferences: values,
      rules: {
        noOvernight: !!data.noOvernight, stepFree: !!data.stepFree, withinBudget: !!data.withinBudget, additional: data.additional,
      },
    });
    return save(setRequest(list, request));
  });
}

function editCandidate(list, save, item) {
  const currency = field('Estimate currency', 'currency', item?.currency || list.request?.budget?.currency, { maxLength: 3 });
  currency.querySelector('input').setAttribute('list', 'currencies');
  const fields = [field('Destination', 'destination', item?.destination, { required: true, maxLength: 150 })];
  for (const [key, label] of Object.entries(descriptions)) {
    fields.push(field(label, key, item?.[key], { maxLength: 500 }));
  }
  fields.push(
    select('Overnight transfers', 'overnight', options, item?.overnight),
    select('Step-free access', 'stepFree', options, item?.stepFree),
    currency, field('Estimated total', 'amount', decimal(item?.estimateMinor, item?.currency), { inputMode: 'decimal' }),
    field('Public source URL', 'source', item?.source, { type: 'url', maxLength: 1000 }),
    field('Date checked', 'checkedOn', item?.checkedOn, { type: 'date' }),
    el('p', 'Use a public HTTPS page without login or tracking details. Recheck the evidence after edits.', 'wide'),
    checkbox('I checked the price and conditions at this source', 'reviewed'),
  );
  const additional = list.request?.rules.additional;
  if (additional) fields.push(checkbox('I verified this option meets · ' + additional, 'meetsAdditional'));
  editor(item ? 'Edit option' : 'Add destination', item ? 'Update option' : 'Add to comparison', fields, data => {
    const { amount, currency, reviewed, meetsAdditional, ...details } = data;
    const code = currency.trim().toUpperCase();
    return save(upsertCandidate(list, {
      ...details, currency: code, estimateMinor: amount.trim() ? parseAmount(amount, code) : null,
      reviewed: !!reviewed, meetsAdditional: !!meetsAdditional,
    }, item?.candidateId));
  });
}

function preview(request) {
  editor('Review request', 'Done', [
    el('p', 'Only copy this request if you want to share it. Review personal details first. Nothing is sent automatically.', 'wide'),
    area('Request JSON', 'request', JSON.stringify(request, null, 2), true),
    el('p', 'Ask for 1–20 destinations in this response format. Keep the request ID and give each candidate a destination name using the destination field.', 'wide'),
    area('Response format', 'format', JSON.stringify({
      schemaVersion: 1, kind: 'destination-options', requestId: request.requestId,
      candidates: [],
    }, null, 2), true),
    el('p', 'Optional text fields include window, departure, interests, accessibility, transport, pace, tradeoff, seasonal and restrictions. Use yes, no or unknown for overnight and stepFree.', 'wide'),
    el('p', 'Use currency and estimateMinor for total cost in minor units. Include a public HTTPS source and checkedOn date (YYYY-MM-DD) when available. Leave uncertain details out.', 'wide'),
  ], () => {});
}

function importOptions(list, save) {
  editor('Import suggestions', 'Add suggestions', [
    el('p', 'Paste the response for this request. All options start unconfirmed. You decide which to save.', 'wide'),
    area('Response JSON', 'response'),
  ], ({ response }) => {
    let data;
    try { data = JSON.parse(response); } catch { throw new Error('Paste a valid JSON response.'); }
    return save(importSuggestions(list, data));
  });
}

function context(request) {
  const panel = el('section');
  if (!request) return panel;
  const { brief, preferences, window, budget, rules: strict } = request;
  const selected = Object.entries(preferences).map(([key, value]) => preferenceLabels[key] + ' · ' + value);
  if (window) selected.push('Window · ' + window);
  if (budget) selected.push('Budget · ' + money(budget.limitMinor, budget.currency));
  const requirements = Object.keys(rules).filter(key => strict[key]).map(key => rules[key]);
  if (strict.additional) requirements.push(strict.additional);
  if (brief) panel.append(el('p', brief, 'notes'));
  if (selected.length) panel.append(el('p', selected.join(' • ')),
    el('small', 'Saved criteria stay fixed. Edit criteria to use updated preferences or budget.'));
  if (requirements.length) panel.append(el('p', 'Required · ' + requirements.join(' • '), 'notice'));
  return panel;
}

function card(list, item, save, update) {
  const { blockers, remainingMinor } = assessCandidate(list.request, item);
  const panel = el('article', null, 'comparison');
  panel.setAttribute('aria-label', [item.destination, item.window].filter(Boolean).join(' · '));
  const status = item.status === 'saved' && blockers.length ? 'Saved · Currently excluded'
    : { saved: 'Saved', dismissed: 'Dismissed', considering: 'Considering' }[item.status];
  panel.append(el('h3', item.destination), el('strong', status),
    el('small', item.origin === 'manual' ? 'Traveler entry' : 'Imported suggestion'));
  if (item.status === 'dismissed') {
    panel.append(el('p', item.window || 'Dates open'), button('Reconsider', () => update(item, 'considering')));
    return panel;
  }
  const price = item.estimateMinor === null ? 'Cost unknown' : money(item.estimateMinor, item.currency) + ' estimated';
  panel.append(el('p', price));
  if (remainingMinor !== null) {
    panel.append(el('strong', money(Math.abs(remainingMinor), item.currency) + (remainingMinor < 0 ? ' over budget' : ' remaining')));
  } else if (list.request?.budget) {
    panel.append(el('small', 'Supply an estimate in the budget currency to compare cost.'));
  }
  const preferences = list.request?.preferences ?? {};
  for (const [key, label] of Object.entries(descriptions)) {
    const wanted = key === 'departure' ? [preferences.departureCity, preferences.departureAirports].filter(Boolean).join(' · ')
      : key === 'window' ? list.request?.window : preferences[key];
    if (!item[key] && !wanted && !['window', 'restrictions', 'tradeoff'].includes(key)) continue;
    panel.append(el('p', label + ' · ' + (item[key] || 'Unknown')));
    if (wanted) panel.append(el('small', 'Requested · ' + wanted));
    if (key === 'seasonal') panel.append(el('small', 'No live forecast'));
  }
  panel.append(
    el('p', 'Overnight transfers · ' + item.overnight + ' • Step-free access · ' + item.stepFree),
    el('small', item.reviewed ? 'Price and conditions reviewed by traveler' : 'Unconfirmed price and conditions'),
    el('small', item.source || 'No source'),
    el('small', item.checkedOn ? (item.reviewed ? 'Checked · ' : 'Reported date · ') + item.checkedOn : 'Date checked unknown'),
  );
  if (blockers.length) panel.append(el('p', blockers.join(' '), 'notice'));
  const actions = el('div', null, 'actions tools');
  const keep = button('Save candidate', () => update(item, 'saved'), '');
  keep.disabled = !!blockers.length;
  if (item.status !== 'saved') actions.append(keep);
  actions.append(button('Edit destination', () => editCandidate(list, save, item)),
    button('Dismiss', () => update(item, 'dismissed'), 'quiet'));
  panel.append(actions);
  return panel;
}

function openComparison(trip, preferences) {
  const dialog = el('dialog', null, 'shortlist');
  dialog.setAttribute('aria-label', 'Compare destinations');
  const heading = el('div', null, 'row');
  heading.append(el('h2', 'Compare destinations'), button('Close', () => dialog.close()));
  const error = el('p', null, 'error');
  error.role = 'alert';
  error.hidden = true;
  const content = el('div');
  dialog.append(heading, el('p', 'Compare options before choosing a plan. This private list stays ' + site.privateLocation + ' and is excluded from trip backups. No live checks are performed.'), error, content);
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();

  function report(cause) {
    error.textContent = cause.message || 'Could not read the shortlist.';
    error.hidden = false;
    error.scrollIntoView({ block: 'nearest' });
  }

  async function save(next) {
    const result = await saveShortlist(next, trip.revision);
    if (dialog.open) render(result);
  }

  function render(list) {
    error.hidden = true;
    const actions = el('div', null, 'actions tools');
    actions.append(button(list.request ? 'Edit criteria' : 'Set criteria', () => criteria(trip, preferences, list, save)),
      button('Add destination', () => editCandidate(list, save), ''));
    if (list.request) actions.append(button('Review request', () => preview(list.request)),
      button('Import suggestions', () => importOptions(list, save)));
    content.replaceChildren(context(list.request), actions);
    if (!list.candidates.length) {
      content.append(el('p', 'No destinations yet. Without travel options and dates there is nothing to compare. Add a destination yourself or set criteria and import suggestions.'));
    }
    const grid = el('div', null, 'agenda');
    const update = async (item, status) => {
      try { await save(changeStatus(list, item.candidateId, status)); } catch (cause) { report(cause); }
    };
    for (const item of list.candidates) grid.append(card(list, item, save, update));
    content.append(grid);
  }
  loadShortlist(trip.tripId, trip.revision).then(render).catch(report);
}

export function shortlistButton(trip, preferences) {
  return button('Compare destinations', () => openComparison(trip, preferences));
}
