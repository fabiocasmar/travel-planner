import { syncRequest } from './client.mjs';
import { confirmSavedSignOut, daysKey, deviceDays, lifetime, reconcileDays, removalControl } from './offline.mjs';
import { todayCard } from './ui/today.mjs';
import { shared } from './i18n/shared.mjs';
import { calendarDate, installLanguage, locale, t } from './i18n/language.mjs';

const reader = document.getElementById('reader');
const message = document.getElementById('message');
let store, active, syncing = false, status = 'Checking access…';
const hosted = document.documentElement.dataset.readerHost === 'planner';
let offer, offlinePause;
const dates = new Map();
const foreign = saved => location.hash.startsWith('#trip=') && location.hash.slice(6) !== saved.snapshot.trip.tripId;
try { store = deviceDays(localStorage); } catch { /* Access can be disabled after saving. */ }

function element(tag, text) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  return node;
}
function button(text, action) {
  const node = element('button', text);
  node.type = 'button';
  node.onclick = action;
  return node;
}
function read() {
  try { return store?.read(); } catch { return null; }
}
function forget(reason, alreadyRemoved = false) {
  active = null;
  dates.clear();
  status = reason;
  let removed = false;
  try {
    if (!alreadyRemoved) store?.clear();
    removed = Boolean(store && !store.read());
  } catch { /* Keep any inaccessible data out of the page. */ }
  if (!removed) status = 'Clear this browser’s site data to finish removal.';
  render();
  message.focus();
  return removed;
}
// Removal alone leaves a live session intact. Only explicit logout
// closes other shared tabs, including browsers without BroadcastChannel.
function signalExit(name) {
  try {
    const channel = new BroadcastChannel(name);
    channel.postMessage('signedOut');
    channel.close();
  } catch {
    try {
      localStorage.setItem(name, 'signedOut');
      localStorage.removeItem(name);
    } catch { /* Local storage can be disabled after opt-in. */ }
  }
}
async function signOut() {
  if (!confirmSavedSignOut(t)) return;
  const removed = forget('Saved days removed');
  signalExit('travel-planner:shared-session');
  try {
    if (hosted) {
      // Sign out the current browser session, even when its selected trip
      // has changed or the original saved record is no longer available.
      const response = await fetch('/logout', {
        method: 'POST', credentials: 'same-origin', redirect: 'error', signal: AbortSignal.timeout(8000),
      });
      if (response.status !== 204) throw new Error();
      signalExit('planner-owner-sign-out');
    } else {
      const { scope } = await syncRequest('load', {}, AbortSignal.timeout(8000));
      const result = await syncRequest('signOut', { scope }, AbortSignal.timeout(8000));
      if (result.ended !== true) throw new Error();
    }
    if (removed) status = 'Signed out';
  } catch {
    status = removed ? 'Local copy removed. Sign out of the host again when connected.'
      : 'Sign-out incomplete. Sign out of the host and clear site data on this device.';
  }
  render();
}

async function returnToSavedTrip(selection) {
  const saved = read();
  if (saved?.selection !== selection || syncing) return;
  try {
    const response = await fetch('/planner/api', {
      method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'select', tripId: saved.snapshot.trip.tripId }),
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error();
    await check(true);
  } catch {
    status = 'Reopen the planner and sign in to the saved trip.';
    render();
  }
}

async function queueVisit(visitId, actualDate, selection) {
  try {
    await navigator.locks.request(daysKey, () => store.confirm(visitId, actualDate, selection));
    status = 'Visit queued on this device';
  } catch {
    // No request was sent. Render the same stop with a usable retry.
    status = 'Visit was not queued. Check storage, the saved days and the 30-visit limit.';
  }
  render();
  message.focus();
}

