import { t } from '../i18n/language.mjs';
import { action, fieldLabel, fieldValue, live } from './draft-fields.mjs';
import { conflicts, snapshot, restore } from './owner-conflicts.mjs';
import { insertionExists } from '../domain/owner-conflicts.mjs';
import { openDrafts } from '../storage/cloud-drafts.mjs';
import { el } from './controls.mjs';
import { tripForm } from './trips.mjs';
import { visitForm } from './visits.mjs';
import { expenseForm } from './ledger.mjs';

let store, pending, panel, timer, channel, context, submitting;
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
const unavailable = () => t('Draft recovery unavailable. Save your changes before leaving.');

function clear(message, { focusHeading = false } = {}) {
  generation++;
  clearTimeout(timer);
  if (panel?.isConnected && (focusHeading || panel.contains(document.activeElement))) {
    document.querySelector('#page-heading h1')?.focus({ preventScroll: true });
  }
  if (message && panel?.isConnected) context.storageStatus(message);
  panel?.remove();
  pending = null;
  try { store?.clear(); } catch { /* Storage may be blocked after loading. */ }
}

function endSession() {
  conflicts.reset();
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
    clear(() => t('Draft expired.'));
    if (status) status.textContent = t('Draft expired. Edit a field to save another copy in this tab.');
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

function open(trip, draft, { day, item }) {
  const { save, preferences } = context;
  if (draft.kind === 'trip') {
    const persist = trip ? next => save(next, context.currentDay()) : save;
    tripForm(trip, draft.idea, persist, preferences, draft);
  }
  if (draft.kind === 'activity') visitForm(trip, day, save, item, draft);
  if (draft.kind === 'expense') expenseForm(trip, day, save, item, draft);
}

function compare({ read, discard, form, section = el('section'), dismiss, checked, confirmed }) {
  conflicts.attach({
    form, section, read, dismiss, checked, confirmed,
    discard() {
      discard();
      // The close event runs later. Remove stale inputs before opening
      // another editor with the same field names and labels.
      const previous = form?.closest('dialog');
      previous?.close();
      previous?.remove();
    },
    reopen(trip, draft, target) {
      this.discard();
      context.display(trip, target.day?.offset ?? context.currentDay());
      open(trip, draft, target);
    },
  });
}

function watch(target, recovered) {
  return (form, retainDraft) => {
    form.autocomplete = 'off';
    const status = el('small');
    status.role = 'status';
    const grid = form.querySelector('.fields');
    grid.after(status);
    // Compare with the unmodified editor, never with restored inputs.
    const trip = context?.trip;
    const base = target.revision ? snapshot(form, trip) : undefined;
    let unconfirmed = false, verified;
    const read = () => ({ ...target, base, fields: snapshot(form, trip), ...(unconfirmed && { unconfirmed }) });
    const writable = store && (!pending || recovered === pending);
    let change = 0;
    const discard = () => {
      change++;
      if (writable) clear();
    };
    if (target.revision) compare({
      read, discard, form,
      confirmed: () => Boolean(verified),
      checked(latest) {
        if (!unconfirmed) return;
        // A newer revision without this ID is ambiguous. Require explicit
        // discard or reapply, even after a successful confirmation read.
        const unchanged = latest?.revision === target.revision;
        verified = latest && (unchanged || insertionExists(target, latest)) ? latest : undefined;
        retainDraft(!verified);
        if (unchanged) {
          unconfirmed = false;
          void capture();
        }
      },
    });
    if (recovered) {
      restore(form, recovered.fields);
      if (recovered.reviewed) grid.before(live('p', () => t('Review your changes before saving. The trip has not been updated.')));
      status.textContent = t('Draft recovered. Check your changes before saving.');
      if (writable && !recovered.reviewed) expire(status);
    }
    // A blocked tab slot still permits an in-memory conflict review.
    if (!store) status.textContent = unavailable();
    else if (!writable) {
      const hint = pending.tripId === target.tripId
        ? t('The unfinished draft for this trip is above. ') : t('The unfinished draft is above. ');
      const guidance = panel?.isConnected
        ? hint + (recoverable ? t('Recover or discard it first.') : t('Review or discard it first.'))
        : t('Find the other unfinished draft in My trips.');
      status.textContent = t('Draft saving is off for this form. Save your edits before leaving. ') + guidance;
    }
    async function capture(event) {
      if (!writable || (event && !grid.contains(event.target))) return;
      const current = ++change;
      // A previous confirmation no longer describes the visible inputs.
      status.textContent = t('Saving draft in this tab…');
      try {
        const draft = read();
        const written = await store.put(draft);
        if (!written || current !== change) return;
        pending = draft;
        status.textContent = draft.unconfirmed ? t('Draft saved in this tab for 30 minutes.')
          : t('Draft saved in this tab for 30 minutes. Cancel discards it.');
        expire(status);
      } catch {
        if (current !== change) return;
        clear();
        status.textContent = unavailable();
      }
    }
    form.addEventListener('input', capture);
    form.addEventListener('change', capture);
    if (recovered?.reviewed) void capture();
    return {
      clear() {
        discard();
        // Closing a confirmed insert must not return to the stale workspace
        // that still invites the owner to enter the same payment again.
        if (verified?.revision > target.revision) context.display(verified, context.currentDay());
      },
      flush() {
        submitting = { tripId: target.tripId, discard };
        // Persist uncertainty before the request. The tab might reload
        // between a successful commit and the response or its follow-up.
        unconfirmed = !target.itemId && Boolean(target.expenseId || target.visitId);
        return bounded(capture());
      },
      settled() { submitting = null; },
      async failed(error) {
        const uncertain = error.status === 0 || error.status === 408 || error.status >= 500;
        if (unconfirmed && uncertain) retainDraft(true);
        else if (unconfirmed) {
          unconfirmed = false;
          await bounded(capture());
        }
        if (target.revision && error.status != null) return conflicts.check({ denied: error.status === 403 });
      },
    };
  };
}

function review(fields) {
  const details = el('details');
  details.append(live('summary', () => t('Review draft')));
  for (const field of fields) {
    details.append(live('p', () => fieldLabel(field) + ' · ' + fieldValue(field)));
  }
  return details;
}

function offer(options) {
  context = options;
  conflicts.reset(options);
  const { trip, trips, openTrip } = options;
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
  panel.id = 'draft-recovery';
  const heading = () => kind === 'trip' ? t('Unfinished trip')
    : kind === 'activity' ? t('Unfinished activity') : t('Unfinished expense');
  panel.append(live('h2', heading));
  if (!trip && listed && revision) {
    panel.append(live('p', () => t('Open {0} to check this draft against the saved version.', listed.title)));
    actions.append(action(() => t('Open trip to review'), () => openTrip(tripId)));
  } else if (!revision && (listed || trip)) {
    panel.append(live('p', () => t('This trip already exists. Check the saved trip before making any more changes.')), review(draft.fields));
  } else if (revision && (!trip || trip.revision !== revision || (dayId && !day) || (itemId && !item))) {
    panel.append(live('p', () => t('The trip changed or is unavailable. Check the latest trip before saving.')), review(draft.fields));
    // Drafts from older versions have no original values to compare.
    if (trip && draft.base && trip.revision > revision) {
      const compareButton = action(() => t('Compare changes'), () => {
        if (store.expires <= Date.now()) return clear();
        const section = el('section');
        compareButton.hidden = true;
        panel.append(section);
        compare({
          read: () => draft, discard: clear, section,
          dismiss() {
            section.remove();
            compareButton.hidden = false;
          },
        });
        void conflicts.check();
      });
      actions.append(compareButton);
    }
  } else {
    recoverable = true;
    panel.append(live('p', () => t('Recover your changes in this tab. Nothing will be submitted until you save.')));
    actions.append(action(() => t('Recover draft'), () => {
      if (store.expires <= Date.now()) return clear();
      panel.remove();
      open(trip, draft, { day, item });
    }, ''));
  }
  actions.append(action(() => t('Discard draft'), () => {
    clear(() => t('Draft discarded.'), { focusHeading: true });
  }, 'quiet danger'));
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
