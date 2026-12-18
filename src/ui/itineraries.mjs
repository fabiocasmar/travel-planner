import { bindText, feedback, locale, t, travelMode } from '../i18n/language.mjs';
import { pageSession } from '../storage/cloud-cache.mjs';
import { button, el } from './controls.mjs';

const unavailable = {
  current: 'This version already matches the current itinerary.',
  calendar: 'The trip dates or days changed. Choose a version with the current calendar.',
  missing: 'An activity or place is missing. Restoring it could bring back deleted data.',
  protected: 'This schedule conflicts with current constraints or a protected stop. Choose another version.',
};

function stop(label, item) {
  const block = el('div');
  const position = () => item.day ? t('Day {0} · Stop {1}', item.day, item.position) : t('Pending · Stop {0}', item.position);
  const details = () => [item.time, item.timeZone, item.durationMinutes && t('{0} min', item.durationMinutes),
    item.fixed && t('Fixed'), item.location, item.city, travelMode(item.mode)].filter(Boolean).join(' · ');
  block.append(bindText(el('small'), () => t(label) + ' · ' + position()), el('strong', item.name));
  if (details()) block.append(bindText(el('span'), details));
  return block;
}

const settings = [
  ['startTime', 'Start time'], ['origin', 'Start location'], ['timeZone', 'Day time zone'],
  ['returnTo', 'Return location'], ['returnMode', 'Return mode'], ['returnBy', 'Latest return'],
];

function dayPanel(label, day, values, other) {
  const block = el('div');
  block.append(bindText(el('small'), () => t(label) + ' · ' + t('Day {0}', day)));
  for (const [key, title] of settings) {
    if (values[key] === other[key]) continue;
    const value = () => key === 'returnMode' ? travelMode(values[key]) : values[key];
    block.append(bindText(el('span'), () => t(title) + ' · ' + (value() || t('Not set'))));
  }
  return block;
}

function action(label, run, style) {
  const read = typeof label === 'function' ? label : () => t(label);
  return bindText(button(read(), run, style), read, read);
}

