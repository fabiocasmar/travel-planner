import { shared } from './i18n/shared.mjs';
import { bindText, calendarDate, installLanguage, locale, t } from './i18n/language.mjs';
import { createOfflineDay } from './offline-ui.mjs';
import { mountSharedTrip, refreshLanguage } from './app.mjs';
import { syncRequest } from './client.mjs';

const accessPanel = document.createElement('div');
let accessScope, unmountAccess;

function closeInvitations() {
  accessScope = undefined;
  unmountAccess?.();
  unmountAccess = undefined;
  accessPanel.replaceChildren();
  accessPanel.remove();
}

function mountAccess(container, context) {
  const { state } = context;
  if (state.role !== 'owner' || state.phase !== 'confirmed' || !state.features?.includes('invitations')) {
    return closeInvitations();
  }
  if (state.scope === accessScope) return;
  closeInvitations();
  accessScope = state.scope;
  container.append(accessPanel);
  import('./invitations.mjs').then(({ mountInvitations }) => {
    if (accessScope === state.scope && accessPanel.isConnected && !unmountAccess) {
      unmountAccess = mountInvitations(accessPanel, context);
    }
  }).catch(() => {
    if (accessScope === state.scope) {
      accessPanel.replaceChildren(bindText(document.createElement('p'), () => t('Access settings unavailable. Reload to try again.')));
    }
  });
}

// A poll is an interactive editor. Keep it inside the extension area,
// which hides controls while offline or checking access. History is a
// separate read-only panel that can be removed on every interruption.
let poll;
const pollKey = state => state.scope + ':' + state.role + ':' + state.trip.tripId;
function closePoll() {
  poll?.panel.remove();
  poll = undefined;
}

function mountGroupPoll(container, { state, client }) {
  const key = pollKey(state);
  if (poll?.key === key) {
    poll.trip = state.trip;
    return;
  }
  closePoll();
  if (state.phase !== 'confirmed') return;
  const panel = document.createElement('div');
  const current = { panel, key, trip: state.trip };
  poll = current;
  container.append(panel);
  import('./polls.mjs').then(({ mountPoll }) => {
    if (panel.isConnected) mountPoll(panel, { role: state.role, trip: () => current.trip, request: client.poll });
  }).catch(() => {
    if (panel.isConnected) bindText(panel, () => t('Poll unavailable. Reload to try again.'));
  });
}

let historyPanel, historyKey;
function closeHistory() {
  historyPanel?.remove();
  historyPanel = historyKey = undefined;
}

window.addEventListener('offline', closeHistory);

// The offline shell never needs this module or a copy of the history.
function mountHistory(container, { state, client }) {
  const key = state.scope + ':' + state.role;
  // Hold a reader's current page and focus while edits arrive, including
  // this client's pending save. A different scope must fetch its own page.
  if (historyKey === key && !state.refreshing && !state.showSavedDay
      && ['confirmed', 'pending', 'conflict', 'rejected', 'offline'].includes(state.phase)) return;
  closeHistory();
  if (state.phase !== 'confirmed') return;
  const panel = document.createElement('div');
  historyPanel = panel;
  historyKey = key;
  // Every active role can read itinerary history, independently of the
  // optional files, chat and invitation features.
  container.after(panel);
  import('./activity.mjs').then(({ mountActivity }) => {
    if (panel.isConnected) mountActivity(panel, client.history);
  }).catch(() => {
    if (panel.isConnected) panel.append(bindText(document.createElement('p'), () => t('History unavailable. Reload to try again.')));
  });
}

const files = document.createElement('div');
let dispose, key;

function closeFiles() {
  key = undefined;
  dispose?.();
  dispose = undefined;
  files.replaceChildren();
  files.remove();
}

function mountFiles(container, { state, client }) {
  if (state.phase !== 'confirmed' || !state.features?.includes('privateFiles')) return closeFiles();
  const next = state.scope + ':' + state.role;
  if (next === key) return;
  closeFiles();
  key = next;
  const open = document.createElement('button');
  bindText(open, () => t('My private files'));
  files.append(open);
  container.append(files);
  open.onclick = async () => {
    if (dispose) {
      dispose();
      dispose = undefined;
      bindText(open, () => t('My private files'));
      return;
    }
    open.disabled = true;
    try {
      const { mountPrivateFiles } = await import('./integrations/private-files.mjs');
      if (!open.isConnected || key !== next) return;
      dispose = mountPrivateFiles(files, { enabled: true, client, role: state.role });
      bindText(open, () => t('Close private files'));
    } catch {
      bindText(open, () => t('Files unavailable · retry'));
    } finally {
      open.disabled = false;
    }
  };
}

const chat = document.createElement('div');
const notice = document.createElement('p');
notice.role = 'status';
notice.className = 'notice';
let chatKey, pendingReview, chatToggle;

// Remember only the session, revision and approval status of a pending offer.
// The old panel and all proposal details disappear on every revision.
function refreshNotice() {
  const review = chatKey && pendingReview;
  // Closing a review stays possible. Reopening it could replace the in-flight
  // approval marker, even if a live update has already rebuilt the controls.
  if (chatToggle) chatToggle.disabled = review?.approval === 'sending';
  let text = '';
  if (review?.approval === 'unconfirmed') {
    text = t('Approval unconfirmed. Check the latest itinerary first. ')
      + t('If the change is missing, check Remote chat for a pending proposal before trying again.');
  } else if (review && review.approval !== 'sending' && review.key !== chatKey) {
    text = t('The shared plan changed. Check the latest itinerary before trying again. ')
      + t('In Remote chat, select the same client, allow proposals and preview the context. ')
      + t('Choose Grant chat access, reconnect your client and ask for a new proposal.');
  }
  notice.hidden = !text;
  notice.textContent = text;
}

