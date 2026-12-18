import { bindText, calendarDate, feedback, locale, money, t, travelMode } from './i18n/language.mjs';
// Shared planner only. The host session authenticates the traveler. Never ask
// the browser for a chat token or let a proposal supply an operation to save.
import { rejected } from './client.mjs';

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

export function mountRemoteChat(container, { client, state, onStatus, beginApproval }) {
  const panel = el('section');
  const body = el('div');
  const message = el('p');
  message.role = 'status';
  const select = el('select');
  let sequence = 0, previewClient;
  const clientLabel = el('label', () => {
    if (previewClient != null) select.value = previewClient;
    return t('Chat client');
  });
  clientLabel.append(select);
  let proposalsAllowed = false;
  const command = (action, input = {}) => client.extension('remoteMcp', { action, clientId: select.value, ...input });
  const unavailable = () => t('Chat unavailable or access ended. Continue planning manually below. Refresh to check the latest trip.');

  async function run(work) {
    const token = ++sequence;
    select.disabled = true;
    for (const button of panel.querySelectorAll('button')) button.disabled = true;
    bindText(message, () => '');
    try {
      await work();
    } catch (error) {
      bindText(message, error.protectedDetails
        ? () => t('These choices affect protected details. Review the available chat permissions.') : unavailable);
    } finally {
      if (token === sequence) {
        select.disabled = previewClient != null;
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
    previewClient = undefined;
    body.replaceChildren(el('p', () => t('Read access includes day order, temporary visit IDs and fixed status. Names, addresses, notes and payments stay out of chat.')));
    const fields = {};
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
    body.append(button(() => t('Preview chat access'), async () => {
      const choices = Object.fromEntries(Object.entries(fields).map(([key, input]) => [key, !input.disabled && input.checked]));
      const clientId = select.value;
      const draft = await command('preview', { clientId, fields: choices });
      // The consent belongs to the previewed client. A translated heading
      // or a browser restoring the select must never retarget the grant.
      previewClient = select.value = clientId;
      body.replaceChildren(el('strong', () => t('Outgoing context for ') + clientId), el('pre', JSON.stringify(draft.context, null, 2)),
        el('p', () => t('Access lasts up to 15 minutes or until the trip changes. The client can retain shared data. Only you can approve a proposal here.')),
        button(() => t('Grant chat access'), async () => {
          select.value = clientId;
          await command('grant', { clientId, consentId: draft.consentId });
          await status();
        }), button(() => t('Cancel'), setup));
    }));
  }

  const revoke = () => button(() => t('Revoke chat access'), async () => {
    await command('revoke');
    onStatus({ enabled: false, revoked: true });
    setup();
    bindText(message, () => t('Chat access revoked.'));
  });

  async function showReview() {
    const impact = await command('review');
    const { pendingId, impactDigest } = impact;
    const key = crypto.randomUUID();
    body.replaceChildren();
    review(body, impact, state.trip.currency);
    body.append(button(() => t('Approve chat proposal'), async () => {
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
        if (panel.isConnected) body.replaceChildren(button(() => t('Check for proposals'), status), revoke());
        return;
      }
      finish('accepted');
      if (panel.isConnected) await client.retry();
    }), button(() => t('Decline chat proposal'), async () => {
      await command('decline', { pendingId });
      onStatus({ enabled: true, pending: false });
      await status();
    }), revoke());
  }

  async function status() {
    const clientId = previewClient ?? select.value;
    const result = await command('status', { clientId });
    if (!panel.isConnected) return;
    select.value = clientId;
    previewClient = undefined;
    proposalsAllowed = state.role !== 'viewer' && result.proposalsAllowed === true;
    onStatus(result);
    if (!result.enabled) return setup();
    body.replaceChildren(el('p', () => t('Chat access ends by ') + new Date(result.expires).toLocaleTimeString(locale()) + '.'),
      el('small', () => t('Connect this client through the operator’s sign-in page. Closing this panel keeps access active.')));
    if (result.pending) body.append(button(() => t('Review chat proposal'), showReview));
    else if (result.proposals) body.append(button(() => t('Check for proposals'), status));
    body.append(revoke());
  }

  select.onchange = () => {
    if (previewClient != null) select.value = previewClient;
    if (select.disabled) return;
    return run(async () => {
      body.replaceChildren();
      await status();
    });
  };
  panel.append(el('h2', () => t('Remote chat')), message, clientLabel, body);
  container.append(panel);
  void run(async () => {
    const { clients } = await client.extension('remoteMcp', { action: 'clients' });
    for (const id of clients) select.add(new Option(id, id));
    await status();
  });
}
