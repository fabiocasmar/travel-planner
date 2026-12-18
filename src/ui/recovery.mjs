import { calendarDate, feedback, t, travelMode } from '../i18n/language.mjs';
import { localClock, recoverySnapshot, searchRecovery } from '../domain/recovery.mjs';
import { compareDisruption } from '../domain/delay.mjs';
import { makeProposal } from '../domain/proposals.mjs';
import { activeReservation } from '../domain/reserved-stops.mjs';
import { pendingVisits, upcomingVisits } from '../domain/visits.mjs';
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

function walkingTime(minutes) {
  return minutes == null ? t('Walking time unknown') : minutes + t(' min walking');
}

function card(trip, candidate, onReview, close) {
  const result = el('section', null, 'panel');
  const { index, timeline, dayId, adjustment, forecast, slackMinutes } = candidate;
  const day = trip.days.find(d => d.dayId === dayId);
  const rules = dayRules(trip, day);
  const before = timeline[index - 1]?.name || rules.origin || t('Start of day');
  const after = timeline[index + 1]?.name || rules.returnTo || t('End of day');
  const metrics = [candidate.extraTravelMinutes + t(' min travel'), walkingTime(candidate.extraWalkingMinutes),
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

function protectedList(report) {
  const list = el('div');
  for (const item of report.protected) {
    const kind = item.kind === 'booked' ? t('Booking') : item.kind === 'fixed' ? t('Fixed') : t('Protected break');
    list.append(el('p', [kind, item.name, item.time, item.zone, item.rest && item.rest + t(' min rest')]
      .filter(Boolean).join(' · ')));
  }
  return list;
}

function reasonFor(report, query) {
  const note = el('div');
  note.append(el('strong', t('Start at ') + report.startTime + ' · ' + report.zone));
  if (query.reason === 'cancel') note.append(el('p', t('No reservation is canceled. Skipped stops go to Pending.')));
  if (query.reason === 'delay') note.append(el('p', t('Extra time before departure · {0} min', query.delayMinutes)));
  if (query.reason === 'fatigue') {
    note.append(el('p', t('Less walking first. All protected breaks stay in place.')));
    if (report.original.walkingMinutes == null) note.append(el('p', t('Walking time on the original route is unknown.')));
  }
  if (report.weather?.source === 'observed') note.append(el('p', t('Observed rain')));
  else if (report.weather) {
    const name = report.weather.source === 'manual' ? t('Manual weather') : query.weather.name;
    note.append(el('p', t('{0} · {1}% rain', name, report.weather.rain)));
    if (query.weather.credit) note.append(query.weather.credit(),
      el('small', t('The rain estimate also helps compare routes around the affected stop.')));
  }
  note.append(protectedList(report));
  return note;
}

function optionSummary(trip, option) {
  const panel = el('div');
  const { route, skipped, replacement, forecast } = option;
  const price = value => trip.currency ? money(value, trip.currency) : t('Currency unknown');
  const day = forecast.days.find(row => row.dayId === option.operation.dayId);
  const amount = day.incomplete ? t('Incomplete prices · known change ') + price(day.knownDeltaMinor)
    : t('Change in forecast · ') + price(day.deltaMinor);
  panel.append(el('p', (day.incomplete ? t('Known subtotal') : t('Day forecast')) + ' · '
    + price(day.before.knownMinor) + ' → ' + price(day.after.knownMinor)));
  panel.append(el('p', route.elapsedMinutes + t(' min elapsed') + ' · ' + walkingTime(route.walkingMinutes)),
    el('p', amount));
  if (replacement) panel.append(el('p', t('From Pending · {0}', replacement.name)));
  panel.append(el('p', skipped.length ? t('Pending · ') + skipped.map(stop => stop.name).join(', ')
    : t('Keep all stops')));
  const steps = el('ol');
  for (const stop of route.timeline) steps.append(el('li', stop.start + ' · ' + stop.name));
  if (steps.childElementCount) panel.append(steps);
  return panel;
}

function replanInputs(trip, day) {
  const active = upcomingVisits(trip, day);
  const available = stop => !stop.fixed && !activeReservation(trip, stop.visitId);
  // Skipping would remove a protected break. Insertion keeps it in the route check.
  const flexible = stop => available(stop) && !stopRules(trip, stop.visitId).breakMinutes;
  const { startTime, timeZone } = dayRules(trip, day);
  const zone = timeZone || active[0]?.timeZone;
  let start = startTime ?? '';
  try {
    const current = zone && localClock(Date.now(), zone);
    if (current?.date === day.date && (!start || current.time > start)) start = current.time;
  } catch { /* The comparison will ask for a supported time zone. */ }
  const asOption = stop => [stop.visitId, stop.name];
  return {
    date: day.date, zone, start, startTime, routeRevision: trip.routeRevision, finished: active.length === 0,
    targets: active.filter(flexible).map(asOption),
    replacements: [['', t('Skip without a replacement')], ...pendingVisits(trip).filter(available).map(asOption)],
  };
}

function replanDay(trip, day, review, readWeather) {
  const dialog = el('dialog');
  const title = t('Replan this day');
  dialog.setAttribute('aria-label', title);
  const header = el('div', null, 'row');
  header.append(el('h2', title), button(t('Close'), () => dialog.close()));
  const { dayId } = day;
  let inputs = replanInputs(trip, day);
  const date = el('p');
  const showDate = () => { date.textContent = [calendarDate(inputs.date), inputs.zone].filter(Boolean).join(' · '); };
  showDate();
  const reason = select(t('Disruption'), 'reason', [
    ['delay', t('Delay')], ['rain', t('Rain')], ['fatigue', t('Fatigue')], ['cancel', t('Canceled stop')],
  ]);
  const time = field(t('Local time'), 'baseTime', inputs.start, { type: 'time' });
  const extra = field(t('Extra time (min)'), 'delay', 20, { type: 'number', min: 0, max: 1439, step: 1 });
  const affected = select(t('Affected stop'), 'target', inputs.targets);
  const observed = toggle(t('I see rain at this stop'));
  const replacement = select(t('Replacement from Pending'), 'replacement', inputs.replacements);
  const controls = el('div', null, 'fields');
  const results = el('div');
  results.setAttribute('aria-live', 'polite');
  const message = el('p', null, 'error');
  message.role = 'alert';
  message.tabIndex = -1;
  const hint = el('small', t('Use a forecast with at least 40% rain or confirm what you see. No forecast request is sent.'));
  controls.append(reason, time, extra);
  const compareButton = button(t('Compare options'), compare);
  let generation = 0;
  function showControls() {
    const cause = reason.lastChild.value;
    const targeted = cause === 'rain' || cause === 'cancel';
    for (const input of [affected, replacement, observed, hint]) input.remove();
    if (targeted) controls.append(affected);
    if (targeted && replacement.lastChild.options.length > 1) controls.append(replacement);
    if (cause === 'rain') controls.append(observed, hint);
  }
  function reset(event) {
    generation++;
    compareButton.disabled = false;
    results.replaceChildren();
    message.textContent = '';
    if (!event || event.target === reason.lastChild) showControls();
    if (event?.target === reason.lastChild || event?.target === affected.lastChild) {
      observed.lastChild.checked = false;
      replacement.lastChild.value = '';
    }
  }
  function refreshChoices(field, options) {
    const select = field.lastChild;
    const id = select.value;
    const name = select.selectedOptions[0]?.text;
    select.replaceChildren(...options.map(([key, label]) => new Option(label, key)));
    // A moved or newly protected stop must never select its neighbor.
    select.value = id;
    return Boolean(id) && select.selectedOptions[0]?.text !== name;
  }
  function refresh(next) {
    // A visit-derived zone disappears when the last stop is completed.
    const scheduleChanged = !next.finished &&
      (next.date !== inputs.date || next.zone !== inputs.zone || next.startTime !== inputs.startTime);
    const targetChanged = refreshChoices(affected, next.targets);
    const replacementChanged = refreshChoices(replacement, next.replacements);
    const observationChanged = observed.lastChild.checked && next.routeRevision !== inputs.routeRevision;
    if (scheduleChanged && time.lastChild.value === inputs.start) time.lastChild.value = next.start;
    inputs = next;
    showDate();
    showControls();
    if (next.finished || scheduleChanged || targetChanged || replacementChanged || observationChanged) observed.lastChild.checked = false;
    if (next.finished) throw new Error(t('This day has no unfinished stops.'));
    if (scheduleChanged) throw new Error(t('The day changed. Check the date and local time before comparing again.'));
    if (affected.isConnected && (targetChanged || replacementChanged || observationChanged)) {
      throw new Error(t('The route changed. Check the affected stop and replacement before comparing again.'));
    }
  }
  function query(current, selected) {
    const cause = reason.lastChild.value;
    const visitId = affected.lastChild.value;
    const rain = cause === 'rain';
    const seen = rain && observed.lastChild.checked;
    return { reason: cause, now: Date.now(), baseTime: time.lastChild.value, delayMinutes: extra.lastChild.valueAsNumber,
      ...((rain || cause === 'cancel') && { visitId, replacementId: replacement.lastChild.value }),
      ...(rain && { observed: seen, weather: seen ? undefined : readWeather(current, selected, visitId) }) };
  }
  function fail(error) {
    results.replaceChildren();
    message.textContent = feedback(error.message);
    message.focus();
  }
  async function compare() {
    reset();
    const selected = generation;
    const active = () => dialog.open && selected === generation;
    compareButton.disabled = true;
    results.append(el('p', t('Checking the latest trip…')));
    try {
      // Compare, describe and propose against the same fresh snapshot.
      // Review and approval still reload and verify the proof independently.
      const current = await review.current();
      if (!active()) return;
      results.replaceChildren();
      const selectedDay = current.days.find(item => item.dayId === dayId);
      if (!selectedDay?.date) throw new Error(t('This day is no longer available. Reopen the trip and choose a dated day.'));
      refresh(replanInputs(current, selectedDay));
      const input = query(current, selectedDay);
      const report = compareDisruption(current, dayId, input);
      results.append(reasonFor(report, input));
      if (input.replacementId && !report.options.some(row => row.replacement)) {
        const name = replacement.lastChild.selectedOptions[0].textContent;
        results.append(el('p', t('No verified time for {0} on this day.', name)));
        for (const issue of report.replacementBlockers) results.append(el('small', feedback(issue)));
      }
      if (!report.options.length) {
        const explanation = report.minimumExcludedWalk === null
          ? t('No verified alternative for this request. Check the route times and protected stops.')
          : t('Walking takes at least {0} min on the alternatives we verified, compared with {1} min on the original route. Choose Delay to compare routes with more walking.',
            report.minimumExcludedWalk, report.original.walkingMinutes);
        results.append(el('p', explanation));
        for (const issue of report.blockers) results.append(el('small', feedback(issue)));
      }
      for (const [index, option] of report.options.entries()) {
        const result = el('section', null, 'panel');
        const open = button(t('Review option {0}', index + 1), async () => {
          if (open.disabled || !active()) return;
          open.disabled = true;
          try {
            const proposal = makeProposal(current, [option.operation], crypto.randomUUID());
            await review.review(proposal, {
              disruption: () => ({ proof: report.proof, query: query(current, selectedDay) }),
              allowed: active,
              explanation() {
                const body = el('section', null, 'wide');
                body.append(reasonFor(report, input), optionSummary(current, option));
                return body;
              },
              onDecision(decision) { if (decision === 'approved') dialog.close(); },
            });
          } catch (error) { if (active()) fail(error); }
          finally { open.disabled = false; }
        });
        result.append(el('h3', t('Option {0}', index + 1)), optionSummary(current, option), open);
        results.append(result);
      }
    } catch (error) { if (active()) fail(error); }
    finally { if (active()) compareButton.disabled = false; }
  }
  controls.oninput = controls.onchange = reset;
  reset();
  dialog.append(header, date, controls, compareButton, message, results);
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
}

export function disruptionButton(trip, day, review, weather) {
  return button(t('Replan this day'), () => replanDay(trip, day, review, weather));
}
