import { button, el } from './controls.mjs';

const unavailable = {
  current: 'This version already matches the current itinerary.',
  calendar: 'The trip dates or days changed. Choose a version with the current calendar.',
  missing: 'An activity or place is missing. Restoring it could bring back deleted data.',
  protected: 'This would change a completed, fixed or reserved activity. Choose another version.',
};

function stop(label, item) {
  const block = el('div');
  const position = item.day ? 'Day ' + item.day + ' · Stop ' + item.position : 'Pending · Stop ' + item.position;
  const details = [item.time, item.timeZone, item.durationMinutes && item.durationMinutes + ' min',
    item.fixed && 'Fixed', item.location, item.city, item.mode].filter(Boolean);
  block.append(el('small', label + ' · ' + position), el('strong', item.name));
  if (details.length) block.append(el('span', details.join(' · ')));
  return block;
}

export function versionsButton(request, tripId, expectedRevision, openTrip) {
  const title = 'Itinerary versions';
  const opener = button(title, start, 'quiet');
  return opener;

  function start() {
    const dialog = el('dialog', null, 'itinerary-versions');
    dialog.setAttribute('aria-label', title);
    const heading = el('h2', title);
    heading.tabIndex = -1;
    const status = el('p');
    status.role = 'status';
    const rows = el('div');
    const actions = el('div', null, 'actions');
    const close = button('Cancel', () => dialog.close(), 'quiet');
    const error = el('p', null, 'error');
    error.role = 'alert';
    error.tabIndex = -1;
    error.hidden = true;
    const active = () => dialog.open && opener.isConnected;
    function refresh() {
      dialog.close();
      if (opener.isConnected) void openTrip(tripId);
    }
    function reset(message) {
      status.textContent = message;
      error.hidden = true;
      rows.replaceChildren();
      actions.replaceChildren(close);
      heading.focus();
      dialog.scrollTop = 0;
    }
    function report(cause, retry) {
      if (!active()) return;
      close.disabled = false;
      status.textContent = '';
      if (retry && !cause.status) {
        close.textContent = 'Close';
        close.setAttribute('aria-label', 'Close');
        actions.replaceChildren(close, button('Retry same restore', retry));
        error.textContent = 'The restore is unconfirmed. Retry the same request or reopen the trip to check the latest revision.';
      } else {
        rows.replaceChildren();
        actions.replaceChildren(close, button('Reload trip', refresh));
        error.textContent = cause.message;
      }
      error.hidden = false;
      error.focus();
    }
    async function restore(input) {
      if (!active() || close.disabled) return;
      close.disabled = true;
      error.hidden = true;
      actions.replaceChildren(close);
      status.textContent = 'Restoring itinerary…';
      try {
        await request(input);
        if (active()) refresh();
      } catch (cause) { report(cause, () => restore(input)); }
    }
    async function compare({ id, revision }) {
      reset('Comparing itineraries…');
      const target = { tripId, expectedRevision, id };
      try {
        const result = await request({ action: 'previewItinerary', ...target });
        if (!active()) return;
        actions.prepend(button('Back to versions', load, 'quiet'));
        if (result.reason) {
          status.textContent = unavailable[result.reason];
          return;
        }
        status.textContent = 'Compare revision ' + expectedRevision + ' with revision ' + revision + '.';
        rows.append(el('p', 'Payments, visit records, bookings and guest access stay unchanged. Later additions move to Pending.'));
        if (result.invalidatesDetails) {
          rows.append(el('p', 'A venue change clears affected opening hours, coordinates and transfer estimates.', 'error'));
        }
        for (const { before, after } of result.changes) {
          const row = el('article');
          row.append(stop('Current', before), stop('After restore', after));
          rows.append(row);
        }
        const input = { action: 'restoreItinerary', ...target, review: result.review, key: crypto.randomUUID() };
        actions.append(button('Restore as new revision', () => restore(input), ''));
      } catch (cause) { report(cause); }
    }
    async function load() {
      reset('Loading earlier itineraries…');
      try {
        const { versions } = await request({ action: 'itineraries', tripId });
        if (!active()) return;
        status.textContent = versions.length
          ? 'Compare up to five earlier itineraries from the last 30 days. Large routes may have fewer versions.'
          : 'No earlier itineraries available. Versions expire after 30 days and large routes may not fit.';
        for (const version of versions) {
          const row = el('article');
          const date = new Date(version.at);
          const when = el('time', date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }));
          when.dateTime = date.toISOString();
          row.append(button('Compare revision ' + version.revision, () => compare(version)), when);
          rows.append(row);
        }
      } catch (cause) { report(cause); }
    }
    dialog.oncancel = event => { if (close.disabled) event.preventDefault(); };
    dialog.onclose = () => {
      dialog.remove();
      if (opener.isConnected) opener.focus();
    };
    dialog.append(heading, status, rows, error, actions);
    document.body.append(dialog);
    dialog.showModal();
    void load();
  }
}
