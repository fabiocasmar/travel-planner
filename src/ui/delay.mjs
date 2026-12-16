import { compareDelay } from '../domain/delay.mjs';
import { makeProposal } from '../domain/proposals.mjs';
import { localClock } from '../domain/recovery.mjs';
import { activeReservation } from '../domain/reserved-stops.mjs';
import { dayRules, stopRules } from '../domain/routes.mjs';
import { upcomingVisits } from '../domain/visits.mjs';
import { button, el, field, money, select } from './controls.mjs';
import { mapView } from './routes.mjs';

// Entries belong to one snapshot and never become part of the trip or backup.
const entries = new WeakMap();
const title = 'Compare after a delay';
const labels = { walk: 'Walk less', keep: 'Keep one more stop' };
const minutes = n => n == null ? 'Unknown' : n + ' min';

function summary(option) {
  const { durationMinutes, slackMinutes, latestStart } = option;
  const slack = slackMinutes == null ? 'Check details' : slackMinutes < 0 ? minutes(-slackMinutes) + ' late'
    : slackMinutes === 0 ? 'Tight fit' : minutes(slackMinutes) + ' left';
  return minutes(durationMinutes) + ' · ' + slack + ' · Latest start ' + (latestStart ?? 'unknown');
}

function breakdown(option) {
  return [minutes(option.travelMinutes) + ' travel', minutes(option.walkingMinutes) + ' walking',
    minutes(option.visitMinutes) + ' visiting', minutes(option.restMinutes) + ' rest',
    minutes(option.waitMinutes) + ' wait'].join(' · ');
}

function timeline(trip, route) {
  const details = el('details');
  details.append(el('summary', 'Map and timeline'), mapView(trip, route.timeline));
  for (const row of route.timeline) {
    const leg = route.legs.find(l => l.legId === row.legId);
    details.append(el('p', [row.number + '. ' + row.name, row.fixed && 'Fixed',
      leg && minutes(leg.minutes) + ' ' + (leg.mode || 'travel'),
      !route.missing.length && 'Arrive ' + row.arrival, minutes(row.durationMinutes) + ' visit',
      row.breakMinutes && minutes(row.breakMinutes) + ' rest'].filter(Boolean).join(' · ')));
  }
  return details;
}

function card(trip, option, recommended, choose) {
  const { route, forecast, moves, pending, operation } = option;
  const label = labels[option.kind];
  const panel = el('section', null, 'panel');
  const change = report => {
    const amount = trip.currency ? money(report.knownDeltaMinor, trip.currency) : 'Currency unknown';
    return (report.incomplete ? 'Incomplete prices · known change ' : 'Forecast change · ') + amount;
  };
  panel.append(el('h3', label), el('small', recommended ? 'Suggested for your goal' : route.status),
    el('strong', summary(option)),
    el('p', breakdown(option)),
    el('p', route.timeline.map(row => row.name).join(' → ')), timeline(trip, route));
  for (const reason of [...route.blockers, ...route.missing]) panel.append(el('p', reason, 'notice'));
  panel.append(el('p', change(forecast)));
  if (route.status !== 'verified') return panel;
  let move = null;
  const outcome = el('div');
  function update(candidate) {
    outcome.replaceChildren();
    move = null;
    if (candidate) {
      const { visitId, dayId, index } = candidate;
      move = { visitId, dayId, index };
      outcome.append(el('p', 'With this move · ' + change({
        incomplete: forecast.incomplete || candidate.forecast.incomplete,
        knownDeltaMinor: forecast.knownDeltaMinor + candidate.forecast.knownDeltaMinor,
      })), timeline(trip, candidate));
    }
    const remaining = pending.filter(v => v.visitId !== candidate?.visitId);
    if (remaining.length) outcome.append(el('p', 'Pending · ' + remaining.map(v => v.name).join(', ')));
  }
  if (moves.length) {
    const input = select('Optional move · ' + label, 'move', [
      ['', 'Keep skipped stops pending'],
      ...moves.map((m, i) => [i, [m.timeline[m.index].name, 'Day ' + m.dayNumber, m.timeline[m.index].start,
        minutes(m.extraTravelMinutes) + ' extra travel'].join(' · ')]),
    ]);
    input.onchange = e => update(moves[e.target.value]);
    panel.append(input);
  } else if (pending.length) panel.append(el('small', 'No verified new slot. Try again from Pending.'));
  if (option.unresolved) panel.append(el('small', 'Missing route details may change which slot fits best.'));
  update();
  const error = el('p', null, 'error');
  error.role = 'alert';
  error.hidden = true;
  const submit = button('Review ' + label, async () => {
    submit.disabled = true;
    error.hidden = true;
    try {
      await choose({ ...operation, move });
    } catch (cause) {
      error.textContent = cause.message;
      error.hidden = false;
    } finally {
      submit.disabled = false;
    }
  });
  panel.append(outcome, error, submit);
  return panel;
}