function render() {
  reader.replaceChildren();
  message.textContent = t(status);
  if (document.hidden) return;
  const saved = active && read();
  const removeCopy = () => removalControl(saved, store, (tag, key) => element(tag, t(key)),
    () => forget('Saved days removed', true), render);
  const exit = button(t('Sign out'), signOut);
  if (saved && active === saved.selection && !foreign(saved)
      && ['different', 'elsewhere', 'permissions'].includes(saved.paused) && saved.paused !== offlinePause) {
    dates.clear();
    if (saved.paused === 'elsewhere' && hosted) {
      reader.append(button(t('Return to saved trip'), () => returnToSavedTrip(saved.selection)));
    }
    const signIn = element('a', t('Reopen the planner'));
    signIn.href = hosted ? '/' : '/shared/';
    reader.append(signIn, removeCopy(), exit);
    return;
  }
  if (!saved || active !== saved.selection || foreign(saved)) {
    if (location.hash.startsWith('#trip=')) {
      reader.append(button(t('Try again'), () => location.reload()), exit);
      return;
    }
    const back = element('a', t('Reopen the planner'));
    back.href = hosted ? '/' : '/shared/';
    reader.append(back);
    if (status !== 'Signed out') reader.append(exit);
    return;
  }
  const { snapshot: { trip, role }, pending, sealed, conflict } = saved;
  const age = element('small');
  age.id = 'saved-age';
  reader.append(element('h2', trip.title), age,
    element('p', t('Access is rechecked online after a successful sign-in. Otherwise this copy can stay visible for up to 24 hours, even if access changes.')));
  updateAge(saved);
  const queuedVisits = conflict ? [] : pending?.operation.completions ?? [];
  const signInRequired = ['signin', 'permissions'].includes(saved.paused);
  reader.append(todayCard({ ...trip, offlineDay: true, visitFacts: [...trip.visitFacts, ...queuedVisits] }, {
    offline: true,
    queued: queuedVisits,
    queueState: syncing ? 'waiting' : signInRequired ? 'signin'
      : ['different', 'elsewhere'].includes(saved.paused) ? 'select' : sealed ? 'waiting' : 'manual',
    complete: role !== 'viewer' && !sealed && !conflict && !syncing
      ? ({ stop, clock }) => queueVisit(stop.visitId, clock.date, saved.selection) : undefined,
  }));
  if (signInRequired) {
    const login = element('a', t('Sign in to sync'));
    login.href = hosted ? '/' : '/shared/';
    reader.append(login);
  }
  if (!conflict) {
    const sync = button(t('Sync now'), () => check(true));
    sync.disabled = syncing;
    reader.append(sync);
  }
  const remove = removeCopy();
  const actions = element('div');
  actions.className = 'line';
  actions.append(remove, exit);
  reader.append(actions);
  if (pending) reader.append(element('p', t('Removing this copy discards unsent visits. A sent request may already be saved.')));
  for (const day of trip.days) {
    const section = element('section');
    section.append(element('h2', t('Day ') + (day.offset + 1) + ' · ' + calendarDate(day.date)));
    for (const visit of day.visits) {
      const record = trip.visitFacts.find(item => item.visitId === visit.visitId);
      const queued = pending?.operation.completions.find(item => item.visitId === visit.visitId);
      const row = element('article');
      row.append(element('h3', visit.name),
        element('p', [visit.time, visit.timeZone, visit.location].filter(Boolean).join(' · ')));
      if (record) row.append(element('p', t('Completed on {0}', calendarDate(record.actualDate))));
      else if (queued) row.append(element('p', t(conflict ? 'Needs review' : 'Waiting to sync')), element('small', calendarDate(queued.actualDate)));
      else if (role !== 'viewer' && sealed && !conflict && !syncing) {
        row.append(element('p', t('You can record more visits once the sent visits are confirmed. Reconnect and choose Sync now.')));
      } else if (role !== 'viewer' && !conflict && !syncing) {
        const label = element('label', t('Actual date for {0}', visit.name));
        const input = element('input');
        input.type = 'date';
        input.required = true;
        input.value = dates.get(visit.visitId) ?? day.date;
        input.oninput = () => dates.set(visit.visitId, input.value);
        label.append(input);
        const confirm = button(t('Complete ') + visit.name, async () => {
          if (!input.reportValidity() || confirm.disabled) return;
          confirm.disabled = true;
          await queueVisit(visit.visitId, input.value, saved.selection);
        });
        row.append(label, confirm);
      }
      section.append(row);
    }
    reader.append(section);
  }
  if (conflict && !syncing) {
    const review = element('section');
    review.append(element('h2', t('Review queued visits')));
    if (offer && offer.selection === saved.selection && offer.key === pending.key && !saved.paused) {
      const approved = offer;
      review.append(element('p', t('The queued stops and dates still match. Confirm them against the latest revision.')),
        button(t('Confirm visits on revision {0}', approved.revision), () => check(true, approved)));
    } else {
      review.append(element('p', t('Check the live trip. This batch cannot be resubmitted automatically.')),
        button(t('Check latest trip'), () => check(true)));
    }
    const discard = button(t('Discard queued visits'), () => {
      const confirm = button(t('Confirm discard'), async () => {
        confirm.disabled = true;
        try {
          await navigator.locks.request(daysKey, () => store.discard(saved));
          offer = undefined;
          void check(true);
        } catch { void check(true); }
      });
      discard.replaceWith(confirm);
      confirm.focus();
    });
    review.append(discard);
    reader.append(review);
  }
  const link = element('a', t('Open shared trip'));
  link.href = '/shared/';
  reader.append(link);
}

