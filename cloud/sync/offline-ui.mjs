import { rejected, retryDelay, syncRequest } from './client.mjs';
import { daysKey, offlineStore } from './offline.mjs';
import { dayControls } from './device-days.mjs';

const dayMs = 86400000;
const element = (tag, text) => {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
};

// Ask the active controller about its own release. Other workers may
// still be installing, or old caches may survive interrupted cleanup.
function shellVersion(worker) {
  return new Promise(resolve => {
    const { port1, port2 } = new MessageChannel();
    const timer = setTimeout(() => finish(), 4000);
    function finish(version) {
      clearTimeout(timer);
      port1.close();
      resolve(version);
    }
    port1.onmessage = event => finish(event.data);
    port1.onmessageerror = () => finish();
    try { worker.postMessage('shared-shell-version', [port2]); }
    catch { finish(); }
  });
}

function waitForActivation(worker) {
  return new Promise(resolve => {
    const timer = setTimeout(() => finish(false), 30000);
    function finish(settled) {
      clearTimeout(timer);
      worker.removeEventListener('statechange', check);
      resolve(settled);
    }
    function check() {
      if (worker.state === 'activated' || worker.state === 'redundant') finish(true);
    }
    worker.addEventListener('statechange', check);
    check();
  });
}

async function install() {
  const registration = await navigator.serviceWorker.register('./offline-worker.mjs', { scope: './' });
  // A release may activate while the response is in flight. Check the
  // replacement once and keep the prior saved day if readiness is unknown.
  for (let attempt = 0; attempt < 2; attempt++) {
    // A v1 worker cannot answer version requests. Give a pending
    // replacement time to activate, even on the first save after upgrade.
    const worker = registration.installing ?? registration.waiting ?? registration.active;
    if (!worker || !await waitForActivation(worker)) break;
    if (worker !== registration.active) continue;
    const version = await shellVersion(worker);
    const ready = typeof version === 'string' && /^[a-f0-9]{64}$/.test(version)
      && await caches.match(registration.scope, { cacheName: 'travel-planner-shared-shell-' + version });
    if (worker !== registration.active) continue;
    if (worker.state === 'activated' && ready) return;
    // The update may have started while the old worker was unresponsive.
    if (!registration.installing && !registration.waiting) break;
  }
  throw new Error('Offline support unavailable.');
}

const localTrip = trip => ({ ...trip, expenses: [], offlineDay: true });

// A tab switch must not turn the full in-memory trip into an offline copy.
// Re-read the opt-in projection so removal and expiry also apply on return.
export function savedDay(store, { scope, role, trip, pending }) {
  const saved = store.read();
  if (!saved || saved.snapshot.scope !== scope || saved.snapshot.role !== role
      || saved.snapshot.trip.tripId !== trip?.tripId
      || (saved.pending && saved.pending.key !== pending?.key)) return;
  return localTrip(saved.snapshot.trip);
}

// Never use a snapshot captured before an asynchronous session check. A
// different tab may have signed out, changed trips, or queued a completion.
export async function resumeDay(store, request = syncRequest) {
  const initial = store.read();
  if (!initial) return {};
  const { scope } = initial.snapshot;
  let unreachable = false, wait = 0;
  try {
    const verified = await request('load', { scope }, AbortSignal.timeout(4000));
    if (verified.scope !== scope || verified.role !== initial.snapshot.role) {
      if (store.read()?.snapshot.scope === scope) store.clear();
      return {};
    }
  } catch (error) {
    if (rejected(error)) {
      if (store.read()?.snapshot.scope === scope) store.clear();
      return {};
    }
    unreachable = true;
    if (error?.status) wait = retryDelay(error);
  }
  const current = store.read();
  if (!current || current.snapshot.scope !== scope || current.dayId !== initial.dayId) return {};
  const snapshot = unreachable ? {
    ...current.snapshot, trip: localTrip(current.snapshot.trip),
  } : current.pending ? { scope } : undefined;
  return { snapshot, pending: current.pending, wait };
}

