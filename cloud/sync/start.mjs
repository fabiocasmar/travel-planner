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
let chatKey;

function closeChat() {
  chatKey = undefined;
  chat.replaceChildren();
  chat.remove();
}

function mountChat(container, { state, client }) {
  if (state.phase !== 'confirmed' || !state.features?.includes('remoteMcp')) return closeChat();
  const next = state.scope + ':' + state.role + ':' + state.trip.revision;
  if (next === chatKey) return;
  closeChat();
  chatKey = next;
  const open = document.createElement('button');
  open.textContent = 'Remote chat';
  const content = document.createElement('div');
  chat.append(open, content);
  container.append(chat);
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
      mountRemoteChat(content, { state, client });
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
    closeFiles();
    closeChat();
    offline.onExit?.(reason, scope);
  },
});
