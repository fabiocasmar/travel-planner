import { bindText, t } from './i18n/language.mjs';

// The server independently checks the current owner on every operation.
// Keep addresses in the open panel only. The link carries no invitation data.
function el(tag, text = '') {
  const node = document.createElement(tag);
  if (typeof text === 'function') return bindText(node, text);
  node.textContent = text;
  return node;
}

function button(text, click) {
  const node = el('button', text);
  node.type = 'button';
  node.onclick = click;
  return node;
}

export function mountInvitations(container, { client, state }) {
  if (state.phase !== 'confirmed' || state.role !== 'owner' || !state.features?.includes('invitations')) {
    return () => {};
  }
  const section = el('section');
  section.className = 'invitations';
  const toggle = button(() => t('Manage access'), () => {
    if (panel.hidden) {
      panel.hidden = false;
      toggle.setAttribute('aria-expanded', 'true');
      void run({ action: 'list' });
    } else close();
  });
  const panel = el('div');
  panel.id = 'trip-invitations';
  toggle.setAttribute('aria-controls', panel.id);
  section.append(toggle, panel);
  container.append(section);
  let sequence = 0;

  function close() {
    sequence++;
    panel.hidden = true;
    panel.replaceChildren();
    toggle.setAttribute('aria-expanded', 'false');
  }

  panel.onkeydown = event => {
    if (event.key === 'Escape' && !event.defaultPrevented) {
      event.preventDefault();
      if (toggle.disabled) return;
      close();
      toggle.focus();
    }
  };

  function guestRow({ email, status, role }, index) {
    const row = el('article');
    const controls = el('div');
    controls.className = 'line';
    const label = () => status === 'active' ? t('Active') : t('Pending');
    const permission = () => role === 'editor' ? t('Can edit') : t('Can view');
    const remove = button('', () => {
      remove.hidden = true;
      const cancel = button(() => t('Cancel'), () => {
        controls.replaceChildren(remove);
        controls.removeAttribute('role');
        controls.removeAttribute('aria-labelledby');
        controls.onkeydown = null;
        remove.hidden = false;
        remove.focus();
      });
      const confirm = button(() => t('Confirm removal'), () => run({ action: 'revoke', email }));
      const question = el('p', () => t('Remove access for {0}?', email));
      question.id = 'revoke-question-' + index;
      controls.setAttribute('role', 'group');
      controls.setAttribute('aria-labelledby', question.id);
      for (const choice of [cancel, confirm]) choice.setAttribute('aria-describedby', question.id);
      controls.onkeydown = event => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        if (!cancel.disabled) cancel.click();
      };
      controls.append(question, cancel, confirm);
      cancel.focus();
    });
    bindText(remove, () => t('Remove'), () => t('Remove {0}', email));
    controls.append(remove);
    row.append(el('strong', email), el('small', () => label() + ' · ' + permission()), controls);
    return row;
  }

  function render(members) {
    const form = el('form');
    form.autocomplete = 'off';
    const address = el('input');
    address.type = 'email';
    address.autocomplete = 'off';
    address.spellcheck = false;
    address.autocapitalize = 'none';
    address.required = true;
    address.maxLength = 254;
    const who = el('label', () => t('Google account email'));
    who.append(address);
    const role = el('select');
    role.add(bindText(new Option('', 'viewer'), () => t('Can view')));
    role.add(bindText(new Option('', 'editor'), () => t('Can edit')));
    const permission = el('label', () => t('Permission'));
    permission.append(role);
    const submit = el('button', () => t('Invite'));
    submit.className = 'primary';
    form.append(who, permission, submit);
    form.onsubmit = event => {
      event.preventDefault();
      if (!submit.disabled) void run({ action: 'invite', email: address.value.trim(), role: role.value });
    };
    const tripId = state.trip?.tripId;
    const link = el('a', location.origin + '/' + (tripId ? '#trip=' + encodeURIComponent(tripId) : ''));
    link.href = link.textContent;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    const help = el('small', () => t('No email is sent. Share this link with guests and ask them to sign in with the invited Google account. '));
    help.append(link);
    if (navigator.clipboard?.writeText) {
      const copy = button(() => t('Copy link'), async () => {
        try {
          await navigator.clipboard.writeText(link.href);
          bindText(copy, () => t('Link copied'));
        } catch {
          bindText(copy, () => t('Select the link above to copy'));
        }
      });
      copy.className = 'secondary';
      help.append(copy);
    }
    const guests = members.filter(member => member.role === 'viewer' || member.role === 'editor');
    const note = el('p', () => t('Guests see this itinerary and expenses. Editors can also change activities and add expenses. Invitations exclude private notes and other trips.'));
    return [note, form, help, el('h2', () => t('Guests · ') + guests.length), ...guests.map(guestRow)];
  }

  async function run(input) {
    const current = ++sequence;
    const listing = input.action === 'list';
    // Closing invalidates a pending response. Let the owner dismiss a
    // read, but keep the result of an invite or removal reachable.
    toggle.disabled = !listing;
    const message = el('p');
    message.tabIndex = -1;
    message.role = 'status';
    message.setAttribute('aria-atomic', 'true');
    const prior = panel.querySelector('[role="status"], [role="alert"]');
    if (prior) prior.replaceWith(message);
    else panel.replaceChildren(el('h2', () => t('Who can open this trip')), message);
    bindText(message, () => listing ? t('Checking access…') : t('Updating access…'));
    // Focus the pending update before disabling the form. If the person
    // leaves this panel while waiting, do not take focus back on response.
    message.focus();
    for (const control of panel.querySelectorAll('input, button, select')) control.disabled = true;
    try {
      const { members } = await client.extension('invitations', input);
      if (!section.isConnected || sequence !== current) return;
      const here = document.activeElement === message;
      panel.replaceChildren(el('h2', () => t('Who can open this trip')), message, ...render(members));
      bindText(message, () => listing ? '' :
        input.action === 'invite' ? t('Invitation saved. Share the sign-in link below.') : t('Access removed.'));
      if (here) (listing ? panel.querySelector('input') : message).focus();
    } catch {
      if (!section.isConnected || sequence !== current) return;
      const here = document.activeElement === message;
      message.role = 'alert';
      bindText(message, () => listing ? t('Could not load guests.') :
        t('Could not confirm the change. Check access before trying again.'));
      panel.replaceChildren(message, button(() => t('Refresh access'), () => run({ action: 'list' })));
      if (here) message.focus();
    } finally {
      if (sequence === current) toggle.disabled = false;
    }
  }

  close();
  return () => {
    close();
    section.remove();
  };
}
