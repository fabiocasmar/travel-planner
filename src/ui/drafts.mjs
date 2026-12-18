import { openDrafts } from '../storage/cloud-drafts.mjs';
import { button, el } from './controls.mjs';
import { tripForm } from './trips.mjs';
import { visitForm } from './visits.mjs';
import { expenseForm } from './ledger.mjs';

let store, pending, panel, timer, channel, submitting;
let recoverable = false;
let generation = 0;

// On navigation the shared owner's sign-out handler only needs the opaque
// slot to delete. No form data or decryption key goes to the shared page.
const signOutSlot = 'planner-owner-sign-out';
// All owner tabs on this installation share one login. Sign-out must work
// before key import, after a timeout and in tabs with no draft of their own.
function otherTabSignedOut() {
  endSession();
  location.replace('/');
}
try {
  channel = new BroadcastChannel(signOutSlot);
  channel.onmessage = event => { if (event.data === 'signedOut') otherTabSignedOut(); };
} catch { /* Storage events can still reach active tabs. */ }
window.addEventListener('storage', event => {
  if (event.key === signOutSlot && event.newValue === 'signedOut') otherTabSignedOut();
});

function rememberSlot() {
  if (!pending) return;
  try { sessionStorage.setItem(signOutSlot, store.slot); } catch { /* Storage blocked. */ }
}
window.addEventListener('pagehide', rememberSlot);
const unavailable = 'Draft recovery unavailable. Save your changes before leaving.';

// Scope this to the three owner forms. Never retain confirmations, unnamed
// profile choices, read-only values, hidden inputs, files or credentials.
function snapshot(form) {
  const fields = [];
  for (const input of form.elements) {
    if (!input.name || input.name === 'confirmed' || input.readOnly || input.disabled
        || !['text', 'date', 'time', 'number', 'checkbox', 'textarea', 'select-one'].includes(input.type)) continue;
    const label = input.closest('label');
    const title = label.querySelector('span')?.textContent ?? label.firstChild.textContent;
    const value = input.type === 'checkbox' ? input.checked : input.value;
    fields.push({ name: input.name, label: title, value, choice: input.selectedOptions?.[0]?.text });
  }
  return fields;
}

