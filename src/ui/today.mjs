import { calendarDate, money, t } from '../i18n/language.mjs';
import { directionsForStop, todayPlan } from '../domain/today.mjs';

// One document owns one active Today card. Timers must never retain the
// previous trip after a switch, expiration or removal of an offline copy.
let timer;
const owners = new WeakMap();
function refresh() {
  document.getElementById('mobile-today')?.dispatchEvent(new Event('minute'));
}
window.addEventListener('online', refresh);
window.addEventListener('offline', refresh);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });

function node(tag, text, name) {
  const element = document.createElement(tag);
  if (name) element.className = name;
  if (text) element.textContent = text;
  return element;
}

function guidance(plan) {
  if (plan.problem === 'clock') return t('Check the schedule. This local time is missing or repeated.');
  if (plan.problem === 'zone') return t('Set a time zone to check the departure.');
  if (plan.problem === 'time') return t('No start time set. Check the schedule before leaving.');
  if (plan.problem === 'itinerary') {
    const estimate = plan.departure;
    if (!estimate) return t('Itinerary time only. Check current bookings before leaving.');
    const time = estimate.date === plan.clock.date ? estimate.time : calendarDate(estimate.date) + ' · ' + estimate.time;
    return t('Itinerary departure estimate · {0}. Check current bookings before leaving.', time);
  }
  if (plan.minutesUntil < 0) return t('{0} min late. Check the next available time.', -plan.minutesUntil);
  const leave = plan.departure;
  if (!leave) return t('{0} min until start. Check travel time before leaving.', plan.minutesUntil);
  const time = leave.date === plan.clock.date ? leave.time : calendarDate(leave.date) + ' · ' + leave.time;
  return leave.remaining <= 0 ? t('Leave now · planned departure {0}', time)
    : t('Leave by {0} · in {1} min', time, leave.remaining);
}

function pendingStatus(state) {
  if (state === 'signin') return t('Visits queued. Sign in to sync.');
  if (state === 'waiting' || (state === 'automatic' && navigator.onLine)) {
    return t('Waiting for confirmation of queued visits.');
  }
  if (state === 'select') return t('Visits queued. Open the saved trip to sync.');
  if (state === 'manual' && navigator.onLine) return t('Visits queued. Select Sync now when connected.');
  return t('Visits queued. Reconnect to confirm.');
}