export function versionsButton(request, tripId, readRevision, openTrip) {
  const title = () => t('Itinerary versions');
  const opener = action(title, start, 'quiet');
  opener.setAttribute('aria-haspopup', 'dialog');
  return opener;

  function start() {
    // A same-trip redraw keeps the sharing controls mounted. Bind the
    // comparison to the displayed revision when this dialog opens.
    const expectedRevision = readRevision();
    const dialog = el('dialog', null, 'itinerary-versions');
    const heading = bindText(el('h2'), title);
    heading.id = 'itinerary-version-heading';
    dialog.setAttribute('aria-labelledby', heading.id);
    heading.tabIndex = -1;
    const status = el('p');
    status.role = 'status';
    const rows = el('div');
    const actions = el('div', null, 'actions');
    const close = action('Cancel', () => dialog.close(), 'quiet');
    const error = el('p', null, 'error');
    error.role = 'alert';
    error.tabIndex = -1;
    error.hidden = true;
    // A rerender may swap out the opener while we still own the same
    // workspace. A different trip or signed-out page must see no preview.
    const workspace = opener.closest('#workspace');
    const session = pageSession();
    const sameTrip = () => workspace?.isConnected && !workspace.hidden
      && workspace.dataset.active === tripId && session === pageSession();
    const observer = new MutationObserver(active);
    function clearDialog() {
      observer.disconnect();
      dialog.replaceChildren();
      dialog.remove();
    }
    function active() {
      if (!dialog.open) return false;
      if (sameTrip()) return true;
      dialog.close();
      clearDialog();
      return false;
    }
    function unlock() {
      close.disabled = false;
      dialog.removeAttribute('closedby');
    }
    async function refresh() {
      if (!active()) return;
      dialog.close();
      if (!opener.isConnected) return;
      // The previous revision remains visible while the reload is in flight.
      // Reopening it here could strand a dialog attached to the old trip.
      opener.disabled = true;
      try { await openTrip(tripId); }
      finally { if (opener.isConnected) opener.disabled = false; }
    }
    function reset(message) {
      bindText(status, () => t(message));
      error.hidden = true;
      rows.replaceChildren();
      actions.replaceChildren(close);
      heading.focus();
      dialog.scrollTop = 0;
    }
    function report(cause, retry) {
      if (!active()) return;
      unlock();
      bindText(status, () => '');
      if (retry && (!cause.status || cause.status >= 500)) {
        const label = () => t('Close');
        bindText(close, label, label);
        actions.replaceChildren(close, action('Retry same restore', retry));
        bindText(error, () => t('The restore is unconfirmed. Retry the same request or reopen the trip to check the latest revision.'));
      } else {
        rows.replaceChildren();
        actions.replaceChildren(close);
        if (cause.code === 'ITINERARY_VERSION') actions.prepend(action('Back to versions', load, 'quiet'));
        else if (opener.isConnected) actions.append(action('Reload trip', refresh));
        bindText(error, () => feedback(cause.message));
      }
      error.hidden = false;
      error.focus();
    }
    async function restore(input) {
      if (!active() || close.disabled) return;
      close.disabled = true;
      dialog.setAttribute('closedby', 'none');
      error.hidden = true;
      actions.replaceChildren(close);
      bindText(status, () => t('Restoring itinerary…'));
      heading.focus();
      try {
        await request(input);
        if (!active()) return;
        unlock();
        if (opener.isConnected) return refresh();
        reset('Itinerary restored. Reopen the trip to see the latest revision.');
        const label = () => t('Close');
        bindText(close, label, label);
        close.focus();
      } catch (cause) { report(cause, () => restore(input)); }
    }
    async function compare({ id, revision }) {
      reset('Comparing itineraries…');
      const target = { tripId, expectedRevision, id };
      try {
        const result = await request({ action: 'previewItinerary', ...target });
        if (!active()) return;
        actions.prepend(action('Back to versions', load, 'quiet'));
        if (result.reason) {
          bindText(status, () => t(unavailable[result.reason]));
          return;
        }
        bindText(status, () => t('Compare revision {0} with revision {1}.', expectedRevision, revision));
        rows.append(bindText(el('p'), () => t('Payments, visit records, bookings and guest access stay unchanged. Later additions move to Pending.')));
        if (result.invalidatesDetails) {
          rows.append(bindText(el('p', null, 'error'), () => t('Changing a place or route endpoint clears affected opening hours, coordinates or transfer estimates.')));
        }
        for (const { day, before, after } of result.dayChanges ?? []) {
          const row = el('article');
          row.append(dayPanel('Current', day, before, after), dayPanel('After restore', day, after, before));
          rows.append(row);
        }
        for (const { before, after } of result.changes) {
          const row = el('article');
          row.append(stop('Current', before), stop('After restore', after));
          rows.append(row);
        }
        const input = { action: 'restoreItinerary', ...target, review: result.review, key: crypto.randomUUID() };
        actions.append(action('Restore as new revision', () => restore(input), ''));
      } catch (cause) { report(cause); }
    }
    async function load() {
      reset('Loading earlier itineraries…');
      try {
        const { versions } = await request({ action: 'itineraries', tripId });
        if (!active()) return;
        bindText(status, () => versions.length
          ? t('Compare up to five earlier itineraries from the last 30 days. Large routes may have fewer versions.')
          : t('No earlier itineraries available. Versions expire after 30 days and large routes may not fit.'));
        for (const version of versions) {
          const row = el('article');
          const date = new Date(version.at);
          const when = bindText(el('time'), () => date.toLocaleString(locale(), { dateStyle: 'medium', timeStyle: 'short' }));
          when.dateTime = date.toISOString();
          row.append(action(() => t('Compare revision {0}', version.revision), () => compare(version)), when);
          rows.append(row);
        }
      } catch (cause) { report(cause); }
    }
    dialog.addEventListener('keydown', event => {
      if (close.disabled && event.key === 'Escape') event.preventDefault();
    }, true);
    dialog.oncancel = event => { if (close.disabled) event.preventDefault(); };
    dialog.onclose = () => {
      clearDialog();
      if (sameTrip() && opener.isConnected && !document.querySelector('dialog[open]')) opener.focus();
    };
    observer.observe(workspace, { attributes: true, attributeFilter: ['data-active', 'hidden'] });
    observer.observe(workspace.parentElement, { childList: true });
    dialog.append(heading, status, rows, error, actions);
    document.body.append(dialog);
    dialog.showModal();
    void load();
  }
}
