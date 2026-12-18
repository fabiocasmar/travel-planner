import { assistantCapabilities, selectedAssistantTrip } from '../domain/assistant.mjs';
import { bindText, t } from '../i18n/language.mjs';
import { library } from '../storage/cloud-cache.mjs';
import { request, requestedTrip } from '../storage/cloud.mjs';
import { mountRemoteChat } from '../../cloud/sync/remote-chat.mjs';
import { syncRequest } from '../../cloud/sync/client.mjs';
import { button, el } from './controls.mjs';

const unavailable = 'Assistant setup is unavailable. Continue planning manually or check your connection.';

export function assistantButton(tripId, readTrip, openTrip) {
  const name = () => t('Assistant setup');
  const opener = bindText(button(name(), start, 'quiet'), name, name);
  async function start() {
    // A delayed save can redraw this trip while keeping its sharing panel.
    // Pin the displayed revision when setup opens for this consent flow.
    const trip = readTrip();
    if (!opener.isConnected || requestedTrip() !== tripId || trip?.tripId !== tripId) return;
    const dialog = el('dialog', null, 'owner-assistant');
    const header = el('div', null, 'row');
    const heading = el('h2', name());
    heading.id = 'assistant-heading';
    dialog.setAttribute('aria-labelledby', heading.id);
    const exit = button(t('Close'), () => dialog.close());
    const content = el('div');
    const status = el('p', t('Checking assistant support…'));
    status.role = 'status';
    status.tabIndex = -1;
    let busy = false;
    function lock(value) {
      busy = exit.disabled = value;
    }
    const current = () => dialog.open && opener.isConnected && requestedTrip() === tripId;
    const reload = async () => {
      if (!current()) return;
      library.cancelRead();
      dialog.close();
      await openTrip(tripId);
    };
    function problem(text, retry = false) {
      content.replaceChildren();
      if (retry) content.append(button(t('Reload trip'), reload));
      status.textContent = t(text);
      status.focus();
    }
    dialog.oncancel = event => { if (busy) event.preventDefault(); };
    dialog.onclose = () => {
      dialog.remove();
      if (opener.isConnected) opener.focus({ preventScroll: true });
    };
    header.append(heading, exit);
    dialog.append(header, el('strong', trip.title), status, content);
    document.body.append(dialog);
    dialog.showModal();

    function staleSelection() {
      if (current()) problem('The selected trip changed. Reload before sharing.', true);
    }

    async function useTrip(capabilities) {
      if (!current() || busy) return;
      lock(true);
      content.replaceChildren();
      status.textContent = t('Checking assistant support…');
      try {
        // The OAuth handoff always uses the session's selected shared trip.
        // A second tab may change it, so verify the trip and pin the scope.
        await request({ action: 'select', tripId });
        if (!current()) return;
        const state = await syncRequest('load', {}, AbortSignal.timeout(12000));
        if (!current()) return;
        const displayed = readTrip();
        if (displayed?.tripId !== tripId || displayed.revision !== trip.revision
            || !selectedAssistantTrip(state, trip)) return staleSelection();
        const client = {
          async extension(name, input) {
            if (!current()) throw new Error();
            try {
              return await syncRequest('extension', { scope: state.scope, input: { name, input } }, AbortSignal.timeout(15000));
            } catch (error) {
              // Checking grant status cannot refresh this selection's revision.
              if (error.assistantConflict === 'revision' && ['preview', 'grant'].includes(input.action)) staleSelection();
              throw error;
            }
          },
          retry: reload,
        };
        status.textContent = '';
        mountRemoteChat(content, {
          state, client, ownerSetup: { capabilities, lock }, onStatus() {},
          beginApproval() {
            return outcome => {
              if (!current() || outcome === 'accepted') return;
              if (outcome === 'unconfirmed') {
                library.cancelRead();
                problem('Approval unconfirmed. Check the latest itinerary before trying again.', true);
              } else problem('The proposal is unavailable or the trip changed. Reload before approving.', true);
            };
          },
        });
      } catch { if (current()) problem(unavailable, true); }
      finally { lock(false); }
    }

    try {
      if (!window.isSecureContext || !crypto.randomUUID) throw new Error();
      const result = await fetch('/.well-known/oauth-protected-resource/mcp', {
        cache: 'no-store', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
        signal: AbortSignal.timeout(8000),
      });
      if (!result.ok) throw new Error();
      const capabilities = assistantCapabilities(location.origin, await result.json());
      if (!current()) return;
      status.textContent = t('This site supports remote MCP and OAuth. Use your own assistant account.');
      content.append(el('p', t('Selecting this trip changes the shared view in this browser. Other tabs may need to reconnect.')),
        el('p', t('No data is shared with an assistant until you grant access and connect from your account.')),
        button(t('Use this trip'), () => useTrip(capabilities)));
    } catch { if (current()) problem(unavailable); }
  }
  return opener;
}
