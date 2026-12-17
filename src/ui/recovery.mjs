import { calendarDate, feedback, t, travelMode } from '../i18n/language.mjs';
import { recoverySnapshot, searchRecovery } from '../domain/recovery.mjs';
import { dayRules, stopRules } from '../domain/routes.mjs';
import { button, el, field, money, select } from './controls.mjs';
import { mapView } from './routes.mjs';

function toggle(title) {
  const label = field(title, 'choice', 'yes', { type: 'checkbox' });
  label.className = 'choice';
  return label;
}

function path(trip, candidate) {
  const details = el('details');
  details.append(el('summary', t('Map and timeline')), mapView(trip, candidate.timeline));
  const stops = el('ol');
  for (const row of candidate.timeline) {
    const item = el('li');
    item.dataset.visitId = row.visitId;
    const summary = el('div');
    const leg = candidate.legs.find(leg => leg.legId === row.legId);
    if (leg) summary.append(el('small', travelMode(leg.mode) + ' · ' + leg.minutes + t(' min')));
    const stop = row.number + '. ' + row.name + ' · ' + row.start;
    summary.append(el(row.visitId === candidate.visitId ? 'strong' : 'span', stop));
    summary.append(el('small', [row.durationMinutes + t(' min visit'), row.waitMinutes && row.waitMinutes + t(' min wait'),
      row.breakMinutes && row.breakMinutes + t(' min rest'), t('Leave ') + row.departure].filter(Boolean).join(' · ')));
    item.append(summary);
    stops.append(item);
  }
  details.append(stops);
  return details;
}

function gapLabel(candidate) {
  const item = candidate.timeline[candidate.index];
  return t('Day ') + candidate.dayNumber + ' · ' + (calendarDate(candidate.date) || t('No date')) + ' · ' + item.start;
}

function card(trip, candidate, onReview, close) {
  const result = el('section', null, 'panel');
  const { index, timeline, dayId, adjustment, forecast, slackMinutes } = candidate;
  const day = trip.days.find(d => d.dayId === dayId);
  const rules = dayRules(trip, day);
  const before = timeline[index - 1]?.name || rules.origin || t('Start of day');
  const after = timeline[index + 1]?.name || rules.returnTo || t('End of day');
  const metrics = [candidate.extraTravelMinutes + t(' min travel'), candidate.extraWalkingMinutes + t(' min walking'),
    candidate.extraElapsedMinutes + t(' min elapsed')];
  const margin = slackMinutes == null ? t('No fixed deadline ahead') : slackMinutes + t(' min left');
  const price = value => trip.currency ? money(value, trip.currency) : t('Currency unknown');
  const delta = forecast.incomplete ? t('Incomplete · known change ') + price(forecast.knownDeltaMinor)
    : price(forecast.deltaMinor);
  result.append(el('strong', gapLabel(candidate)), el('p', before + ' → ' + timeline[index].name + ' → ' + after),
    el('p', t('Change · ') + metrics.join(' · ')), el('p', margin + (candidate.tight ? t(' · Tight fit') : '')),
    el('p', t('Forecast change · ') + delta), path(trip, candidate));

  const consent = toggle(t('I agree to shorten this visit'));
  if (adjustment) {
    result.append(el('p', adjustment.name + t(' · Reduce ') + adjustment.fromMinutes + t(' to ') + adjustment.toMinutes
      + t(' min and leave at ') + adjustment.departure + t('. Keep all protected rest.')), consent);
  }
  const message = el('p');
  message.setAttribute('aria-live', 'polite');
  const review = button(t('Review this option'), async () => {
    review.disabled = true;
    try {
      const options = { now: Date.now(), confirmAdjustment: consent.lastChild.checked };
      const snapshot = recoverySnapshot(trip, candidate, options);
      if (onReview) {
        await onReview(candidate, snapshot, options);
        close();
      } else {
        message.textContent = t('Ready for review. Your itinerary is unchanged.');
      }
    } catch (error) {
      message.textContent = feedback(error.message);
    } finally {
      review.disabled = Boolean(adjustment && !consent.lastChild.checked);
    }
  });
  review.disabled = Boolean(adjustment);
  consent.onchange = () => {
    message.textContent = '';
    review.disabled = !consent.lastChild.checked;
  };
  result.append(review, message);
  return result;
}

function preferenceFor(trip, preferences) {
  try {
    const pace = preferences?.getTrip(trip.tripId).pace;
    return /^(slow|relaxed|easy)$/i.test(pace) ? 'walking' : 'earliest';
  } catch {
    return 'earliest';
  }
}

function openRecovery(trip, visit, preferences, onReview) {
  const dialog = el('dialog');
  dialog.setAttribute('aria-label', t('Where else does it fit?'));
  const close = () => dialog.close();
  const heading = el('div', null, 'row');
  heading.append(el('h2', visit.name), button(t('Close'), close));
  const tie = select(t('When detours tie'), 'tie', [
    ['earliest', t('Earliest slot')], ['walking', t('Less walking')], ['slack', t('More time left')],
  ], preferenceFor(trip, preferences));
  const rest = toggle(t('Protect a 10-minute break'));
  const savedRest = stopRules(trip, visit.visitId).breakMinutes;
  const output = el('div');
  output.setAttribute('aria-live', 'polite');
  dialog.append(heading, el('p', t('Preview remaining days. Nothing is saved here.')), tie, rest);
  if (savedRest) dialog.append(el('small', t('Existing protected rest stays in place · ') + savedRest + t(' min.')));
  dialog.append(output);

  function refresh() {
    output.replaceChildren();
    try {
      const report = searchRecovery(trip, visit.visitId, {
        now: Date.now(), breakMinutes: rest.lastChild.checked ? 10 : 0, preference: tie.lastChild.value,
      });
      if (report.unresolved) output.append(el('p', t('Missing details could change the ranking.')));
      if (report.verified.length) {
        output.append(el('h3', t('Why this day?')), el('small', t('Smallest verified detour first.')));
      } else {
        output.append(el('p', t('No verified slot without changes. This visit stays pending.')));
        if (report.adjustments.length) output.append(el('h3', t('With a shorter visit')));
      }
      for (const candidate of [...report.verified, ...report.adjustments]) {
        output.append(card(trip, candidate, onReview, close));
      }
      if (report.rejected.length) {
        const reasons = el('details');
        reasons.append(el('summary', t('Other gaps · ') + report.rejected.length));
        for (const item of report.rejected) {
          const time = item.status === 'unverified' ? t('Day ') + item.dayNumber : gapLabel(item);
          const label = time + ' · ' + t(item.status) + t(' · Position ') + (item.index + 1);
          reasons.append(el('p', label), el('small', [...item.blockers, ...item.missing].map(feedback).join(' ')));
        }
        output.append(reasons);
      }
    } catch (error) {
      output.append(el('p', feedback(error.message), 'error'));
    }
  }
  rest.onchange = tie.onchange = refresh;
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
  refresh();
}

export function recoveryButton(trip, visit, preferences, onReview) {
  return button(t('Where else does it fit?'), () => openRecovery(trip, visit, preferences, onReview));
}
