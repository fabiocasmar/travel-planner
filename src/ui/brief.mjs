import { decimalInput, feedback, t } from '../i18n/language.mjs';
import { historyAssumption, historyControls } from './history.mjs';
import { createBriefRequest, offlineBrief, proposalFromBrief } from '../domain/brief.mjs';
import { preferenceLabels } from '../domain/preferences.mjs';
import { modes } from '../domain/transport.mjs';
import { parseAmount } from '../domain/trips.mjs';
import { button, el, field, money } from './controls.mjs';

function renderPlan(output, reply) {
  const price = value => value == null ? t('Price unknown') : money(value, reply.currency);
  output.replaceChildren(el('h3', t('Starting plan')));
  for (const day of reply.days) {
    const card = el('section', null, 'comparison');
    card.append(el('h3', t('Day ') + (day.offset + 1)));
    for (const visit of day.visits) {
      if (visit.travelMinutes != null) {
        const mode = modes.find(item => item.id === visit.mode)?.label;
        card.append(el('small', t(mode) + ' · ' + visit.travelMinutes + t(' min · ') +
          visit.walkingMinutes + t(' min walking · ') + price(visit.fareMinor)));
      }
      const duration = visit.durationMinutes == null ? t('Duration unknown') : visit.durationMinutes + t(' min');
      card.append(el('p', [visit.name, visit.city, duration, price(visit.estimateMinor)]
        .filter(Boolean).join(' · ')));
      if (visit.breakMinutes) card.append(el('small', t('Rest · ') + visit.breakMinutes + t(' min')));
    }
    output.append(card);
  }
  output.append(el('h3', t('Assumptions')));
  for (const line of reply.assumptions) output.append(el('p', feedback(line)));
  if (reply.questions.length) output.append(el('h3', t('Optional questions')));
  for (const question of reply.questions) output.append(el('p', feedback(question)));
}

function openBrief(trip, preferences, review, storage) {
  const dialog = el('dialog');
  dialog.setAttribute('aria-label', t('Plan from a brief'));
  const form = el('form');
  form.autocomplete = 'off';
  const intro = el('div', null, 'row');
  intro.append(el('h2', t('Plan from a brief')), button(t('Close'), () => dialog.close(), 'quiet'));
  const brief = el('label', t('Trip brief'));
  const text = el('textarea');
  Object.assign(text, { name: 'brief', rows: 3, maxLength: 1500, required: true,
    placeholder: t('A few days by the coast with short walks and local food') });
  brief.append(text);
  form.append(intro, el('p', t('Offline suggestions use simple rules. No message is sent to an AI service.')),
    el('p', t('Describe the trip. Dates and a budget can wait.')), brief);

  let selectedFields = {};
  try {
    selectedFields = preferences.getTrip(trip.tripId);
  } catch {
    form.append(el('p', t('Trip preferences are unavailable. Continue without them.')));
  }
  const choices = ['interests', 'pace', 'transport', 'meals'].filter(key => Object.hasOwn(selectedFields, key));
  if (choices.length) {
    form.append(el('h3', t('Include trip preferences')));
    for (const key of choices) {
      const value = selectedFields[key];
      const label = el('label', null, 'choice');
      const checkbox = el('input');
      Object.assign(checkbox, { type: 'checkbox', name: 'include', value: key });
      label.append(checkbox, el('span', t(preferenceLabels[key]) + ' · ' + value));
      form.append(label);
    }
  }
  const answers = el('div', null, 'fields');
  answers.append(field(t('Days (optional)'), 'days', '', { type: 'number', min: 1, max: trip.startDate ? trip.days.length : 36600 }),
    field(t('Destination (optional)'), 'place', '', { maxLength: 150 }));
  if (trip.currency) answers.append(field(t('Estimate per lunch · ') + trip.currency, 'meal', '', { inputMode: 'decimal' }));
  const result = el('div');
  result.setAttribute('aria-live', 'polite');
  const revise = field(t('Refine this plan'), 'refine', '', {
    maxLength: 1000, placeholder: t('Less walking, longer rests or more art'),
  });
  revise.hidden = true;
  const error = el('p', null, 'error');
  error.role = 'alert';
  error.hidden = true;
  function report(cause) {
    error.textContent = feedback(cause.message) || t('Could not open this plan.');
    error.hidden = false;
    error.scrollIntoView({ block: 'nearest' });
  }

  const actions = el('div', null, 'actions tools');
  const suggest = el('button', t('Suggest a plan'));
  suggest.type = 'submit';
  let proposal, allowed, generation = 0;
  const openReview = button(t('Review in planner'), async () => {
    if (!proposal) return;
    openReview.disabled = true;
    try {
      await review.review(proposal, {
        allowed,
        onDecision: decision => { if (decision === 'approved') dialog.close(); },
      });
    } catch (cause) {
      report(cause);
    } finally {
      openReview.disabled = false;
    }
  });
  openReview.hidden = true;
  actions.append(suggest, openReview);
  function invalidate() {
    generation++;
    proposal = null;
    allowed = undefined;
    result.replaceChildren();
    openReview.hidden = true;
    error.hidden = true;
  }

  const history = historyControls(trip, storage, invalidate, report);
  form.append(answers, history.panel, result, revise, actions, error);
  form.oninput = event => {
    invalidate();
    history.changed(event.target);
  };
  form.onsubmit = async event => {
    event.preventDefault();
    const token = ++generation;
    const data = new FormData(form);
    try {
      const request = createBriefRequest(trip, {
        brief: text.value, refinement: data.get('refine'), destination: data.get('place'),
        days: data.get('days') ? Number(data.get('days')) : undefined,
        mealEstimateMinor: data.get('meal') ? parseAmount(decimalInput(data.get('meal')), trip.currency) : null,
        preferences: selectedFields, selected: data.getAll('include'),
      });
      const selection = history.selection();
      const reply = selection ? await selection.grant.suggest(request, selection.selected, t, historyAssumption)
        : offlineBrief(request, t);
      if (token !== generation || !dialog.open) return;
      allowed = selection?.grant.allowed;
      proposal = proposalFromBrief(trip, request, reply, crypto.randomUUID());
      renderPlan(result, reply);
      revise.hidden = false;
      openReview.hidden = false;
      suggest.textContent = t('Revise plan');
      error.hidden = true;
      result.scrollIntoView({ block: 'start' });
    } catch (cause) {
      if (token !== generation) return;
      invalidate();
      report(cause);
    }
  };
  dialog.append(form);
  dialog.onclose = () => { history.close(); dialog.remove(); };
  document.body.append(dialog);
  dialog.showModal();
  text.focus();
}

export function briefButton(trip, preferences, review, storage) {
  return button(t('Plan from a brief'), () => openBrief(trip, preferences, review, storage));
}
