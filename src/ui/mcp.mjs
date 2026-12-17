import { t } from '../i18n/language.mjs';
import { createGrant } from '../domain/mcp-grant.mjs';
import { button, editor, el, select } from './controls.mjs';

// The local stdio process supplies this marker only in its loopback response.
// The default file build never opens a connection.
const marker = location.hostname === '127.0.0.1' && document.querySelector('meta[name=planner-session]');
let current;

async function post(session, path, data = {}) {
  const response = await fetch('/' + path, {
    method: 'POST', credentials: 'omit', redirect: 'error', keepalive: path === 'revoke',
    headers: {
      'Content-Type': 'application/json', 'X-Planner-Session': marker.content,
      'X-Planner-Channel': session.channel,
    },
    signal: AbortSignal.timeout(8000), body: JSON.stringify(data),
  });
  if (!response.ok) throw new Error(t('No connection. Check the local client and any other open sessions.'));
  return response.json();
}

export function disconnectChat() {
  const session = current;
  if (!session) return;
  current = null;
  session.grant.revoke();
  return post(session, 'revoke').catch(() => {});
}

async function poll(session) {
  try {
    while (current === session) {
      const { id, request, revoked } = await post(session, 'next');
      if (revoked || !session.grant.active(session.trip)) break;
      if (!request) continue;
      const latest = await session.storage.loadTrip(session.trip.tripId);
      if (!session.grant.active(latest) || !session.panel.isConnected) break;
      let answer = null;
      try {
        answer = await session.grant.invoke(latest, request);
      } catch {
        // No input values or internal validation errors go back to the client.
      }
      if (current !== session) return;
      await post(session, 'result', { id, answer });
      if (current === session && answer?.status === 'pending') session.render();
    }
  } catch {
    // A stopped or restarted client cannot inherit access to this page.
  }
  if (current === session) {
    disconnectChat();
    session.render(t('Chat access ended. Reopen this trip to grant access again.'));
  }
}

function consent(trip, connect) {
  const client = marker.dataset.client;
  const choices = [['dates', t('Calendar dates')], ['times', t('Travel and visit times')], ['costs', t('Estimates and forecast changes')]];
  const permission = select(t('Permission'), 'role', [['read', t('Read only')], ['proposal', t('Read, preview and propose')]]);
  const output = el('pre', '', 'notes');
  const details = el('details', null, 'wide');
  details.append(el('summary', t('Preview outgoing context')), output);
  const fields = [
    el('p', t('Local process · ') + client + ' · ' + trip.title, 'wide'),
    el('p', t('Verify the process you started. This label is not a verified account. Access lasts up to 15 minutes and ends when you save or leave this trip.'), 'wide'),
    el('p', t('Share day order, visit aliases and fixed status. Names, locations, notes, payments and personal preferences stay here. Proposals also return the proposed order and feasibility status.'), 'wide'),
    permission,
  ];
  for (const [name, label] of choices) {
    const input = el('input');
    Object.assign(input, { name, type: 'checkbox' });
    const row = el('label', null, 'choice wide');
    row.append(input, el('span', label));
    fields.push(row);
  }
  let grant;
  const form = editor(t('Chat access'), t('Grant access'), [...fields, details], async () => {
    try {
      await connect(grant);
    } catch {
      throw new Error(t('Could not connect. Reopen the trip and check that this client is running.'));
    }
  });
  function preview() {
    const data = new FormData(form);
    grant = createGrant(trip, { proposals: data.get('role') === 'proposal',
      ...Object.fromEntries(choices.map(([name]) => [name, data.has(name)])) });
    output.textContent = JSON.stringify(grant.context, null, 2);
  }
  form.onchange = preview;
  preview();
}

export function chatControls(trip, storage, review) {
  if (!marker) return [];
  if (current && !current.grant.active(trip)) disconnectChat();
  const panel = el('div', null, 'actions tools');
  const message = el('p', null, 'notice');

  async function connect(grant) {
    const session = { grant, channel: crypto.randomUUID(), storage, trip, panel, render };
    const latest = await storage.loadTrip(trip.tripId);
    if (current || !panel.isConnected || !grant.active(latest)) throw new Error();
    await post(session, 'grant');
    if (current || !panel.isConnected || !grant.active(latest)) {
      await post(session, 'revoke');
      throw new Error();
    }
    current = session;
    render();
    void poll(session);
  }

  function render(notice = '') {
    panel.replaceChildren();
    const session = current;
    if (!session) {
      panel.append(button(t('Chat access'), () => consent(trip, connect)));
    } else {
      session.render = render;
      session.panel = panel;
      panel.append(el('small', marker.dataset.client + ' · ' + t(session.grant.context.access + ' access')),
        button(t('Revoke access'), async () => {
          await disconnectChat();
          render(t('Chat access revoked.'));
        }, 'quiet danger'));
      const proposal = session.grant.pending();
      if (proposal) {
        panel.append(button(t('Review chat proposal'), async () => {
          try {
            await review.review(proposal, {
              async allowed(latest) {
                if (current !== session || !session.grant.allowed(proposal, latest)) return false;
                try {
                  // The tab can still have a review open after losing its long poll.
                  await post(session, 'check');
                } catch {
                  if (current === session) {
                    disconnectChat();
                    render(t('Chat access ended. Reconnect to review a fresh proposal.'));
                  }
                  return false;
                }
                return current === session && session.grant.allowed(proposal, latest);
              },
              onDecision: result => {
                session.grant.decide(proposal, result);
                if (current === session) render();
              },
            });
          } catch {
            session.grant.decide(proposal, 'expired');
            render(t('The proposal changed or expired. Request a new preview.'));
          }
        }));
      }
    }
    if (notice) {
      message.textContent = notice;
      panel.append(message);
    }
  }
  render();
  return [panel];
}

if (marker) window.addEventListener('pagehide', disconnectChat);
