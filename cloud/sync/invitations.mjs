// The server independently checks the current owner on every operation.
// Keep addresses in the open panel only. The link carries no invitation data.
function el(tag, text = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

function button(text, click) {
  const node = el('button', text);
  node.type = 'button';
  node.onclick = click;
  return node;
}

export function mountInvitations(container, { client, state, t = key => key }) {
  if (state.phase !== 'confirmed' || state.role !== 'owner' || !state.features?.includes('invitations')) {
    return () => {};
  }
  const section = el('section');
  section.className = 'invitations';
  const toggle = button(t('Manage access'), () => {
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

  function guestRow({ email, status, role }) {
    const row = el('article');
    const controls = el('div');
    controls.className = 'line';
    const label = status === 'active' ? t('Active') : t('Pending');
    const permission = role === 'editor' ? t('Can edit') : t('Can view');
    const remove = button(t('Remove'), () => {
      const cancel = button(t('Cancel'), () => {
        controls.replaceChildren(remove);
        remove.focus();
      });
      const confirm = button(t('Confirm removal'), () => run({ action: 'revoke', email }));
      controls.replaceChildren(el('p', t('Remove access for ') + email + '?'), cancel, confirm);
      cancel.focus();
    });
    remove.setAttribute('aria-label', t('Remove ') + email);
    controls.append(remove);
    row.append(el('strong', email), el('small', label + ' · ' + permission), controls);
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
    const who = el('label', t('Google account email'));
    who.append(address);
    const role = el('select');
    role.add(new Option(t('Can view'), 'viewer'));
    role.add(new Option(t('Can edit'), 'editor'));
    const permission = el('label', t('Permission'));
    permission.append(role);
    const submit = el('button', t('Invite'));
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
    const help = el('small', t('No email is sent. Share this link with guests and ask them to sign in with the invited Google account. '));
    help.append(link);
    if (navigator.clipboard?.writeText) {
      const copy = button(t('Copy link'), async () => {
        try {
          await navigator.clipboard.writeText(link.href);
          copy.textContent = t('Link copied');
        } catch {
          copy.textContent = t('Select the link above to copy');
        }
      });
      copy.className = 'secondary';
      help.append(copy);
    }
    const guests = members.filter(member => member.role === 'viewer' || member.role === 'editor');
    const note = el('p', t('Guests see this itinerary and expenses. Editors can also change activities and add expenses. Invitations exclude private notes and other trips.'));
    return [note, form, help, el('h2', t('Guests · ') + guests.length), ...guests.map(guestRow)];
  }

  async function run(input) {
    const current = ++sequence;
    let message = panel.querySelector('[role="status"]');
    if (!message) {
      message = el('p');
      message.role = 'status';
      panel.replaceChildren(el('h2', t('Who can open this trip')), message);
    }
    message.textContent = input.action === 'list' ? t('Checking access…') : t('Updating access…');
    for (const control of panel.querySelectorAll('input, button, select')) control.disabled = true;
    try {
      const { members } = await client.extension('invitations', input);
      if (!section.isConnected || sequence !== current) return;
      panel.replaceChildren(el('h2', t('Who can open this trip')), message, ...render(members));
      message.textContent = input.action === 'list' ? '' :
        input.action === 'invite' ? t('Invitation saved. Share the sign-in link below.') : t('Access removed.');
    } catch {
      if (!section.isConnected || sequence !== current) return;
      message.textContent = input.action === 'list' ? t('Could not load guests.') :
        t('Could not confirm the change. Check access before trying again.');
      panel.replaceChildren(message, button(t('Refresh access'), () => run({ action: 'list' })));
    }
  }

  close();
  return () => {
    close();
    section.remove();
  };
}
