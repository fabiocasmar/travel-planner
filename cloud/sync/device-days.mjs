import { syncRequest } from './client.mjs';
import { confirmSavedSignOut, daysCache, daysKey, deviceDays, lifetime, reconcileDays, removalControl, sameGrant } from './offline.mjs';

const files = ['saved.html', 'saved.mjs', 'offline.mjs', 'client.mjs', 'style.css',
  'domain/today.mjs', 'ui/today.mjs',
  'i18n/language.mjs', 'i18n/shared.mjs', 'i18n/domain.mjs'];

// Cache only fixed, non-personal reader resources after explicit opt-in.
// The service worker always tries the network before using the reader.
async function prepare(planner) {
  const path = planner ? '/install-worker.js' : '/shared/offline-worker.mjs';
  const registration = await navigator.serviceWorker.register(path, {
    scope: planner ? '/' : '/shared/', updateViaCache: 'none',
  });
  const worker = registration.installing ?? registration.waiting ?? registration.active;
  if (!worker) throw new Error('Unavailable');
  if (worker.state !== 'activated') await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Unavailable')), 15000);
    worker.addEventListener('statechange', () => {
      if (!['activated', 'redundant'].includes(worker.state)) return;
      clearTimeout(timeout);
      if (worker.state === 'activated') resolve();
      else reject(new Error('Unavailable'));
    });
  });
  // Refuse to promise an offline launch if an older worker is still
  // active during migration or rollback.
  const channel = new MessageChannel();
  try {
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Unavailable')), 3000);
      channel.port1.onmessage = event => {
        if (event.data !== daysCache) return;
        clearTimeout(timeout);
        resolve();
      };
      worker.postMessage('reader-version', [channel.port2]);
    });
  } finally { channel.port1.close(); }
  const cache = await caches.open(daysCache);
  await cache.addAll(files.map(file => new Request('/shared/' + file, {
    cache: 'no-store', credentials: 'same-origin', redirect: 'error', signal: AbortSignal.timeout(12000),
  })));
}

export function hostedDays(language) {
  return dayControls(language, true);
}

