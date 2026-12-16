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
  details.append(el('summary', 'Map and timeline'), mapView(trip, candidate.timeline));
  const stops = el('ol');
  for (const row of candidate.timeline) {
    const item = el('li');
    item.dataset.visitId = row.visitId;
    const summary = el('div');
    const leg = candidate.legs.find(leg => leg.legId === row.legId);
    if (leg) summary.append(el('small', leg.mode + ' · ' + leg.minutes + ' min'));
    const stop = row.number + '. ' + row.name + ' · ' + row.start;
    summary.append(el(row.visitId === candidate.visitId ? 'strong' : 'span', stop));
    summary.append(el('small', [row.durationMinutes + ' min visit', row.waitMinutes && row.waitMinutes + ' min wait',
      row.breakMinutes && row.breakMinutes + ' min rest', 'Leave ' + row.departure].filter(Boolean).join(' · ')));
    item.append(summary);
    stops.append(item);
  }
  details.append(stops);
  return details;
}

function gapLabel(candidate) {
  const item = candidate.timeline[candidate.index];
  return 'Day ' + candidate.dayNumber + ' · ' + (candidate.date || 'No date') + ' · ' + item.start;
}

function card(trip, candidate, onReview, close) {
  const result = el('section', null, 'panel');
  const { index, timeline, dayId, adjustment, forecast, slackMinutes } = candidate;
  const day = trip.days.find(d => d.dayId === dayId);
  const rules = dayRules(trip, day);
  const before = timeline[index - 1]?.name || rules.origin || 'Start of day';
  const after = timeline[index + 1]?.name || rules.returnTo || 'End of day';
  const metrics = [candidate.extraTravelMinutes + ' min travel', candidate.extraWalkingMinutes + ' min walking',
    candidate.extraElapsedMinutes + ' min elapsed'];
  const margin = slackMinutes == null ? 'No fixed deadline ahead' : slackMinutes + ' min left';
  const price = value => trip.currency ? money(value, trip.currency) : 'Currency unknown';
  const delta = forecast.incomplete ? 'Incomplete · known change ' + price(forecast.knownDeltaMinor)
    : price(forecast.deltaMinor);
  result.append(el('strong', gapLabel(candidate)), el('p', before + ' → ' + timeline[index].name + ' → ' + after),
    el('p', 'Change · ' + metrics.join(' · ')), el('p', margin + (candidate.tight ? ' · Tight fit' : '')),
    el('p', 'Forecast change · ' + delta), path(trip, candidate));

  const consent = toggle('I agree to shorten this visit');
  if (adjustment) {
    result.append(el('p', adjustment.name + ' · Reduce ' + adjustment.fromMinutes + ' to ' + adjustment.toMinutes
      + ' min and leave at ' + adjustment.departure + '. Keep all protected rest.'), consent);
  }
  const message = el('p');
  message.setAttribute('aria-live', 'polite');
  const review = button('Review this option', async () => {
    review.disabled = true;
    try {
      const options = { now: Date.now(), confirmAdjustment: consent.lastChild.checked };
      const snapshot = recoverySnapshot(trip, candidate, options);
      if (onReview) {
        await onReview(candidate, snapshot, options);
        close();
      } else {
        message.textContent = 'Ready for review. Your itinerary is unchanged.';
      }
    } catch (error) {
      message.textContent = error.message;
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
  dialog.setAttribute('aria-label', 'Where else does it fit?');
  const close = () => dialog.close();
  const heading = el('div', null, 'row');
  heading.append(el('h2', visit.name), button('Close', close));
  const tie = select('When detours tie', 'tie', [
    ['earliest', 'Earliest slot'], ['walking', 'Less walking'], ['slack', 'More time left'],
  ], preferenceFor(trip, preferences));
  const rest = toggle('Protect a 10-minute break');
  const savedRest = stopRules(trip, visit.visitId).breakMinutes;
  const output = el('div');
  output.setAttribute('aria-live', 'polite');
  dialog.append(heading, el('p', 'Preview remaining days. Nothing is saved here.'), tie, rest);
  if (savedRest) dialog.append(el('small', 'Existing protected rest stays in place · ' + savedRest + ' min.'));
  dialog.append(output);

  function refresh() {
    output.replaceChildren();
    try {
      const report = searchRecovery(trip, visit.visitId, {
        now: Date.now(), breakMinutes: rest.lastChild.checked ? 10 : 0, preference: tie.lastChild.value,
      });
      if (report.unresolved) output.append(el('p', 'Missing details could change the ranking.'));
      if (report.verified.length) {
        output.append(el('h3', 'Why this day?'), el('small', 'Smallest verified detour first.'));
      } else {
        output.append(el('p', 'No verified slot without changes. This visit stays pending.'));
        if (report.adjustments.length) output.append(el('h3', 'With a shorter visit'));
      }
      for (const candidate of [...report.verified, ...report.adjustments]) {
        output.append(card(trip, candidate, onReview, close));
      }
      if (report.rejected.length) {
        const reasons = el('details');
        reasons.append(el('summary', 'Other gaps · ' + report.rejected.length));
        for (const item of report.rejected) {
          const time = item.status === 'unverified' ? 'Day ' + item.dayNumber : gapLabel(item);
          const label = time + ' · ' + item.status + ' · Position ' + (item.index + 1);
          reasons.append(el('p', label), el('small', [...item.blockers, ...item.missing].join(' ')));
        }
        output.append(reasons);
      }
    } catch (error) {
      output.append(el('p', error.message, 'error'));
    }
  }
  rest.onchange = tie.onchange = refresh;
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
  refresh();
}

export function recoveryButton(trip, visit, preferences, onReview) {
  return button('Where else does it fit?', () => openRecovery(trip, visit, preferences, onReview));
}