// A listener may see our own commit before the approval response arrives.
// While it is in flight, wait for the outcome before announcing a conflict.
function beginApproval() {
  const review = pendingReview;
  if (!review) return () => {};
  review.approval = 'sending';
  return outcome => {
    if (pendingReview !== review) return;
    if (outcome === 'accepted') pendingReview = undefined;
    else review.approval = outcome;
    refreshNotice();
  };
}

function closeChat() {
  chatKey = undefined;
  chatToggle = undefined;
  refreshNotice();
  chat.replaceChildren();
  chat.remove();
}

function mountChat(container, { state, client }) {
  const member = state.scope + ':' + state.role;
  const available = state.features?.includes('remoteMcp');
  if (!available || pendingReview?.member !== member) pendingReview = undefined;
  if (state.phase !== 'confirmed' || !available) return closeChat();
  const next = member + ':' + state.trip.revision;
  if (next === chatKey) return;
  closeChat();
  chatKey = next;
  const open = document.createElement('button');
  chatToggle = open;
  bindText(open, () => t('Remote chat'));
  const content = document.createElement('div');
  chat.append(open, notice, content);
  container.append(chat);
  refreshNotice();
  function onStatus({ pending, enabled, revoked }) {
    if (!open.isConnected || chatKey !== next) return;
    if (pending) pendingReview = { member, key: next };
    // Approval also consumes the grant. A disabled grant alone cannot
    // settle an unknown result while the latest itinerary is still loading.
    else if (enabled || revoked || (pendingReview?.key === next && pendingReview.approval !== 'unconfirmed')) {
      pendingReview = undefined;
    }
    refreshNotice();
  }
  open.onclick = async () => {
    if (content.hasChildNodes()) {
      content.replaceChildren();
      bindText(open, () => t('Remote chat'));
      refreshNotice();
      return;
    }
    open.disabled = true;
    try {
      const { mountRemoteChat } = await import('./remote-chat.mjs');
      if (!open.isConnected || chatKey !== next) return;
      mountRemoteChat(content, { state, client, onStatus, beginApproval });
      bindText(open, () => t('Close chat settings'));
    } catch {
      bindText(open, () => t('Chat unavailable. Continue planning manually or retry.'));
    } finally {
      open.disabled = false;
    }
  };
}

let library;
installLanguage(shared, () => {
  if (library) library.textContent = t('My trips');
  // Only a session, scope or revision change can invalidate a live panel.
  refreshNotice();
  refreshLanguage();
});
// Apply the stored language to direct-print guidance before any access read.
refreshLanguage();
const offline = await createOfflineDay({ t, locale, calendarDate, bindText });
if (offline.planner) {
  let owner = false, signOut;
  offline.request = async (action, ...args) => {
    try {
      return await syncRequest(action, ...args);
    } catch (error) {
      // The shared API cannot authorize an expired session. Only an explicit
      // owner sign-out may use the host's same-origin logout in that case.
      if (action !== 'signOut' || !owner || error.status !== 401) throw error;
      const response = await fetch('/logout', { method: 'POST', credentials: 'same-origin', redirect: 'error' });
      if (response.status !== 204) throw error;
      return { ended: true };
    }
  };
  const clearDraft = () => {
    try {
      // Only the originating owner's opaque slot can be removed here.
      const slot = sessionStorage.getItem('planner-owner-sign-out');
      if (slot?.startsWith('planner-draft:v1:')) sessionStorage.removeItem(slot);
      sessionStorage.removeItem('planner-owner-sign-out');
    } catch { /* Blocked tab storage must not suppress the sign-out signal. */ }
  };
  const signal = 'planner-owner-sign-out';
  const otherTabSignedOut = () => {
    if (!owner) return;
    clearDraft();
    location.replace('/');
  };
  try {
    signOut = new BroadcastChannel(signal);
    signOut.onmessage = event => { if (event.data === 'signedOut') otherTabSignedOut(); };
  } catch { /* Storage events can still reach active tabs. */ }
  window.addEventListener('storage', event => {
    if (event.key === signal && event.newValue === 'signedOut') otherTabSignedOut();
  });
  offline.onChange = state => {
    if (state.role) owner = state.role === 'owner';
    if (!owner || state.phase !== 'signedOut') return;
    clearDraft();
    try {
      if (signOut) return signOut.postMessage('signedOut');
    } catch { /* Channel closed during navigation. */ }
    try {
      localStorage.setItem(signal, 'signedOut');
      localStorage.removeItem(signal);
    } catch { /* Logout already cleared this browser's draft cookie. */ }
  };
  library = document.createElement('button');
  library.type = 'button';
  library.textContent = t('My trips');
  library.onclick = () => location.assign('/planner/');
  document.querySelector('header span').replaceWith(library);
  window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
}
mountSharedTrip({
  ...offline,
  onChange(next) {
    if (poll && (!next.trip || poll.key !== pollKey(next))) closePoll();
    if (!next.trip || next.refreshing || next.showSavedDay) closeHistory();
    offline.onChange?.(next);
    // Keep ordinary form inputs, but a proposal that was already granted
    // must be fetched and reviewed again after losing connectivity.
    if (pendingReview && ['offline', 'pending', 'refreshFailed'].includes(next.phase)) closeChat();
  },
  mount(container, context) {
    mountAccess(container, context);
    mountHistory(container, context);
    mountGroupPoll(container, context);
    mountFiles(container, context);
    mountChat(container, context);
  },
  onExit(reason, scope) {
    closePoll();
    closeHistory();
    closeInvitations();
    pendingReview = undefined;
    closeFiles();
    closeChat();
    offline.onExit?.(reason, scope);
  },
});
