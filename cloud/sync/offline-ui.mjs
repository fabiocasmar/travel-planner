import { syncRequest } from './client.mjs';
import { offlineStore } from './offline.mjs';

const shell = 'travel-planner-shared-shell-v1';
const dayMs = 86400000;
const element = (tag, text) => {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
};

async function install() {
  const registration = await navigator.serviceWorker.register('./offline-worker.mjs', { scope: './' });
  const worker = registration.installing ?? registration.waiting ?? registration.active;
  if (!worker) throw new Error('Offline support unavailable.');
  await new Promise((resolve, reject) => {
    function check() {
      if (worker.state === 'activated') resolve();
      if (worker.state === 'redundant') reject(new Error('Offline support unavailable.'));
    }
    worker.addEventListener('statechange', check);
    check();
  });
  const cache = await caches.open(shell);
  if (!await cache.match(new URL('./', location.href))) throw new Error('Offline support unavailable.');
}

export async function createOfflineDay() {
  let store;
  try {
    store = offlineStore(localStorage);
    store.read();
  } catch {
    return {};
  }
  const initial = store.read();
  let state, client, timer, age, saving = false, closed = false;
  const panel = element('div', '');
  panel.id = 'offline-day';

  function clear() {
    clearInterval(timer);
    store.clear();
    panel.replaceChildren();
  }

  function followAge() {
    clearInterval(timer);
    timer = setInterval(() => {
      const saved = store.read();
      if (!saved) {
        clear();
        if (state?.trip?.offlineDay) client.close();
        return;
      }
      if (age) age.textContent = describe(saved);
    }, 15000);
  }

  function describe(saved) {
    const time = new Date(saved.savedAt).toLocaleString();
    return 'Saved day · Revision ' + saved.snapshot.trip.revision + ' · ' + time
      + ' · ' + saved.ageMinutes + ' min ago · Expires ' + new Date(saved.savedAt + dayMs).toLocaleString();
  }

  function render() {
    panel.replaceChildren();
    const saved = store.read();
    if (saved) {
      age = element('small', describe(saved));
      const remove = element('button', 'Remove offline copy');
      remove.onclick = () => {
        clear();
        if (state.trip.offlineDay) client.close();
        else render();
      };
      panel.append(age, remove);
      followAge();
    }
    if (!navigator.serviceWorker || state.phase !== 'confirmed') return;
    const days = state.trip.days.filter(d => d.date);
    if (!days.length) return;
    const details = element('details', '');
    const picker = element('select', '');
    const label = element('label', 'Day to keep offline');
    for (const day of days) picker.add(new Option('Day ' + (day.offset + 1) + ' · ' + day.date, day.dayId));
    if (saved) picker.value = saved.dayId;
    label.append(picker);
    const save = element('button', 'Save day offline');
    const note = element('small', 'Personal devices only. Anyone using this browser can see the saved day, including locations. One completion can wait for reconnection. Local access can outlast a permission change until you reconnect or the copy expires after 24 hours.');
    save.onclick = async () => {
      const snapshot = state;
      const selected = picker.value;
      if (saving || snapshot.phase !== 'confirmed') return;
      saving = save.disabled = true;
      try {
        await install();
        if (closed || state !== snapshot) return;
        store.save(snapshot, selected);
        render();
      } catch {
        note.textContent = 'Could not save the day. Check browser storage and try again while connected.';
      } finally {
        saving = save.disabled = false;
      }
    };
    details.append(element('summary', 'Offline access'), note, label, save);
    panel.append(details);
  }

  function forgetOnExit(reason) {
    closed = true;
    clearInterval(timer);
    if (reason === 'signedOut' || reason === 'denied') clear();
  }

  window.addEventListener('storage', event => {
    if (closed || !state?.scope || !age) return;
    const stored = store.read();
    if (!stored || stored.snapshot.scope !== state.scope) client.close();
  });
  window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
  // Network interfaces can report online while the service is unreachable.
  // Prefer a real session check. Never fall back on an authorization failure.
  let savedDay = false;
  if (initial) {
    try {
      await syncRequest('load', { scope: initial.snapshot.scope }, AbortSignal.timeout(4000));
    } catch (error) {
      if (error?.status >= 400 && error.status < 500) {
        clear();
        return {};
      }
      savedDay = !!store.read();
    }
  }
  // When online, present no data from a previous sign-in while checking scope.
  // Only a saved completion needs the prior scope to retry with its original key.
  const snapshot = savedDay ? {
    ...initial.snapshot,
    trip: { ...initial.snapshot.trip, expenses: [], offlineDay: true },
  } : initial?.pending ? { scope: initial.snapshot.scope } : undefined;
  return {
    snapshot, pending: initial?.pending,
    mount(container, context) {
      client = context.client;
      state = context.state;
      if (!panel.isConnected) container.append(panel);
      if (state.phase === 'confirmed' && !state.trip.offlineDay) store.refresh(state);
      render();
    },
    onPending: (value, scope) => store.queue(value, scope),
    onExit: forgetOnExit,
  };
}
