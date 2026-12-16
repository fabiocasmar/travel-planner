import { createOfflineDay } from './offline-ui.mjs';
import { mountSharedTrip } from './app.mjs';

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
  open.textContent = 'My private files';
  files.append(open);
  container.append(files);
  open.onclick = async () => {
    if (dispose) {
      dispose();
      dispose = undefined;
      open.textContent = 'My private files';
      return;
    }
    open.disabled = true;
    try {
      const { mountPrivateFiles } = await import('./integrations/private-files.mjs');
      if (!open.isConnected || key !== next) return;
      dispose = mountPrivateFiles(files, { enabled: true, client, role: state.role });
      open.textContent = 'Close private files';
    } catch {
      open.textContent = 'Files unavailable · retry';
    } finally {
      open.disabled = false;
    }
  };
}

const chat = document.createElement('div');
const notice = document.createElement('p');
notice.role = 'status';
notice.className = 'notice';
let chatKey, pendingReview;

// Remember only which session and revision displayed a pending offer.
// The old panel and all proposal details disappear on every revision.
function refreshNotice() {
  const changed = chatKey && pendingReview && !pendingReview.approving && pendingReview.key !== chatKey;
  notice.hidden = !changed;
  notice.textContent = changed
    ? 'The shared plan changed. Check the latest itinerary before trying again. '
      + 'In Remote chat, select the same client, allow proposals and preview the context. '
      + 'Choose Grant chat access, reconnect your client and ask for a new proposal.'
    : '';
}

// A listener may see our own commit before the approval response arrives.
// While it is in flight, wait for the outcome before announcing a conflict.
function beginApproval() {
  const review = pendingReview;
  if (!review) return () => {};
  review.approving = true;
  return accepted => {
    if (pendingReview !== review) return;
    if (accepted) pendingReview = undefined;
    else review.approving = false;
    refreshNotice();
  };
}

function closeChat() {
  chatKey = undefined;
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
  open.textContent = 'Remote chat';
  const content = document.createElement('div');
  chat.append(open, notice, content);
  container.append(chat);
  refreshNotice();
  function onStatus({ pending, enabled }) {
    if (!open.isConnected || chatKey !== next) return;
    if (pending) pendingReview = { member, key: next };
    else if (enabled || pendingReview?.key === next) pendingReview = undefined;
    refreshNotice();
  }
  open.onclick = async () => {
    if (content.hasChildNodes()) {
      content.replaceChildren();
      open.textContent = 'Remote chat';
      return;
    }
    open.disabled = true;
    try {
      const { mountRemoteChat } = await import('./remote-chat.mjs');
      if (!open.isConnected || chatKey !== next) return;
      mountRemoteChat(content, { state, client, onStatus, beginApproval });
      open.textContent = 'Close chat settings';
    } catch {
      open.textContent = 'Chat unavailable. Continue planning manually or retry.';
    } finally {
      open.disabled = false;
    }
  };
}

const offline = await createOfflineDay();
mountSharedTrip({
  ...offline,
  mount(container, context) {
    offline.mount?.(container, context);
    mountFiles(container, context);
    mountChat(container, context);
  },
  onExit(reason, scope) {
    pendingReview = undefined;
    closeFiles();
    closeChat();
    offline.onExit?.(reason, scope);
  },
});