function expired() {
  const reason = store?.expiry();
  if (reason === 'clock') return 'The device clock moved back. Saved days and unsent visits were removed. Sent visits may already be saved.';
  if (reason === 'expired-pending') return 'Unsent visits expired. Check the live trip before recording them again.';
  if (reason === 'expired-sealed') return 'Saved days expired. Sent visits may already be saved. Check the live trip.';
  return 'No unexpired saved days on this device.';
}

async function check(focus = false, approved, retry = true) {
  if (syncing || document.hidden) return;
  const saved = read();
  if (!saved) return forget(expired());
  if (foreign(saved)) {
    active = null;
    dates.clear();
    status = 'No saved days for this link.';
    return render();
  }
  const selection = saved.selection;
  syncing = true;
  offlinePause = undefined;
  status = 'Checking access and queued visits…';
  render();
  const current = saved.pending;
  const review = { approved };
  let result;
  try { result = await reconcileDays(store, syncRequest, hosted, false, review); }
  catch { result = current ? 'waiting' : 'unchecked'; }
  offer = review.offer;
  syncing = false;
  const latest = read();
  if (!latest && (store?.expiry() || result === 'absent')) return forget(expired());
  if (!latest) return forget(result === 'denied-sealed' ? 'Access ended. Sent visits may already be saved on the trip.'
    : result === 'unavailable' ? 'The updated trip cannot be saved offline. The local copy was removed.'
    : result === 'confirmed-unavailable' ? 'Visits confirmed. The updated trip cannot be saved offline. The local copy was removed.'
    : result === 'denied' ? 'Access ended. Saved days and unsent visits were removed.'
    : result === 'confirmed-removed' ? 'Visits confirmed. The saved dates changed, so the local copy was removed.'
    : result === 'removed' ? 'The saved dates changed. The local copy was removed.' : 'Saved days removed');
  if (selection !== latest.selection || foreign(latest)) return check();
  if (result === 'changed' && retry && !approved) return check(focus, undefined, false);
  active = selection;
  if (result === 'offline-saved' && saved.paused === latest.paused) offlinePause = latest.paused;
  status = latest.paused === 'permissions' ? 'Permissions changed. Sign in again to check the saved visits.'
    : latest.paused === 'signin' && !latest.pending ? 'Sign in again to check saved days.'
    : latest.paused === 'signin' ? 'Sign in again to sync saved days. Your queued visits are still on this device.'
    : offlinePause ? 'Offline · using the verified saved copy. Reconnect and select this trip to sync.'
    : ['different', 'elsewhere'].includes(latest.paused) ? 'Another trip is selected. Open saved days to resume.'
    : result === 'changed' ? 'The queue changed in another tab. Check the saved visits and sync again.'
    : latest.conflict && offer && offer.scope !== latest.snapshot.scope ? 'Permissions changed. Review the saved visits before sending.'
    : latest.conflict ? 'The trip changed. Nothing was resubmitted. Check the live trip before recording these visits again.'
    : result === 'confirmed' ? 'Visits confirmed'
    : result === 'ready' ? 'Saved days checked'
    : result === 'unchecked' && navigator.onLine ? 'Could not check saved days. Try again when connected.'
    : current ? 'We could not confirm the queued visits. Retry when connected.'
    : 'Offline · showing saved days only';
  render();
  if (focus) message.focus();
}

function updateAge(saved) {
  const age = document.getElementById('saved-age');
  if (!age) return;
  const { savedAt, snapshot: { trip } } = saved;
  age.textContent = t(trip.days.length === 1 ? '{0} saved day · {1} min ago · Expires {2}'
    : '{0} saved days · {1} min ago · Expires {2}', trip.days.length,
    Math.max(0, Math.floor((Date.now() - savedAt) / 60000)), new Date(savedAt + lifetime).toLocaleString(locale()));
}

function printHint() {
  document.body.dataset.printHint = t('Open the shared trip online to choose days and print its itinerary.');
}
installLanguage(shared, () => {
  printHint();
  render();
});
printHint();
window.addEventListener('online', () => {
  if (!read()) return location.reload();
  void check();
});
window.addEventListener('hashchange', () => {
  active = null;
  render();
  void check();
});
window.addEventListener('storage', event => {
  if (event.key !== daysKey && event.key !== null) return;
  const latest = read();
  if (!latest || latest.selection !== active) {
    active = null;
    status = 'Saved days changed in another tab. Reopen to check access.';
  }
  render();
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    active = null;
    reader.replaceChildren();
  } else void check();
});
window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
setInterval(() => {
  if (!active) return;
  const saved = read();
  if (!saved) return forget(expired());
  updateAge(saved);
}, 1000);
void check();