// Keep the entered clock in this day's in-memory controls. Never add the delay
// to the previous result or save anything until the normal review is approved.
export function delayButton(trip, day, preferences, review) {
  const rules = dayRules(trip, day);
  const visits = upcomingVisits(trip, day);
  const zone = rules.timeZone || visits[0]?.timeZone;
  const fixed = visits.findIndex(v => v.fixed || activeReservation(trip, v.visitId));
  const flexible = visits.slice(0, Math.max(0, fixed)).filter(v => !stopRules(trip, v.visitId).breakMinutes);
  if (!entries.has(trip)) entries.set(trip, new Map());
  const days = entries.get(trip);
  let entered = days.get(day.dayId);
  return button(title, () => {
    const dialog = el('dialog');
    dialog.setAttribute('aria-label', title);
    dialog.onclose = () => dialog.remove();
    const header = el('div', null, 'row');
    header.append(el('h2', title), button('Close', () => dialog.close()));
    const output = el('div');
    output.setAttribute('aria-live', 'polite');
    const controls = el('div', null, 'fields');
    let prefs;
    try { prefs = preferences?.getTrip(trip.tripId); } catch { /* Trip controls still work without a profile. */ }
    const local = zone && localClock(Date.now(), zone);
    const start = local?.date === day.date && local.time > rules.startTime ? local.time : rules.startTime;
    entered ??= { baseTime: start, delayMinutes: 0, goal: 'auto', familyStopId: '',
      tired: /^(tired|slow|relaxed|easy)$/i.test(prefs?.pace) || rules.pacePercent > 100 };
    const time = field('Local time', 'clock', entered.baseTime, { type: 'time' });
    const delay = field('Delay (min)', 'delay', entered.delayMinutes, { type: 'number', min: 0, max: 1439 });
    const goal = select('Goal', 'goal', [['auto', 'Use preferences'], ...Object.entries(labels)], entered.goal);
    const tired = field('I’m tired', 'tired', 'yes', { type: 'checkbox', checked: entered.tired });
    tired.className = 'choice';
    const family = select('Family mode · kid-friendly stop', 'family', [
      ['', 'No preference'], ...flexible.map(v => [v.visitId, v.name]),
    ], entered.familyStopId);
    family.className = 'wide';
    controls.append(time, delay, goal, tired);
    if (flexible.length && prefs?.familySuggestions) {
      controls.append(family, el('small',
        'Choose a stop your family likes to prioritize it when it fits.', 'wide'));
    }
    dialog.append(header, el('p', [day.date, zone, rules.origin].filter(Boolean).join(' · ')),
      el('small', 'Enter your departure time, or add a delay to the time shown. Saved breaks and reservations stay in place.'),
      controls, output);
    let generation = 0;
    function refresh() {
      const current = ++generation;
      output.replaceChildren();
      entered = { baseTime: time.lastChild.value, delayMinutes: Number(delay.lastChild.value),
        goal: goal.lastChild.value, tired: tired.lastChild.checked, familyStopId: family.isConnected ? family.lastChild.value : '' };
      days.set(day.dayId, entered);
      try {
        const report = compareDelay(trip, day.dayId, { ...entered, now: Date.now() });
        output.append(el('h3', 'Start at ' + report.startTime + ' · ' + minutes(report.availableMinutes) + ' available'),
          el('p', report.target + ' starts at ' + report.targetTime + ' ' + report.targetZone
            + '. Arrive by ' + report.dueBy + ' ' + report.zone + ' · ' + minutes(report.bufferMinutes) + ' entry buffer.'),
          el('p', 'Original route · ' + summary(report.original), 'notice'),
          el('small', breakdown(report.original)));
        if (!report.recommended) output.append(el('strong', 'No verified route. Check the details below.'));
        for (const option of report.options) {
          output.append(card(trip, option, option.kind === report.recommended, async operation => {
            const proposal = makeProposal(trip, [operation], crypto.randomUUID());
            await review.review(proposal, {
              allowed: () => dialog.open && current === generation,
              onDecision: result => result === 'approved' ? dialog.close() : refresh(),
            });
          }));
        }
      } catch (error) {
        output.append(el('p', error.message, 'notice'));
      }
    }
    controls.oninput = refresh;
    document.body.append(dialog);
    dialog.showModal();
    refresh();
  });
}