export function todayCard(trip, { complete, completion = {}, completionFailure, weather, offline = false, queued = [], queueState } = {}) {
  // Older cached clients pass a flag for the whole copy. It cannot
  // identify which scheduled day or stop is waiting for confirmation.
  const pendingIds = new Set(Array.isArray(queued) ? queued.map(entry => entry.visitId) : []);
  const panel = node('section', '', 'today-card');
  panel.id = 'mobile-today';
  panel.setAttribute('aria-label', t('Today'));
  owners.set(panel, trip.tripId);
  const heading = node('h2', t('Today'));
  heading.id = 'today-heading';
  heading.tabIndex = -1;
  const clock = node('span');
  const header = node('div', null, 'today-time');
  header.append(heading, clock);
  const status = node('p');
  status.role = 'status';
  const pending = node('p');
  const stop = node('h3');
  const place = node('p');
  const leave = node('p', null, 'today-leave');
  const conditions = node('p');
  const paid = node('p');
  const actions = node('div', null, 'today-actions');
  const done = node('button', t('Mark visited'), 'primary');
  const directions = node('button', t('Directions in Google Maps'), 'secondary');
  const notice = node('p');
  const error = node('p', null, 'error');
  error.role = 'alert';
  error.hidden = true;
  done.type = directions.type = 'button';
  stop.id = 'today-stop';
  done.id = 'today-done';
  directions.id = 'today-directions';
  done.setAttribute('aria-describedby', stop.id);
  directions.setAttribute('aria-describedby', stop.id);
  actions.append(done, directions);
  panel.append(header, status, pending, stop, place, leave, conditions, paid, actions, notice, error);
  let shown;
  function update() {
    clearTimeout(timer);
    const now = Date.now();
    const plan = todayPlan(trip, now);
    shown = plan.stop?.visitId;
    const active = Boolean(plan.stop);
    // Queue dates can be entered manually and differ from the schedule.
    // Re-evaluate the displayed day at every clock change, not only on load.
    const day = pendingIds.size && plan.dayId && trip.days.find(item => item.dayId === plan.dayId);
    const visits = day ? day.visits.filter(visit => pendingIds.has(visit.visitId)) : [];
    const currentQueued = pendingIds.has(shown);
    const prompt = visits.length ? pendingStatus(queueState) : '';
    pending.hidden = !active || !prompt || currentQueued;
    pending.textContent = pending.hidden ? '' : prompt;
    const message = {
      unknown: plan.problem === 'zone' ? 'Set a time zone to check the departure.'
        : 'This device cannot check the local time zone. Review the itinerary.',
      undated: 'Add dates to see today’s route.',
      outside: trip.offlineDay ? 'This copy doesn’t include today. Open the live trip to check for stops.'
        : 'No stops scheduled for today.',
      completed: 'This trip is complete.', open: 'No stops planned for today.',
      finished: 'Today’s visits complete', next: 'Next stop',
    }[plan.state];
    let label = t(message);
    if (prompt && (!active || currentQueued)) label = prompt;
    else if (active && visits.length === 1) label = t('Next stop · visit queued for {0}', visits[0].name);
    else if (active && visits.length) label = t('Next stop · {0} visits queued for this day', visits.length);
    if (status.textContent !== label) status.textContent = label;
    panel.classList.toggle('today-active', active);
    clock.textContent = plan.clock ? plan.clock.time + ' · ' + (plan.zone || t('Device time')) : '';
    paid.hidden = plan.paidMinor == null;
    paid.textContent = paid.hidden ? '' : t('Day payments · {0}', money(plan.paidMinor, plan.currency));
    for (const part of [stop, place, leave, conditions, actions]) part.hidden = !active;
    done.hidden = !active || !complete || Boolean(plan.upcomingDate);
    directions.hidden = !active || !plan.stop.location?.trim() || offline || !navigator.onLine;
    notice.hidden = !active || !directions.hidden;
    if (active) {
      stop.textContent = plan.stop.name;
      const date = plan.previousDate ? t('Yesterday · {0}', calendarDate(plan.previousDate))
        : plan.upcomingDate && t('Tomorrow · {0}', calendarDate(plan.upcomingDate));
      place.textContent = [date, plan.time, plan.stop.location].filter(Boolean).join(' · ');
      leave.textContent = guidance(plan);
      conditions.textContent = weather?.(plan, now) || t('Weather unavailable in this view.');
      notice.textContent = !plan.stop.location?.trim() ? t('Location missing. Directions unavailable.')
        : trip.offlineDay ? t('Directions are available in the live trip.') : t('Reconnect for directions.');
    }
    timer = setTimeout(refresh, 60000 - now % 60000 + 10);
  }
  function current() {
    if (!panel.isConnected || document.hidden) return;
    const plan = todayPlan(trip);
    if (plan.stop && plan.stop.visitId === shown) return plan;
    update();
  }
  directions.onclick = event => {
    if (!event.isTrusted || offline || !navigator.onLine) return;
    const plan = current();
    const url = plan && directionsForStop(plan.stop);
    if (url) window.open(url, '_blank', 'noopener,noreferrer');
  };
  // A language or day change replaces the card while a save may
  // still be pending. Render its outcome on the latest matching card.
  completion.render = () => {
    done.disabled = Boolean(completion.pending);
    error.hidden = !completion.failure;
    if (!completion.failure) return;
    const { started, cause } = completion.failure;
    const failure = started ? completionFailure?.(cause)
      : { retry: true, message: t('Visit not saved. Check the stop and try again.') };
    done.disabled = !failure?.retry;
    if (failure?.reopen) panel.append(failure.reopen);
    error.textContent = failure?.message ?? t('Visit not confirmed. Reopen the trip to check before trying again.');
  };
  completion.render();
  done.onclick = async () => {
    if (done.disabled || !complete) return;
    const plan = current();
    if (!plan || plan.upcomingDate) return;
    // The shared renderer restores this heading by ID during both the
    // pending and confirmed states. Moving elsewhere cancels restoration.
    heading.focus({ preventScroll: true });
    completion.pending = true;
    completion.failure = null;
    completion.render();
    let started = false;
    try {
      const saving = complete(plan);
      started = true;
      await saving;
    } catch (cause) {
      // A synchronous validation failure precedes the save. After it starts,
      // only the storage adapter can distinguish rejection from a lost reply.
      completion.pending = false;
      completion.failure = { started, cause };
      completion.render();
      return;
    }
    const next = document.getElementById('mobile-today');
    if (next && owners.get(next) === trip.tripId && document.activeElement === document.body) {
      next.querySelector('h2').focus();
    }
  };
  panel.addEventListener('minute', update);
  update();
  return panel;
}