function restore(form, fields) {
  // Rebuild dependent controls (e.g. Split) first. Reapply the saved values
  // after defaults such as the deposit's planned item have been calculated.
  for (const notify of [true, false]) {
    for (const { name, value } of fields) {
      const input = form.elements.namedItem(name);
      if (!input || input.readOnly || input.disabled || name === 'confirmed') continue;
      if (input.type === 'checkbox') input.checked = value;
      else input.value = value;
      if (notify && input.type === 'select-one') input.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }
}

function clear(message, { focusHeading = false } = {}) {
  generation++;
  clearTimeout(timer);
  if (panel?.isConnected && (focusHeading || panel.contains(document.activeElement))) {
    document.querySelector('#page-heading h1')?.focus({ preventScroll: true });
  }
  if (message && panel?.isConnected) document.getElementById('storage-status').textContent = message;
  panel?.remove();
  pending = null;
  try { store?.clear(); } catch { /* Storage may be blocked after loading. */ }
}

function endSession() {
  clear();
  store = null;
  try {
    // Keep the last tab's opaque pointer until key setup succeeds so a
    // failed import cannot strand the encrypted copy on this device.
    const slot = sessionStorage.getItem(signOutSlot);
    if (slot?.startsWith('planner-draft:v1:')) sessionStorage.removeItem(slot);
    sessionStorage.removeItem(signOutSlot);
  } catch { /* Storage can be blocked even when messaging is available. */ }
}

function expire(status) {
  clearTimeout(timer);
  timer = setTimeout(() => {
    clear('Draft expired.');
    if (status) status.textContent = 'Draft expired. Edit a field to save another copy in this tab.';
  }, Math.max(0, store.expires - Date.now()));
}

// Recovery is optional. Never wait indefinitely for Web Crypto at startup
// or when flushing the last keystroke before a possible session redirect.
async function bounded(work) {
  let timeout;
  try {
    return await Promise.race([work, new Promise(resolve => { timeout = setTimeout(resolve, 250); })]);
  } finally { clearTimeout(timeout); }
}

async function connect({ key, scope }) {
  // Returning to My trips refreshes the key without a pagehide event.
  rememberSlot();
  const current = ++generation;
  clearTimeout(timer);
  panel?.remove();
  pending = store = null;
  if (!key) return;
  try {
    const opened = await bounded(openDrafts(key, sessionStorage, Date.now, scope)
      .then(async tab => ({ tab, draft: await tab.read() })));
    if (!opened || current !== generation) return;
    sessionStorage.removeItem(signOutSlot);
    store = opened.tab;
    pending = opened.draft;
    if (pending) expire();
  } catch { return; }
}

function watch(target, recovered) {
  return form => {
    form.autocomplete = 'off';
    const status = el('small');
    status.role = 'status';
    form.querySelector('.fields').after(status);
    if (!store) {
      status.textContent = unavailable;
      return;
    }
    if (pending && recovered !== pending) {
      const hint = pending.tripId === target.tripId
        ? 'The unfinished draft for this trip is above. ' : 'The unfinished draft is above. ';
      const guidance = panel?.isConnected
        ? hint + (recoverable ? 'Recover or discard it first.' : 'Review or discard it first.')
        : 'Find the other unfinished draft in My trips.';
      status.textContent = 'Draft saving is off for this form. Save your edits before leaving. ' + guidance;
      return;
    }
    if (recovered) {
      restore(form, recovered.fields);
      status.textContent = 'Draft recovered. Check your changes before saving.';
      expire(status);
    }
    let change = 0;
    async function capture() {
      const current = ++change;
      // A previous confirmation no longer describes the visible inputs.
      status.textContent = 'Saving draft in this tab…';
      try {
        const draft = { ...target, fields: snapshot(form) };
        const written = await store.put(draft);
        if (!written || current !== change) return;
        pending = draft;
        status.textContent = 'Draft saved in this tab for 30 minutes. Cancel discards it.';
        expire(status);
      } catch {
        if (current !== change) return;
        clear();
        status.textContent = unavailable;
      }
    }
    form.addEventListener('input', capture);
    form.addEventListener('change', capture);
    const discard = () => { change++; clear(); };
    return {
      clear: discard,
      flush() {
        submitting = { tripId: target.tripId, discard };
        return bounded(capture());
      },
      settled() { submitting = null; },
    };
  };
}

function review(fields) {
  const details = el('details');
  details.append(el('summary', 'Review draft'));
  for (const { label, value, choice } of fields) {
    const text = choice ?? (typeof value === 'boolean' ? value ? 'Yes' : 'No' : value);
    details.append(el('p', label + ' · ' + (text || 'Empty')));
  }
  return details;
}

function offer({ trip, trips, openTrip, save, preferences }) {
  panel?.remove();
  recoverable = false;
  const draft = pending;
  if (!draft || (trip && trip.tripId !== draft.tripId)) return;
  if (store.expires <= Date.now()) return clear();
  const { kind, tripId, dayId, itemId, revision } = draft;
  const listed = trips?.find(entry => entry.tripId === tripId);
  const day = trip?.days.find(entry => entry.dayId === dayId);
  const item = itemId && (kind === 'activity' ? day?.visits.find(v => v.visitId === itemId)
    : trip?.expenses.find(e => e.expenseId === itemId && e.dayId === dayId));
  const actions = el('div', null, 'actions tools');
  panel = el('section', null, 'panel');
  panel.append(el('h2', 'Unfinished ' + kind));
  if (!trip && listed && revision) {
    panel.append(el('p', 'Open ' + listed.title + ' to check this draft against the saved version.'));
    actions.append(button('Open trip to review', () => openTrip(tripId)));
  } else if (!revision && (listed || trip)) {
    panel.append(el('p', 'This trip already exists. Check the saved trip before making any more changes.'), review(draft.fields));
  } else if (revision && (!trip || trip.revision !== revision || (dayId && !day) || (itemId && !item))) {
    panel.append(el('p', 'The trip changed or is unavailable. Compare your draft with the latest trip. This copy is read-only.'),
      review(draft.fields));
  } else {
    recoverable = true;
    panel.append(el('p', 'Recover your changes in this tab. Nothing will be submitted until you save.'));
    actions.append(button('Recover draft', () => {
      if (store.expires <= Date.now()) return clear();
      panel.remove();
      if (kind === 'trip') tripForm(trip, draft.idea, save, preferences, draft);
      if (kind === 'activity') visitForm(trip, day, save, item, draft);
      if (kind === 'expense') expenseForm(trip, day, save, item, draft);
    }, ''));
  }
  actions.append(button('Discard draft', () => clear('Draft discarded.', { focusHeading: true }), 'quiet danger'));
  panel.append(actions);
  document.getElementById('page-heading').after(panel);
}

export const drafts = {
  connect, watch, offer,
  committed(tripId) {
    // An unrelated form may be saved while another draft awaits review.
    if (submitting?.tripId === tripId) submitting.discard();
  },
  signedOut() {
    endSession();
    try {
      if (channel) return channel.postMessage('signedOut');
    } catch { /* Channel closed during navigation. */ }
    try {
      // A transient event only. No owner, key or form data leaves this tab.
      localStorage.setItem(signOutSlot, 'signedOut');
      localStorage.removeItem(signOutSlot);
    } catch { /* Logout already cleared this browser's draft cookie. */ }
  },
};
