// Shared planner only. The host session authenticates the traveler. Never ask
// the browser for a chat token or let a proposal supply an operation to save.
import { rejected } from './client.mjs';

function el(tag, text = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

function amount(value, currency) {
  if (!currency || value == null) return 'Unknown';
  const format = new Intl.NumberFormat('en', { style: 'currency', currency, currencyDisplay: 'code' });
  return format.format(value / 10 ** format.resolvedOptions().maximumFractionDigits);
}

function review(panel, impact, currency) {
  panel.append(el('h2', 'Review proposed changes'));
  for (const day of impact.days) {
    const section = el('article');
    section.append(el('strong', ['Day ' + (day.offset + 1), day.date].filter(Boolean).join(' · ')));
    for (const [label, route] of [['Before', day.before], ['After', day.after]]) {
      section.append(el('p', label));
      if (!route.length) section.append(el('small', 'Open day'));
      for (const [index, stop] of route.entries()) {
        const detail = [stop.time, stop.name, stop.city, stop.location, stop.timeZone, stop.fixed && 'Fixed',
          stop.meal && 'Meal', stop.durationMinutes && stop.durationMinutes + ' min',
          stop.rest && stop.rest + ' min rest', 'estimateMinor' in stop && amount(stop.estimateMinor, currency)];
        if (index || stop.travel != null) section.append(el('small', [stop.mode || 'Travel',
          stop.travel == null ? 'Unknown duration' : stop.travel + ' min',
          'fare' in stop && amount(stop.fare, currency)].filter(Boolean).join(' · ')));
        section.append(el('p', detail.filter(Boolean).join(' · ')));
      }
    }
    panel.append(section);
  }
  if ('incomplete' in impact) {
    panel.append(el('strong', impact.incomplete ? 'Incomplete prices' : 'Forecast change · ' + amount(impact.deltaMinor, currency)));
  }
  for (const warning of impact.warnings) panel.append(el('small', warning));
}

export function mountRemoteChat(container, { client, state, onStatus, beginApproval }) {
  const panel = el('section');
  const body = el('div');
  const message = el('p');
  message.role = 'status';
  const select = el('select');
  const clientLabel = el('label', 'Chat client');
  clientLabel.append(select);
  let sequence = 0;
  let proposalsAllowed = false;
  const command = (action, input = {}) => client.extension('remoteMcp', { action, clientId: select.value, ...input });
  const unavailable = 'Chat unavailable or access ended. Continue planning manually below. Refresh to check the latest trip.';

  async function run(work) {
    const token = ++sequence;
    select.disabled = true;
    for (const button of panel.querySelectorAll('button')) button.disabled = true;
    message.textContent = '';
    try {
      await work();
    } catch (error) {
      message.textContent = error.protectedDetails
        ? 'These choices affect protected details. Review the available chat permissions.' : unavailable;
    } finally {
      if (token === sequence) {
        select.disabled = false;
        for (const button of panel.querySelectorAll('button')) button.disabled = false;
      }
    }
  }
  function button(text, work) {
    const control = el('button', text);
    control.onclick = () => run(work);
    return control;
  }

  function setup() {
    body.replaceChildren(el('p', 'Read access includes day order, temporary visit IDs and fixed status. Names, addresses, notes and payments stay out of chat.'));
    const fields = {};
    for (const [name, label] of [
      ['dates', 'Calendar dates'], ['times', 'Visit and travel times'], ['costs', 'Estimates and forecast changes'],
      ['proposals', 'Allow proposals'],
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
    if (!proposalsAllowed) body.append(el('small', 'You can grant read access. Proposals are unavailable with your current access.'));
    body.append(button('Preview chat access', async () => {
      const choices = Object.fromEntries(Object.entries(fields).map(([key, input]) => [key, !input.disabled && input.checked]));
      const draft = await command('preview', { fields: choices });
      body.replaceChildren(el('strong', 'Outgoing context for ' + select.value), el('pre', JSON.stringify(draft.context, null, 2)),
        el('p', 'Access lasts up to 15 minutes or until the trip changes. The client can retain shared data. Only you can approve a proposal here.'),
        button('Grant chat access', async () => {
          await command('grant', { consentId: draft.consentId });
          await status();
        }), button('Cancel', setup));
    }));
  }

  const revoke = () => button('Revoke chat access', async () => {
    await command('revoke');
    onStatus({ enabled: false, revoked: true });
    setup();
    message.textContent = 'Chat access revoked.';
  });

  async function showReview() {
    const impact = await command('review');
    const { pendingId, impactDigest } = impact;
    const key = crypto.randomUUID();
    body.replaceChildren();
    review(body, impact, state.trip.currency);
    body.append(button('Approve chat proposal', async () => {
      const finish = beginApproval();
      try {
        await command('approve', { pendingId, impactDigest, key });
      } catch (error) {
        if (rejected(error)) {
          finish('rejected');
          throw error;
        }
        // The write may have committed. Require a status check before a new review.
        finish('unconfirmed');
        if (panel.isConnected) body.replaceChildren(button('Check for proposals', status), revoke());
        return;
      }
      finish('accepted');
      if (panel.isConnected) await client.retry();
    }), button('Decline chat proposal', async () => {
      await command('decline', { pendingId });
      onStatus({ enabled: true, pending: false });
      await status();
    }), revoke());
  }

  async function status() {
    const result = await command('status');
    if (!panel.isConnected) return;
    proposalsAllowed = state.role !== 'viewer' && result.proposalsAllowed === true;
    onStatus(result);
    if (!result.enabled) return setup();
    body.replaceChildren(el('p', 'Chat access ends by ' + new Date(result.expires).toLocaleTimeString() + '.'),
      el('small', 'Connect this client through the operator’s sign-in page. Closing this panel keeps access active.'));
    if (result.pending) body.append(button('Review chat proposal', showReview));
    else if (result.proposals) body.append(button('Check for proposals', status));
    body.append(revoke());
  }

  select.onchange = () => run(async () => {
    body.replaceChildren();
    await status();
  });
  panel.append(el('h2', 'Remote chat'), message, clientLabel, body);
  container.append(panel);
  void run(async () => {
    const { clients } = await client.extension('remoteMcp', { action: 'clients' });
    for (const id of clients) select.add(new Option(id, id));
    await status();
  });
}
