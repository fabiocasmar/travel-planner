import { assistantCapabilities, selectedAssistantTrip } from '../domain/assistant.mjs';
import { bindText, t } from '../i18n/language.mjs';
import { library } from '../storage/cloud-cache.mjs';
import { request, requestedTrip } from '../storage/cloud.mjs';
import { mountRemoteChat, validGrant } from '../../cloud/sync/remote-chat.mjs';
import { syncRequest } from '../../cloud/sync/client.mjs';
import { button, el } from './controls.mjs';

const unavailable = 'Assistant setup is unavailable. Continue planning manually or check your connection.';

export function assistantButton(tripId, readTrip, openTrip) {
  const name = () => t('Assistant setup');
  const opener = bindText(button(name(), start, 'quiet'), name, name);
  const available = () => opener.isConnected && !opener.closest('.access-restricted') && requestedTrip() === tripId;
  async function start() {
    // A delayed save can redraw this trip while keeping its sharing panel.
    // Pin the displayed revision when setup opens for this consent flow.
    const trip = readTrip();
    if (!available() || trip?.tripId !== tripId) return;
    const dialog = el('dialog', null, 'owner-assistant');
    const header = el('div', null, 'row');
    const heading = el('h2', name());
    heading.id = 'assistant-heading';
    dialog.setAttribute('aria-labelledby', heading.id);
    const exit = button(t('Close'), () => dialog.close());
    const management = el('div');
    const content = el('div');
    const status = el('p', t('Checking assistant support…'));
    status.role = 'status';
    status.tabIndex = -1;
    let busy = false, checkVersion = 0;
    function current() {
      if (!dialog.isConnected || !available() || readTrip()?.tripId !== tripId) return false;
      // A system back gesture can close the dialog without a cancelable
      // event. The reply may beat the queued close event. Keep the same
      // panel and operation alive only for the original displayed trip.
      if (busy && !dialog.open) dialog.showModal();
      return dialog.open;
    }
    function lock(value) {
      if (busy && !value) current();
      busy = exit.disabled = value;
      if (busy) dialog.setAttribute('closedby', 'none');
      else dialog.removeAttribute('closedby');
      if (management.isConnected) {
        for (const control of dialog.querySelectorAll('button')) control.disabled = value;
      }
    }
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
    dialog.addEventListener('keydown', event => {
      if (busy && event.key === 'Escape') event.preventDefault();
    });
    dialog.oncancel = event => { if (busy) event.preventDefault(); };
    dialog.onclose = () => {
      if (!dialog.isConnected || current()) return;
      dialog.remove();
      if (opener.isConnected && !document.querySelector('dialog[open]')) opener.focus({ preventScroll: true });
    };
    header.append(heading, exit);
    dialog.append(header, el('strong', trip.title), management, status, content);
    document.body.append(dialog);
    dialog.showModal();

    // Revocation uses the displayed owner trip, independent of discovery,
    // the current shared trip and the provider's request budget.
    const retryAccess = () => button(t('Check access'), () => checkAccess(true));
    function accessNotice(key, retry) {
      const notice = el('p', t(key));
      notice.role = 'status';
      notice.tabIndex = -1;
      management.replaceChildren(notice);
      if (retry) management.append(retryAccess());
      notice.focus();
    }

    async function revokeAccess(grant) {
      if (!current() || busy) return;
      lock(true);
      try {
        // The server compares this reference inside the delete transaction.
        // Fetching a replacement here could revoke a different grant.
        if (!validGrant(grant)) throw new Error();
        const result = await request({ action: 'revokeAssistant', tripId, grant }, { deferSignIn: true });
        if (result.revoked !== true) throw new Error();
        if (current()) accessNotice('Chat access revoked.');
      } catch {
        if (current()) accessNotice('Revocation unconfirmed. Check access to this trip again.', true);
      } finally { lock(false); }
    }

    async function checkAccess(onDemand = false) {
      if (!current() || busy) return;
      const version = ++checkVersion;
      const active = () => current() && management.isConnected && version === checkVersion;
      management.replaceChildren();
      try {
        const { grant } = await request({ action: 'assistantStatus', tripId }, { deferSignIn: true });
        if (!active()) return;
        if (grant === null) {
          if (onDemand) accessNotice('No active chat access for this trip.');
          return;
        }
        if (!validGrant(grant)) throw new Error();
        const revoke = button(t('Revoke chat access'), () => revokeAccess(grant));
        if (onDemand) accessNotice('Chat access is active for this trip.');
        management.append(revoke);
        if (onDemand) revoke.focus();
      } catch (error) {
        if (!active()) return;
        if (onDemand) accessNotice('Could not verify chat access for this trip. Check access again.', true);
        else if (error.status !== 403) management.append(retryAccess());
      }
    }

    function staleSelection() {
      if (current()) problem('The selected trip changed. Reload before sharing.', true);
    }

    function recoverAccess(error) {
      if (!current()) return;
      // The grant may have committed even if its reply never arrived.
      // Read the pinned trip without replaying the grant or changing tabs.
      status.before(management);
      problem(error.protectedDetails
        ? 'These choices affect protected details. Review the available chat permissions.' : unavailable, true);
      void checkAccess(true);
    }

    async function useTrip(capabilities) {
      if (!current() || busy) return;
      checkVersion++;
      management.remove();
      lock(true);
      content.replaceChildren();
      status.textContent = t('Checking assistant support…');
      let failure;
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
        let displayedGrant;
        function revoke() {
          if (!current() || busy) return;
          // Discard the old provider panel, pairing and proposal before
          // waiting. The shared selection could now belong to another tab.
          management.replaceChildren();
          status.before(management);
          offerSetup(capabilities);
          return revokeAccess(displayedGrant);
        }
        mountRemoteChat(content, {
          state, client,
          ownerSetup: { capabilities, lock, revoke, recoverAccess, canRevoke: () => validGrant(displayedGrant) },
          onStatus(result) {
            displayedGrant = result.enabled === true ? result.grant : null;
          },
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
      } catch (error) { failure = error; }
      finally { lock(false); }
      if (failure) recoverAccess(failure);
    }

    function offerSetup(capabilities) {
      status.textContent = t('This site supports remote MCP and OAuth. Use your own assistant account.');
      content.replaceChildren(el('p', t('Selecting this trip changes the shared view in this browser. Other tabs may need to reconnect.')),
        el('p', t('When you grant access and connect your account, the assistant can read the data you select.')),
        button(t('Use this trip'), () => useTrip(capabilities)));
      content.lastElementChild.disabled = busy;
    }

    void checkAccess();
    try {
      if (!window.isSecureContext || !crypto.randomUUID) throw new Error();
      const result = await fetch('/.well-known/oauth-protected-resource/mcp', {
        cache: 'no-store', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
        signal: AbortSignal.timeout(8000),
      });
      if (!result.ok) throw new Error();
      const capabilities = assistantCapabilities(location.origin, await result.json());
      if (!current()) return;
      offerSetup(capabilities);
    } catch { if (current()) status.textContent = t(unavailable); }
  }
  return opener;
}
