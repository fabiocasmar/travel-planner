import { bindText, calendarDate, feedback, locale, money, t, travelMode } from './i18n/language.mjs';
// Both online planners use the same member-bound host session. Never ask
// the browser for a chat token or let a proposal supply an operation to save.
import { rejected } from './client.mjs';

export const validGrant = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

function el(tag, text = '') {
  const node = document.createElement(tag);
  if (typeof text === 'function') return bindText(node, text);
  node.textContent = text;
  return node;
}

function amount(value, currency) {
  if (!currency || value == null) return t('Unknown');
  return money(value, currency);
}

function review(panel, impact, currency) {
  panel.append(el('h2', () => t('Review proposed changes')));
  for (const day of impact.days) {
    const section = el('article');
    section.append(el('strong', () => [t('Day ') + (day.offset + 1), calendarDate(day.date)].filter(Boolean).join(' · ')));
    for (const [label, route] of [[() => t('Before'), day.before], [() => t('After'), day.after]]) {
      section.append(el('p', label));
      if (!route.length) section.append(el('small', () => t('Open day')));
      for (const [index, stop] of route.entries()) {
        const detail = () => [stop.time, stop.name, stop.city, stop.location, stop.timeZone, stop.fixed && t('Fixed'),
          stop.meal && t('Meal'), stop.durationMinutes && stop.durationMinutes + t(' min'),
          stop.rest && stop.rest + t(' min rest'), 'estimateMinor' in stop && amount(stop.estimateMinor, currency)];
        if (index || stop.travel != null) section.append(el('small', () => [travelMode(stop.mode) || t('Travel'),
          stop.travel == null ? t('Unknown duration') : stop.travel + t(' min'), 'fare' in stop && amount(stop.fare, currency)].filter(Boolean).join(' · ')));
        section.append(el('p', () => detail().filter(Boolean).join(' · ')));
      }
    }
    panel.append(section);
  }
  if ('incomplete' in impact) panel.append(el('strong', () => impact.incomplete ? t('Incomplete prices') : t('Forecast change · ') + amount(impact.deltaMinor, currency)));
  for (const warning of impact.warnings) panel.append(el('small', () => feedback(warning)));
}

