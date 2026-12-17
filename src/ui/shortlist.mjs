import { calendarDate, feedback, t } from '../i18n/language.mjs';
import { site } from './site.mjs';
import { preferenceLabels } from '../domain/preferences.mjs';
import { parseAmount } from '../domain/trips.mjs';
import {
  assessCandidate, changeStatus, createRequest, importSuggestions, scopeKeys, setRequest, upsertCandidate,
} from '../domain/shortlist.mjs';
import { loadShortlist, saveShortlist } from '../storage/shortlist.mjs';
import { button, decimal, editor, el, field, money, select } from './controls.mjs';

const rules = () => ({
  noOvernight: t('Exclude overnight transfers'), stepFree: t('Require step-free access'), withinBudget: t('Stay within budget'),
});
const options = () => [['unknown', t('Unknown')], ['yes', t('Yes')], ['no', t('No')]];
const descriptions = () => ({
  window: t('Travel window'), departure: t('Departure point'), interests: t('Interests'), accessibility: t('Access details'),
  transport: t('Transport'), pace: t('Pace'), tradeoff: t('Trade-offs'), restrictions: t('Restrictions'), seasonal: t('Seasonal information'),
});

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
    area(t('Comparison brief'), 'brief', old?.brief),
    el('p', t('Describe your ideal break without naming a destination. Put firm requirements in the controls below.'), 'wide'),
    el('h3', t('Choose what to include'), 'wide'),
    el('p', t('Only selected details join this brief. Add missing details in Trip preferences or Edit trip.'), 'wide'),
  ];
  let values = {};
  try {
    values = preferences.getTrip(trip.tripId);
  } catch {
    fields.push(el('p', t('Trip preferences unavailable. Enter any details you want to include in the brief.'), 'wide notice'));
  }
  const available = scopeKeys.filter(key => values[key]);
  for (const key of available) {
    fields.push(checkbox(t(preferenceLabels[key]) + ' · ' + values[key], key, old?.preferences[key] === values[key]));
  }
  const window = trip.planning?.timeWindow;
  if (window) {
    available.push('window');
    fields.push(checkbox(t('Travel window · ') + window, 'window', old?.window === window));
  }
  if (trip.budgetMinor != null) {
    available.push('budget');
    fields.push(checkbox(t('Budget · ') + money(trip.budgetMinor, trip.currency), 'budget',
      old?.budget?.currency === trip.currency && old.budget.limitMinor === trip.budgetMinor));
  }
  fields.push(el('h3', t('Strict requirements'), 'wide'));
  for (const [key, label] of Object.entries(rules())) fields.push(checkbox(label, key, old?.rules[key]));
  fields.push(area(t('Additional requirements'), 'additional', old?.rules.additional),
    el('p', t('Strict requirements block saving until you check a dated source. Changing criteria resets additional checks.'), 'wide'));
  editor(t('Comparison criteria'), t('Save criteria'), fields, data => {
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
  const currency = field(t('Estimate currency'), 'currency', item?.currency || list.request?.budget?.currency, { maxLength: 3 });
  currency.querySelector('input').setAttribute('list', 'currencies');
  const fields = [field(t('Destination'), 'destination', item?.destination, { required: true, maxLength: 150 })];
  for (const [key, label] of Object.entries(descriptions())) {
    fields.push(field(label, key, item?.[key], { maxLength: 500 }));
  }
  fields.push(
    select(t('Overnight transfers'), 'overnight', options(), item?.overnight),
    select(t('Step-free access'), 'stepFree', options(), item?.stepFree),
    currency, field(t('Estimated total'), 'amount', decimal(item?.estimateMinor, item?.currency), { inputMode: 'decimal' }),
    field(t('Public source URL'), 'source', item?.source, { type: 'url', maxLength: 1000 }),
    field(t('Date checked'), 'checkedOn', item?.checkedOn, { type: 'date' }),
    el('p', t('Use a public HTTPS page without login or tracking details. Recheck the evidence after edits.'), 'wide'),
    checkbox(t('I checked the price and conditions at this source'), 'reviewed'),
  );
  const additional = list.request?.rules.additional;
  if (additional) fields.push(checkbox(t('I verified this option meets · ') + additional, 'meetsAdditional'));
  editor(item ? t('Edit option') : t('Add destination'), item ? t('Update option') : t('Add to comparison'), fields, data => {
    const { amount, currency, reviewed, meetsAdditional, ...details } = data;
    const code = currency.trim().toUpperCase();
    return save(upsertCandidate(list, {
      ...details, currency: code, estimateMinor: amount.trim() ? parseAmount(amount, code) : null,
      reviewed: !!reviewed, meetsAdditional: !!meetsAdditional,
    }, item?.candidateId));
  });
}

function preview(request) {
  editor(t('Review request'), t('Close'), [
    el('p', t('Only copy this request if you want to share it. Review personal details first. Nothing is sent automatically.'), 'wide'),
    area(t('Request JSON'), 'request', JSON.stringify(request, null, 2), true),
    el('p', t('Ask for 1–20 destinations in this response format. Keep the request ID and give each candidate a destination name using the destination field.'), 'wide'),
    area(t('Response format'), 'format', JSON.stringify({
      schemaVersion: 1, kind: 'destination-options', requestId: request.requestId,
      candidates: [],
    }, null, 2), true),
    el('p', t('Optional text fields include window, departure, interests, accessibility, transport, pace, tradeoff, seasonal and restrictions. Use yes, no or unknown for overnight and stepFree.'), 'wide'),
    el('p', t('Use currency and estimateMinor for total cost in minor units. Include a public HTTPS source and checkedOn date (YYYY-MM-DD) when available. Leave uncertain details out.'), 'wide'),
  ], () => {});
}

function importOptions(list, save) {
  editor(t('Import suggestions'), t('Add suggestions'), [
    el('p', t('Paste the response for this request. All options start unconfirmed. You decide which to save.'), 'wide'),
    area(t('Response JSON'), 'response'),
  ], ({ response }) => {
    let data;
    try { data = JSON.parse(response); } catch { throw new Error(t('Paste a valid JSON response.')); }
    return save(importSuggestions(list, data));
  });
}

function context(request) {
  const panel = el('section');
  if (!request) return panel;
  const { brief, preferences, window, budget, rules: strict } = request;
  const selected = Object.entries(preferences).map(([key, value]) => t(preferenceLabels[key]) + ' · ' + value);
  if (window) selected.push(t('Window · ') + window);
  if (budget) selected.push(t('Budget · ') + money(budget.limitMinor, budget.currency));
  const requirements = Object.keys(rules()).filter(key => strict[key]).map(key => rules()[key]);
  if (strict.additional) requirements.push(strict.additional);
  if (brief) panel.append(el('p', brief, 'notes'));
  if (selected.length) panel.append(el('p', selected.join(' • ')),
    el('small', t('Saved criteria stay fixed. Edit criteria to use updated preferences or budget.')));
  if (requirements.length) panel.append(el('p', t('Required · ') + requirements.join(' • '), 'notice'));
  return panel;
}

function card(list, item, save, update) {
  const { blockers, remainingMinor } = assessCandidate(list.request, item);
  const panel = el('article', null, 'comparison');
  panel.setAttribute('aria-label', [item.destination, item.window].filter(Boolean).join(' · '));
  const status = item.status === 'saved' && blockers.length ? t('Saved · Currently excluded')
    : { saved: t('Saved'), dismissed: t('Dismissed'), considering: t('Considering') }[item.status];
  panel.append(el('h3', item.destination), el('strong', status),
    el('small', item.origin === 'manual' ? t('Traveler entry') : t('Imported suggestion')));
  if (item.status === 'dismissed') {
    panel.append(el('p', item.window || t('Dates open')), button(t('Reconsider'), () => update(item, 'considering')));
    return panel;
  }
  const price = item.estimateMinor === null ? t('Cost unknown') : money(item.estimateMinor, item.currency) + t(' estimated');
  panel.append(el('p', price));
  if (remainingMinor !== null) {
    panel.append(el('strong', money(Math.abs(remainingMinor), item.currency) + (remainingMinor < 0 ? t(' over budget') : t(' remaining'))));
  } else if (list.request?.budget) {
    panel.append(el('small', t('Supply an estimate in the budget currency to compare cost.')));
  }
  const preferences = list.request?.preferences ?? {};
  for (const [key, label] of Object.entries(descriptions())) {
    const wanted = key === 'departure' ? [preferences.departureCity, preferences.departureAirports].filter(Boolean).join(' · ')
      : key === 'window' ? list.request?.window : preferences[key];
    if (!item[key] && !wanted && !['window', 'restrictions', 'tradeoff'].includes(key)) continue;
    panel.append(el('p', label + ' · ' + (item[key] || t('Unknown'))));
    if (wanted) panel.append(el('small', t('Requested · ') + wanted));
    if (key === 'seasonal') panel.append(el('small', t('No live forecast')));
  }
  panel.append(
    el('p', t('Overnight transfers · ') + t(item.overnight) + t(' • Step-free access · ') + t(item.stepFree)),
    el('small', item.reviewed ? t('Price and conditions reviewed by traveler') : t('Unconfirmed price and conditions')),
    el('small', item.source || t('No source')),
    el('small', item.checkedOn ? (item.reviewed ? t('Checked · ') : t('Reported date · ')) + calendarDate(item.checkedOn) : t('Date checked unknown')),
  );
  if (blockers.length) panel.append(el('p', blockers.map(key => t(key)).join(' '), 'notice'));
  const actions = el('div', null, 'actions tools');
  const keep = button(t('Save candidate'), () => update(item, 'saved'), '');
  keep.disabled = !!blockers.length;
  if (item.status !== 'saved') actions.append(keep);
  actions.append(button(t('Edit destination'), () => editCandidate(list, save, item)),
    button(t('Dismiss'), () => update(item, 'dismissed'), 'quiet'));
  panel.append(actions);
  return panel;
}

function openComparison(trip, preferences) {
  const dialog = el('dialog', null, 'shortlist');
  dialog.setAttribute('aria-label', t('Compare destinations'));
  const heading = el('div', null, 'row');
  heading.append(el('h2', t('Compare destinations')), button(t('Close'), () => dialog.close()));
  const error = el('p', null, 'error');
  error.role = 'alert';
  error.hidden = true;
  const content = el('div');
  dialog.append(heading, el('p', t('Compare options before choosing a plan. This private list stays ') + site.privateLocation + t(' and is excluded from trip backups. No live checks are performed.')), error, content);
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();

  function report(cause) {
    error.textContent = feedback(cause.message) || t('Could not read the shortlist.');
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
    actions.append(button(list.request ? t('Edit criteria') : t('Set criteria'), () => criteria(trip, preferences, list, save)),
      button(t('Add destination'), () => editCandidate(list, save), ''));
    if (list.request) actions.append(button(t('Review request'), () => preview(list.request)),
      button(t('Import suggestions'), () => importOptions(list, save)));
    content.replaceChildren(context(list.request), actions);
    if (!list.candidates.length) {
      content.append(el('p', t('No destinations yet. Without travel options and dates there is nothing to compare. Add a destination yourself or set criteria and import suggestions.')));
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
  return button(t('Compare destinations'), () => openComparison(trip, preferences));
}