export async function createOfflineDay({ t, locale, calendarDate, bindText }) {
  // Translate the existing controls so the chosen day and a pending save survive.
  const labelFor = (tag, read) => bindText(element(tag, ''), read);
  let store;
  try {
    store = offlineStore(localStorage);
    store.read();
  } catch {
    return {};
  }
  let resume;
  try {
    resume = await resumeDay(store);
  } catch {
    return {};
  }
  let state, client, timer, age, saving = false, closed = false;
  const multiple = dayControls({ t, locale, calendarDate, bindText }, false, () => safely(render));
  let savedRequest = resume.pending?.key;
  let live = false;
  const panel = element('div', '');
  panel.id = 'offline-day';

  function clear() {
    clearInterval(timer);
    store.clear();
    panel.replaceChildren();
  }

  function removeCopy() {
    clear();
    if (!state?.trip?.offlineDay) return render();
    // A projection used during a visibility check is temporary. Preserve
    // the live session and its online handler until it can verify access.
    if (live) client.hideSavedDay();
    else client.close();
  }

  function projectionChanged(saved) {
    const trip = state.trip;
    if (!trip?.offlineDay) return false;
    const next = saved.snapshot;
    return next.scope !== state.scope || next.role !== state.role || next.trip.tripId !== trip.tripId
      || saved.dayId !== trip.days[0].dayId || next.trip.revision !== trip.revision
      // Storage can be full. A missing persisted key only means removal
      // if this tab previously saved that exact completion.
      || (saved.pending ? saved.pending.key !== state.pending?.key
        : Boolean(state.pending && savedRequest === state.pending.key));
  }

  function retireProjection() {
    if (!live) return client.close();
    client.hideSavedDay();
  }

  function followAge() {
    clearInterval(timer);
    timer = setInterval(() => {
      const saved = store.read();
      if (!saved) {
        return removeCopy();
      }
      if (projectionChanged(saved)) return retireProjection();
      if (age) bindText(age, () => describe(saved));
    }, 15000);
  }

  function describe(saved) {
    const time = new Date(saved.savedAt).toLocaleString(locale());
    return t('Saved day · Revision ') + saved.snapshot.trip.revision + ' · ' + time
      + ' · ' + saved.ageMinutes + t(' min ago · Expires ') + new Date(saved.savedAt + dayMs).toLocaleString(locale());
  }

  function render() {
    panel.replaceChildren();
    const saved = store.read();
    if (saved) {
      age = labelFor('small', () => describe(saved));
      const remove = labelFor('button', () => t('Remove offline copy'));
      remove.onclick = removeCopy;
      panel.append(age, remove);
      followAge();
    }
    multiple.refresh();
    if (!navigator.serviceWorker || state.phase !== 'confirmed' || localStorage.getItem(daysKey)) return;
    const days = state.trip.days.filter(d => d.date);
    if (!days.length) return;
    const details = element('details', '');
    const picker = element('select', '');
    const label = labelFor('label', () => t('Day to keep offline'));
    for (const day of days) {
      const text = () => t('Day ') + (day.offset + 1) + ' · ' + calendarDate(day.date);
      picker.add(bindText(new Option('', day.dayId), text));
    }
    if (saved) picker.value = saved.dayId;
    label.append(picker);
    const save = labelFor('button', () => t('Save day offline'));
    const note = labelFor('small', () => t('Personal devices only. Anyone using this browser can see the saved day, including locations. One completion can wait for reconnection. Local access can outlast a permission change until you reconnect or the copy expires after 24 hours.'));
    save.onclick = async () => {
      const snapshot = state;
      const selected = picker.value;
      if (saving || snapshot.phase !== 'confirmed') return;
      saving = save.disabled = true;
      try {
        await install();
        if (closed || state !== snapshot) return;
        if (localStorage.getItem(daysKey)) return render();
        store.save(snapshot, selected);
        render();
      } catch {
        bindText(note, () => t('Could not save the day. Check browser storage and try again while connected.'));
      } finally {
        saving = save.disabled = false;
      }
    };
    details.append(labelFor('summary', () => t('Offline access')), note, label, save);
    panel.append(details);
  }

  function forgetOnExit(reason) {
    closed = true;
    clearInterval(timer);
    if (reason === 'signedOut' || reason === 'denied') clear();
  }

  window.addEventListener('storage', event => {
    if (closed || !state?.scope) return;
    safely(() => {
      const stored = store.read();
      if (event.key === null || (stored && stored.snapshot.scope !== state.scope)) return client.close();
      if (stored) {
        // Never keep showing locations or completion actions for a
        // projection another tab has replaced or edited.
        if (projectionChanged(stored)) return retireProjection();
        if (!age) render();
        else age.textContent = describe(stored);
      } else if (age) {
        // Expiry and removal affect the saved projection only. Sign-out
        // travels separately, even when this browser has no saved copy.
        clearInterval(timer);
        age = undefined;
        if (state.trip?.offlineDay) return retireProjection();
        render();
      }
    });
  });
  window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
  function safely(action) {
    try {
      action();
    } catch {
      clearInterval(timer);
      panel.replaceChildren(labelFor('small', () => t('Offline storage unavailable. Keep this page open until changes are confirmed.')));
    }
  }
  return {
    ...resume,
    beforeSignOut: multiple.beforeSignOut,
    readSavedDay(current) {
      try {
        return savedDay(store, current);
      } catch {
        return undefined;
      }
    },
    canReplay(request, scope) {
      if (request.key !== savedRequest) return true;
      try {
        const latest = store.read();
        return latest?.snapshot.scope === scope && latest.pending?.key === request.key;
      } catch {
        return false;
      }
    },
    mountOffline(container, context) {
      client = context.client;
      state = context.state;
      if (state.trip && !state.trip.offlineDay && !state.refreshing) live = true;
      multiple.mountOffline(container, context);
      if (!panel.isConnected) container.append(panel);
      safely(render);
    },
    onConfirmed: snapshot => safely(() => {
      multiple.onConfirmed(snapshot);
      store.refresh(snapshot);
      render();
    }),
    onPending: (value, scope, key) => safely(() => {
      // A quota failure leaves the edit in this tab only. Do not require
      // the missing persisted key when replaying it after reauthorization.
      store.queue(value, scope, key);
      if (value && state?.trip?.offlineDay && store.read()?.pending?.key === value.key) savedRequest = value.key;
    }),
    onExit(reason) {
      multiple.onExit(reason);
      forgetOnExit(reason);
    },
  };
}