export function dayControls({ t, locale, calendarDate, bindText }, planner = false, changed = () => {}) {
  const label = (tag, read) => bindText(document.createElement(tag), read);
  const panel = document.createElement('div');
  let state, client, notice, loading = false, closed = false, timer;
  const root = document.createElement('div');
  const message = document.createElement('div');
  message.role = 'status';
  root.className = 'device-days';
  root.append(message, panel);
  let store, picker, selection, failure, confirmedSelection;
  let lastMessage = '', handledExpiry, noticeRevision, confirmedRevision;
  function announce(text = '') {
    if (lastMessage === text) return;
    lastMessage = text;
    bindText(message, () => text ? t(text) : '');
  }
  const alert = document.createElement('p');
  alert.role = 'alert';
  alert.tabIndex = -1;
  try { store = deviceDays(localStorage); }
  catch { /* The online planner remains usable when storage is blocked. */ }

  function forget() {
    clearInterval(timer);
    store?.clear();
  }

  function render() {
    const focused = document.activeElement;
    if (picker) {
      const { scope, details, boxes } = picker;
      selection = details.open ? { scope,
        dates: new Map(boxes.filter(input => input.checked).map(input => [input.value, input.dataset.date])),
        focus: boxes.find(input => input === focused)?.value,
      } : undefined;
      picker = undefined;
    }
    if (state?.scope && selection?.scope !== state.scope) selection = undefined;
    if (state?.scope && failure?.scope !== state.scope) failure = undefined;
    panel.replaceChildren();
    clearInterval(timer);
    if (closed || !state?.scope) return announce();
    if (state.refreshing) return;
    message.hidden = Boolean(failure);
    const revision = state.trip.revision;
    if (noticeRevision != null && revision > noticeRevision) notice = undefined;
    if (failure) {
      bindText(alert, () => t('Could not save these days. Check storage and reconnect to the latest trip.'));
      panel.append(alert);
    }
    let saved;
    try {
      if (!store || !navigator.serviceWorker || !window.caches || !navigator.locks) throw new Error();
      saved = store.read();
      if (saved && saved.snapshot.trip.tripId !== state.trip.tripId) {
        const link = label('a', () => t('Open saved days'));
        link.href = '/shared/saved.html';
        announce();
        panel.append(label('p', () => t('Another trip is selected. Open saved days to resume.')), link);
        return;
      }
      if (saved && (saved.snapshot.scope !== state.scope || saved.snapshot.role !== state.role)
          && !(planner && sameGrant(saved, state))) {
        forget();
        notice = saved.sealed ? 'Access ended. Sent visits may already be saved on the trip.'
          : 'Access ended. Saved days and unsent visits were removed.';
        saved = null;
      }
    } catch {
      announce();
      panel.append(label('small', () => t('Offline storage is unavailable on this device.')));
      return;
    }
    if (!saved) {
      const expired = store.expiry() !== handledExpiry ? store.expiry() : undefined;
      handledExpiry = store.expiry();
      if (expired === 'clock') notice = 'The device clock moved back. Saved days and unsent visits were removed. Sent visits may already be saved.';
      if (expired === 'expired-sealed') notice = 'Saved days expired. Sent visits may already be saved. Check the live trip.';
      if (expired === 'expired-pending') notice = 'Unsent visits expired. Check the live trip before recording them again.';
      confirmedSelection = undefined;
      if (notice && notice !== lastMessage) noticeRevision = revision;
      announce(notice);
    }
    if (saved) {
      handledExpiry = notice = noticeRevision = undefined;
      const count = saved.snapshot.trip.days.length;
      const age = () => t(count === 1 ? '{0} saved day · {1} min ago · Expires {2}'
        : '{0} saved days · {1} min ago · Expires {2}', count,
        Math.max(0, Math.floor((Date.now() - saved.savedAt) / 60000)), new Date(saved.savedAt + lifetime).toLocaleString(locale()));
      const stamp = label('small', age);
      const link = label('a', () => t('Open saved days'));
      link.href = '/shared/saved.html';
      const remove = removalControl(saved, store, (tag, key) => label(tag, () => t(key)), () => {
        render();
        changed();
        panel.querySelector('summary')?.focus();
      }, render);
      panel.append(stamp, link, remove);
      // The live watch can deliver the confirmation itself before or
      // after the receipt. Dismiss only on a later, independent revision.
      if (confirmedSelection && confirmedRevision == null) confirmedRevision = saved.snapshot.trip.revision;
      if (saved.pending || saved.selection !== confirmedSelection || revision > confirmedRevision) {
        confirmedSelection = confirmedRevision = undefined;
      }
      if (saved.pending && saved.snapshot.scope !== state.scope) {
        announce('Permissions changed. Review the saved visits before sending.');
      } else if (saved.pending) {
        announce(saved.conflict ? 'The trip changed. Review your saved visits before removing this copy.'
          : 'Open saved days to check queued visits. Removing this copy discards them.');
      } else announce(confirmedSelection ? 'Visits confirmed' : '');
      timer = setInterval(() => {
        try {
          if (store.read()?.selection !== saved.selection) return render();
          bindText(stamp, age);
        } catch { render(); }
      }, 15000);
    }
    if (state.phase !== 'confirmed' || saved?.pending) return;
    const days = state.trip.days.filter(day => day.date);
    if (!days.length || (!planner && localStorage.getItem('travel-planner:single-day:v1'))) return;
    const details = document.createElement('details');
    const group = document.createElement('fieldset');
    group.append(label('legend', () => t('Choose up to 14 dated days')));
    const boxes = [];
    for (const day of days) {
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.dataset.date = day.date;
      box.checked = selection ? selection.dates.get(day.dayId) === day.date
        : Boolean(saved?.snapshot.trip.days.some(row => row.dayId === day.dayId));
      box.value = day.dayId;
      boxes.push(box);
      const row = label('label', () => t('Day ') + (day.offset + 1) + ' · ' + calendarDate(day.date));
      row.append(box);
      group.append(row);
    }
    const note = label('p', () => t('Personal devices only. Access changes are verified online after a successful sign-in. Otherwise anyone using this browser can see saved locations for up to 24 hours. Removing the copy discards unsent visits.'));
    const save = label('button', () => t('Save selected days'));
    const status = document.createElement('p');
    status.role = 'alert';
    status.tabIndex = -1;
    group.disabled = save.disabled = loading;
    save.onclick = async () => {
      if (loading || state.phase !== 'confirmed') return;
      const current = state;
      const ids = boxes.filter(box => box.checked).map(box => box.value);
      if (!ids.length || ids.length > 14) {
        bindText(status, () => t('Select between 1 and 14 days.'));
        return status.focus();
      }
      failure = notice = undefined;
      alert.remove();
      loading = group.disabled = save.disabled = true;
      try {
        await prepare(planner);
        const fresh = await syncRequest('load', { scope: current.scope }, AbortSignal.timeout(8000));
        if (closed || current !== state || !panel.isConnected || fresh.scope !== current.scope
            || fresh.role !== current.role || fresh.trip.revision !== current.trip.revision
            || fresh.trip.tripId !== current.trip.tripId) throw new Error();
        await navigator.locks.request(daysKey, () => {
          if (closed || current !== state || store.read()?.selection !== saved?.selection) throw new Error();
          store.save(fresh, ids);
        });
        picker = selection = undefined;
        loading = false;
        render();
        changed();
        panel.querySelector('a')?.focus();
      } catch (error) {
        try {
          if (!store.read()) await caches.delete(daysCache);
          else if ([401, 403].includes(error.status)) {
            void reconcileDays(store, syncRequest, planner, true).then(checked, render);
          }
        } catch { /* Show the same visible failure if cleanup is blocked. */ }
        if (closed || current.scope !== state?.scope) return;
        loading = false;
        failure = { scope: current.scope };
        const keepFocus = panel.contains(document.activeElement) || document.activeElement === document.body;
        render();
        if (keepFocus && alert.isConnected) alert.focus();
      } finally {
        loading = group.disabled = save.disabled = false;
      }
    };
    details.append(label('summary', () => t('Keep days on this device')), note, group, save, status);
    details.open = Boolean(selection);
    picker = { scope: state.scope, details, boxes };
    panel.append(details);
    if (focused === alert && alert.isConnected) alert.focus({ preventScroll: true });
    else boxes.find(input => input.value === selection?.focus)?.focus({ preventScroll: true });
  }

  function checked(outcome, selectionId) {
    if (outcome === 'confirmed') {
      confirmedSelection = selectionId;
      confirmedRevision = undefined;
    }
    if (outcome === 'confirmed-removed') notice = 'Visits confirmed. The saved dates changed, so the local copy was removed.';
    if (outcome === 'denied-sealed') notice = 'Access ended. Sent visits may already be saved on the trip.';
    if (outcome === 'denied') notice = 'Access ended. Saved days and unsent visits were removed.';
    if (outcome === 'removed') notice = 'The saved dates changed. The local copy was removed.';
    if (outcome === 'unavailable') notice = 'The updated trip cannot be saved offline. The local copy was removed.';
    if (outcome === 'confirmed-unavailable') notice = 'Visits confirmed. The updated trip cannot be saved offline. The local copy was removed.';
    render();
  }

  window.addEventListener('storage', event => {
    if (closed) return;
    if (event.key === 'travel-planner:shared-session' && event.newValue === 'signedOut') return client?.close();
    if (event.key === daysKey || event.key === null) render();
  });
  return {
    planner,
    beforeSignOut: () => confirmSavedSignOut(t),
    refresh: render,
    mountOffline(container, context) {
      if (state?.scope !== context.state.scope) {
        notice = noticeRevision = confirmedSelection = confirmedRevision = undefined;
        announce();
      }
      state = context.state;
      client = context.client;
      if (!root.isConnected) container.append(root);
      render();
    },
    onConfirmed(snapshot) {
      let saved;
      try { saved = store?.read(); } catch { return; }
      if (!saved) return;
      if (saved.snapshot.scope !== snapshot.scope
          && !(planner && snapshot.role === 'viewer' && sameGrant(saved, snapshot))) {
        void reconcileDays(store, syncRequest, planner, true).then(checked, render);
        return;
      }
      // Use the application's scoped read only as a trigger. A queued
      // confirmation obtains fresh authorization immediately before replay.
      if (saved.paused || (saved.pending && !saved.conflict)) {
        void reconcileDays(store, syncRequest, planner).then(result => checked(result, saved.selection), render);
      } else if (!saved.pending && navigator.locks) {
        void navigator.locks.request(daysKey, () => {
          if (!closed && store.read()?.selection === saved.selection) return store.refresh(snapshot);
        }).then(outcome => { if (outcome) checked(outcome); }, render);
      }
    },
    onExit(reason) {
      closed = true;
      picker = selection = failure = undefined;
      clearInterval(timer);
      if (reason === 'signedOut') forget();
      else if (reason === 'denied' && store) void reconcileDays(store, syncRequest, planner, true).catch(() => {});
    },
  };
}