export function mountRemoteChat(container, { client, state, onStatus, beginApproval, ownerSetup }) {
  const panel = el('section');
  const body = el('div');
  const message = el('p');
  message.role = 'status';
  const select = el('select');
  let sequence = 0, previewClient, guided = false, busy = false, timer, validateSelection, focusAfter;
  function focusStep(node) {
    if (!guided || !node?.isConnected) return;
    if (!node.matches('select, button, input')) node.tabIndex = -1;
    node.focus();
  }
  function expired(messageKey, showRevoke) {
    if (!panel.isConnected) return;
    previewClient = undefined;
    select.disabled = busy;
    body.replaceChildren(el('p', () => t(messageKey)), button(() => t('Check access'), status));
    if (showRevoke) appendRevoke();
    if (ownerSetup) focusStep(body.firstElementChild);
  }
  function lifetime(result) {
    const remaining = result.expires - result.serverTime;
    if (!Number.isFinite(remaining) || remaining < 0 || remaining > 900000) throw new Error();
    return remaining;
  }
  function expiry(result, messageKey, showRevoke) {
    if (!guided) return;
    clearTimeout(timer);
    timer = setTimeout(() => expired(messageKey, showRevoke), lifetime(result));
  }
  // Capture once on receipt. Translating a label later must not extend it.
  function deadline(result) {
    return new Date(guided ? Date.now() + lifetime(result) : result.expires);
  }
  const observer = new MutationObserver(() => {
    if (panel.isConnected) return;
    observer.disconnect();
    clearTimeout(timer);
  });
  const clientLabel = el('label', () => {
    if (previewClient != null) select.value = previewClient;
    return t(guided ? 'Assistant provider' : 'Chat client');
  });
  clientLabel.append(select);
  let proposalsAllowed = false, confirmedGrant;
  const command = (action, input = {}) => client.extension('remoteMcp', { action, clientId: select.value, ...input });
  const unavailable = () => t('Chat unavailable or access ended. Continue planning manually below. Refresh to check the latest trip.');

  async function run(work) {
    if (busy || !panel.isConnected) return;
    busy = true;
    focusAfter = undefined;
    const token = ++sequence;
    select.disabled = true;
    for (const button of panel.querySelectorAll('button')) button.disabled = true;
    bindText(message, () => '');
    try {
      await work();
    } catch (error) {
      if (!panel.isConnected) return;
      clearTimeout(timer);
      if (guided && !ownerSetup && error.assistantConflict === 'revision') {
        // Grant status cannot refresh the trip captured when this panel opened.
        previewClient = confirmedGrant = undefined;
        clientLabel.remove();
        // An older tab can load this module after an update. Its scoped
        // reload was originally exposed only for stale expense reviews.
        body.replaceChildren(button(() => t('Reload trip'), client.refreshTrip ?? client.refreshExpense));
        bindText(message, () => t('The selected trip changed. Reload before sharing.'));
        if (document.activeElement === document.body || panel.contains(document.activeElement)) focusStep(message);
        return;
      }
      if (guided && error.assistantConflict === 'consent') {
        return expired('The consent preview expired or was replaced. Check access and choose the data again.', false);
      }
      // A lost grant reply and failures before client discovery both
      // require a fresh owner check before a revoke can be offered.
      if (ownerSetup && !ownerSetup.canRevoke()) return ownerSetup.recoverAccess(error);
      if (guided) {
        focusAfter = message;
        body.replaceChildren();
        if (select.value) {
          body.append(button(() => t('Check access'), status));
          appendRevoke();
          if (work === revoke) return bindText(message, () => t('Revocation unconfirmed. Check access before trying again.'));
          if (!ownerSetup && !confirmedGrant && !error.protectedDetails) {
            return bindText(message, () => t('Chat access unconfirmed. Check access before trying again.'));
          }
        }
      }
      bindText(message, error.protectedDetails
        ? () => t('These choices affect protected details. Review the available chat permissions.') : unavailable);
    } finally {
      if (token === sequence) {
        busy = false;
        select.disabled = previewClient != null;
        for (const button of panel.querySelectorAll('button')) button.disabled = false;
        validateSelection?.();
        // The previous button was removed. Focus the next step only
        // after enabling controls and only while this dialog owns it.
        if (ownerSetup) focusStep(focusAfter);
        else if (focusAfter === select && document.activeElement === document.body) focusStep(select);
      }
    }
  }
  function button(text, work) {
    const control = el('button', text);
    control.type = 'button';
    control.onclick = () => {
      if (!control.disabled && control.isConnected) return run(work);
    };
    return control;
  }

  function setup() {
    clearTimeout(timer);
    previewClient = undefined;
    body.replaceChildren(el('p', () => t('Read access includes day order, temporary visit IDs and fixed status. Names, addresses, notes and payments stay out of chat.')));
    const fields = {};
    const personal = [];
    if (guided) {
      body.prepend(el('p', () => t('Selected trip · {0}', state.trip.title)));
      body.append(el('small', () => t('Use your own account and quota. Travel Planner never asks for an assistant password or API key.')));
      for (const key of ['I will use my own Claude account', 'My client supports remote MCP, OAuth and PKCE S256',
        'Share anonymous itinerary order and fixed status']) {
        const label = el('label', () => t(key));
        const input = el('input');
        input.type = 'checkbox';
        personal.push(input);
        label.prepend(input);
        body.append(label);
      }
      body.append(el('h3', () => t('Select additional data')));
    }
    for (const [name, label] of [
      ['dates', () => t('Calendar dates')], ['times', () => t('Visit and travel times')], ['costs', () => t('Estimates and forecast changes')],
      ['proposals', () => t('Allow proposals')],
    ]) {
      const row = el('label', label);
      const input = el('input');
      input.type = 'checkbox';
      if (name === 'proposals' && !proposalsAllowed) input.disabled = true;
      if (name === 'costs' && !Object.hasOwn(state.trip, 'expenses')) input.disabled = true;
      fields[name] = input;
      row.prepend(input);
      body.append(row);
    }
    if (!proposalsAllowed) body.append(el('small', () => t('You can grant read access. Proposals are unavailable with your current access.')));
    const preview = button(() => t('Preview chat access'), async () => {
      if (guided && personal.some(input => !input.checked)) return;
      const choices = Object.fromEntries(Object.entries(fields).map(([key, input]) => [key, !input.disabled && input.checked]));
      const clientId = select.value;
      const draft = await command('preview', { clientId, fields: choices,
        ...(guided && { personal: true, itinerary: true, tripId: state.trip.tripId, revision: state.trip.revision }) });
      if (!panel.isConnected) return;
      expiry(draft, 'The consent preview expired. Check access and choose the data again.', false);
      // The consent belongs to the previewed client. A translated heading
      // or a browser restoring the select must never retarget the grant.
      previewClient = select.value = clientId;
      body.replaceChildren(el('strong', () => t('Outgoing context for ') + clientId), el('pre', JSON.stringify(draft.context, null, 2)),
        el('p', () => t('Access lasts up to 15 minutes or until the trip changes. The client can retain shared data. Only you can approve a proposal here.')),
        button(() => t('Grant chat access'), async () => {
          // Only the server can tell whether the grant beat the deadline.
          clearTimeout(timer);
          select.value = clientId;
          ownerSetup?.lock(true);
          try {
            await command('grant', { clientId, consentId: draft.consentId });
            await status();
          } finally { ownerSetup?.lock(false); }
        }), button(() => t('Cancel'), setup));
      focusAfter = body.querySelector('pre');
      if (guided) body.prepend(el('p', () => t('Selected trip · {0}', state.trip.title)),
        el('small', () => t('Confirm this preview within two minutes. The text below is the exact initial context.')));
    });
    body.append(preview);
    focusAfter = personal[0];
    validateSelection = () => { preview.disabled = busy || personal.some(input => !input.checked); };
    for (const input of personal) input.onchange = validateSelection;
    validateSelection();
  }

  function appendRevoke() {
    if (guided && !(ownerSetup ? ownerSetup.canRevoke() : confirmedGrant)) return;
    body.append(button(() => t('Revoke chat access'), revoke));
  }

  async function revoke() {
    clearTimeout(timer);
    if (ownerSetup) return ownerSetup.revoke();
    const target = confirmedGrant;
    confirmedGrant = undefined;
    if (guided && !target) throw new Error();
    const result = await command('revoke', target);
    if (guided && result?.revoked !== true) throw new Error();
    onStatus({ enabled: false, revoked: true });
    setup();
    bindText(message, () => t('Chat access revoked.'));
    focusAfter = message;
  }

  async function showReview() {
    const clientId = select.value;
    const impact = await command('review', { clientId });
    if (!panel.isConnected) return;
    if (guided) previewClient = clientId;
    expiry(impact, 'The proposal expired. Check access and request a fresh proposal.', true);
    const { pendingId, impactDigest } = impact;
    const key = crypto.randomUUID();
    body.replaceChildren();
    review(body, impact, state.trip.currency);
    focusAfter = body.firstElementChild;
    if (guided) {
      const end = deadline(impact);
      body.append(el('small', () => t('Review expires by {0}. Approval ends this grant.', end.toLocaleTimeString(locale()))));
    }
    body.append(button(() => t('Approve chat proposal'), async () => {
      // After submission only the server can tell us whether it committed.
      // A local timeout must never replace recovery after a lost response.
      clearTimeout(timer);
      const finish = beginApproval();
      ownerSetup?.lock(true);
      try {
        await command('approve', { clientId, pendingId, impactDigest, key });
      } catch (error) {
        if (rejected(error)) {
          finish('rejected');
          throw error;
        }
        // The write may have committed. Require a status check before a new review.
        finish('unconfirmed');
        if (panel.isConnected) {
          body.replaceChildren(button(() => t('Check for proposals'), status));
          appendRevoke();
        }
        return;
      } finally { ownerSetup?.lock(false); }
      finish('accepted');
      if (panel.isConnected) await client.retry();
    }), button(() => t('Decline chat proposal'), async () => {
      clearTimeout(timer);
      await command('decline', { clientId, pendingId });
      onStatus({ enabled: true, pending: false });
      await status();
    }));
    appendRevoke();
  }

  async function status() {
    // A failed refresh cannot authorize a revoke in the shared panel.
    confirmedGrant = undefined;
    const clientId = previewClient ?? select.value;
    const result = await command('status', { clientId });
    if (!panel.isConnected) return;
    select.value = clientId;
    previewClient = undefined;
    proposalsAllowed = state.role !== 'viewer' && result.proposalsAllowed === true
      && (!ownerSetup || ownerSetup.capabilities.proposals);
    if (guided && !ownerSetup && (typeof result.enabled !== 'boolean'
        || (result.enabled && !validGrant(result.grant)))) throw new Error();
    onStatus(result);
    if (ownerSetup && (typeof result.enabled !== 'boolean' || (result.enabled && !ownerSetup.canRevoke()))) throw new Error();
    if (!result.enabled) return setup();
    const end = deadline(result);
    body.replaceChildren(el('p', () => t('Chat access ends by ') + end.toLocaleTimeString(locale()) + '.'),
      el('small', () => t('Connect this client through the operator’s sign-in page. Closing this panel keeps access active.')));
    if (guided) {
      if (!ownerSetup) confirmedGrant = { clientId, grant: result.grant };
      if (result.pending) {
        expiry({ ...result, expires: result.pendingExpires }, 'The proposal expired. Check access and request a fresh proposal.', true);
      } else expiry(result, 'Chat access expired. Check access to begin again.', false);
      focusAfter = body.firstElementChild;
      body.prepend(el('strong', () => t('Selected trip · {0}', state.trip.title)));
      if (!result.pairing) {
        body.append(el('p', () => t('Revoke the previous grant to set up a new connection.')));
        appendRevoke();
        return;
      }
      body.append(el('p', () => t('In your own Claude account, add this remote MCP connector using OAuth. Leave the client secret blank.')),
        el('code', location.origin + '/mcp'), el('p', () => t('Public client ID · {0}', clientId)),
        el('strong', () => t('Pairing code · {0}', result.pairing)),
        el('p', () => t("Enter this code only on this site's Connect Claude form. Never send it in chat.")),
        el('small', () => t('Confirm only a connection you started. Revoking access cannot erase data already received.')),
        el('p', () => [result.proposals ? t('Read access and proposals') : t('Read-only access'),
          t('Share anonymous itinerary order and fixed status'), result.fields.dates && t('Calendar dates'),
          result.fields.times && t('Visit and travel times'), result.fields.costs && t('Estimates and forecast changes')]
          .filter(Boolean).join(' · ')));
    }
    if (result.pending) body.append(button(() => t('Review chat proposal'), showReview));
    else if (result.proposals) body.append(button(() => t('Check for proposals'), status));
    appendRevoke();
  }

  select.onchange = () => {
    if (previewClient != null) select.value = previewClient;
    if (select.disabled || !select.value) return;
    clearTimeout(timer);
    return run(async () => {
      body.replaceChildren();
      await status();
    });
  };
  panel.append(el('h2', () => t('Remote chat')), message, clientLabel, body);
  container.append(panel);
  void run(async () => {
    const result = await client.extension('remoteMcp', { action: 'clients' });
    if (!panel.isConnected) return;
    const { clients } = result;
    guided = result.guided === true;
    if (ownerSetup && !guided) throw new Error();
    if (guided) {
      if (state.role !== 'owner' || !Array.isArray(clients) || !clients.includes('claude-pilot')) throw new Error();
      observer.observe(document.body, { subtree: true, childList: true });
      const placeholder = el('option', () => t('Choose a provider'));
      placeholder.value = '';
      placeholder.disabled = true;
      select.append(placeholder, new Option('Claude', 'claude-pilot'));
      select.value = '';
      bindText(clientLabel, () => t('Assistant provider'));
      if (ownerSetup) focusAfter = select;
      else {
        clientLabel.remove();
        body.append(el('strong', () => t('Selected trip · {0}', state.trip.title)),
          button(() => t('Use this trip'), () => {
            body.before(clientLabel);
            body.replaceChildren();
            focusAfter = select;
          }));
      }
      return;
    }
    for (const id of clients) select.add(new Option(id, id));
    await status();
  });
}
