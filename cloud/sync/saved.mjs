import { syncRequest } from './client.mjs';
import { daysCache, daysKey, deviceDays, lifetime, reconcileDays } from './offline.mjs';
import { shared } from './i18n/shared.mjs';
import { calendarDate, installLanguage, locale, t } from './i18n/language.mjs';

const reader = document.getElementById('reader');
const message = document.getElementById('message');
let store, active, syncing = false, status = 'Checking access…';
const hosted = navigator.serviceWorker?.controller?.scriptURL === new URL('/install-worker.js', location.origin).href;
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
function forget(reason) {
  active = null;
  dates.clear();
  status = reason;
  let removed = false;
  try {
    store?.clear();
    removed = Boolean(store && !store.read());
  } catch { /* Keep any inaccessible data out of the page. */ }
  if (!removed) status = 'Clear this browser’s site data to finish removal.';
  if (window.caches) void caches.delete(daysCache).catch(() => {});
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
  const { scope, role } = read()?.snapshot ?? {};
  const removed = forget('Saved days removed');
  signalExit('travel-planner:shared-session');
  try {
    const result = await syncRequest('signOut', { scope }, AbortSignal.timeout(8000));
    if (result.ended !== true) throw new Error();
    if (role === 'owner') signalExit('planner-owner-sign-out');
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

function render() {
  reader.replaceChildren();
  message.textContent = t(status);
  if (document.hidden) return;
  const saved = active && read();
  if (saved && active === saved.selection && !foreign(saved) && saved.paused) {
    dates.clear();
    if (saved.paused === 'different' && hosted) {
      reader.append(button(t('Return to saved trip'), () => returnToSavedTrip(saved.selection)));
    }
    const signIn = element('a', t('Reopen the planner'));
    signIn.href = hosted ? '/' : '/shared/';
    reader.append(signIn, button(t('Remove saved days'), () => forget('Saved days removed')));
    return;
  }
  if (!saved || active !== saved.selection || foreign(saved)) {
    if (location.hash.startsWith('#trip=')) {
      reader.append(button(t('Try again'), () => location.reload()));
      return;
    }
    const back = element('a', t('Reopen the planner'));
    back.href = '/shared/';
    reader.append(back);
    return;
  }
  const { snapshot: { trip, role }, pending, sealed, conflict } = saved;
  const age = element('small');
  age.id = 'saved-age';
  reader.append(element('h2', trip.title), age,
    element('p', t('This copy can stay visible until it expires or reconnects, even if access changes.')));
  updateAge(saved);
  if (!conflict) {
    const sync = button(t('Sync now'), () => check(true));
    sync.disabled = syncing;
    reader.append(sync);
  }
  const remove = button(t('Remove saved days'), () => forget('Saved days removed'));
  const exit = button(t('Sign out'), signOut);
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
      else if (role !== 'viewer' && !sealed && !conflict && !syncing) {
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
          try {
            await navigator.locks.request(daysKey, () => store.confirm(visit.visitId, input.value, saved.selection));
            status = 'Visit queued on this device';
          } catch { status = 'Visit was not queued. Check storage, the saved days and the 30-visit limit.'; }
          render();
          message.focus();
        });
        row.append(label, confirm);
      }
      section.append(row);
    }
    reader.append(section);
  }
  const link = element('a', t('Open shared trip'));
  link.href = '/shared/';
  reader.append(link);
}

async function check(focus = false) {
  if (syncing || document.hidden) return;
  const saved = read();
  if (!saved) return forget('No unexpired saved days on this device.');
  if (foreign(saved)) {
    active = null;
    dates.clear();
    status = 'No saved days for this link.';
    return render();
  }
  const selection = saved.selection;
  syncing = true;
  const current = saved.pending;
  let result;
  try { result = await reconcileDays(store, syncRequest, hosted); }
  catch { result = 'waiting'; }
  syncing = false;
  const latest = read();
  if (!latest) return forget(result === 'denied' ? 'Access ended. Saved days and unsent visits were removed.'
    : result === 'confirmed-removed' ? 'Visits confirmed. The saved dates changed, so the local copy was removed.'
    : result === 'removed' ? 'The saved dates changed. The local copy was removed.' : 'Saved days removed');
  if (selection !== latest.selection || foreign(latest)) return check();
  active = selection;
  status = latest.paused === 'signin' ? 'Sign in again to sync saved days. Your queued visits are still on this device.'
    : latest.paused === 'different' ? 'Another trip is selected. Open saved days to resume.'
    : latest.conflict ? 'The trip changed. Nothing was resubmitted. Check the live trip before recording these visits again.'
    : result === 'confirmed' ? 'Visits confirmed'
    : result === 'ready' ? 'Saved days checked'
    : current ? 'We could not confirm the queued visits. Retry when connected.'
    : 'Offline · showing saved days only';
  render();
  if (focus) message.focus();
}

function updateAge(saved) {
  const age = document.getElementById('saved-age');
  if (!age) return;
  const { savedAt, snapshot: { trip } } = saved;
  age.textContent = t('{0} saved days · {1} min ago · Expires {2}', trip.days.length,
    Math.floor((Date.now() - savedAt) / 60000), new Date(savedAt + lifetime).toLocaleString(locale()));
}

installLanguage(shared, render);
window.addEventListener('online', () => check());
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
  if (!saved) return forget('No unexpired saved days on this device.');
  updateAge(saved);
}, 1000);
void check();
