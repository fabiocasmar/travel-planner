import { paymentDetails, spendingSummary } from './payments.mjs';
import { travelDetails } from './itinerary.mjs';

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

export function mountInvitations(container, { client, state }) {
  if (state.phase !== 'confirmed' || state.role !== 'owner' || !state.features?.includes('invitations')) {
    return () => {};
  }
  const section = el('section');
  section.className = 'invitations';
  const toggle = button('Manage access', () => {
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
  let guests = [];

  function close() {
    sequence++;
    guests = [];
    panel.hidden = true;
    panel.replaceChildren();
    toggle.setAttribute('aria-expanded', 'false');
  }

  function travelerLabel(person) {
    return 'Traveler ' + person.number + (person.name ? ' · ' + person.name : '');
  }

  function travelerPicker(member, travelers, rosterVersion) {
    const box = el('div');
    box.className = 'traveler-picker';
    const current = travelers.find(person => person.id === member.participantId);
    const select = el('select');
    select.setAttribute('aria-label', 'Traveler for ' + member.email);
    select.add(new Option('No linked traveler', ''));
    for (const person of travelers) select.add(new Option(travelerLabel(person), person.id));
    select.value = current?.id ?? '';
    const save = button('Save traveler', () => run({
      action: 'link', email: member.email, expectedVersion: member.version,
      expectedRosterVersion: rosterVersion, participantId: select.value || null,
    }));
    save.setAttribute('aria-label', 'Save traveler for ' + member.email);
    save.disabled = true;
    select.onchange = () => { save.disabled = select.value === (current?.id ?? ''); };
    box.append(el('small', current ? travelerLabel(current) : 'Traveler unresolved'), select, save);
    return box;
  }

  function guestRow(member, travelers, rosterVersion) {
    const { email, status, role, permissions } = member;
    const row = el('article');
    const controls = el('div');
    controls.className = 'line';
    const blocked = member.blocked || permissions === null;
    const label = blocked ? 'Access blocked' : status === 'active' ? 'Active' : 'Pending';
    const permission = role === 'editor' ? 'Can edit' : 'Can view';
    const edit = button('Change access', () => {
      panel.querySelector('form').replaceWith(accessForm(member));
      panel.querySelector('select').focus();
    });
    edit.setAttribute('aria-label', 'Change access for ' + email);
    edit.hidden = Boolean(member.reinvite);
    const remove = button('Remove', () => {
      const cancel = button('Cancel', () => {
        controls.replaceChildren(edit, remove);
        remove.focus();
      });
      const confirm = button('Confirm removal', () => run({ action: 'revoke', email }));
      controls.replaceChildren(el('p', 'Remove access for ' + email + '?'), cancel, confirm);
      cancel.focus();
    });
    remove.setAttribute('aria-label', 'Remove ' + email);
    controls.append(edit, remove);
    const labels = [label, permission, 'Itinerary', permissions?.spending && 'Spending', permissions?.reservations && 'Reservations'];
    row.append(el('strong', email), el('small', labels.filter(Boolean).join(' · ')), controls);
    if (blocked) row.append(el('small', member.reinvite ? 'Remove this guest and invite them again.'
      : 'Repair access by reviewing the permissions under Change access and saving them.'));
    else if (travelers) row.append(travelerPicker(member, travelers, rosterVersion));
    return row;
  }

  function accessForm(member) {
    const form = el('form');
    form.autocomplete = 'off';
    const address = el('input');
    address.type = 'email';
    address.value = member?.email ?? '';
    address.readOnly = Boolean(member);
    address.autocomplete = 'off';
    address.spellcheck = false;
    address.autocapitalize = 'none';
    address.required = true;
    address.maxLength = 254;
    const who = el('label', 'Google account email');
    who.append(address);
    const role = el('select');
    role.add(new Option('Can view', 'viewer'));
    role.add(new Option('Can edit', 'editor'));
    role.value = member?.role ?? 'viewer';
    const permission = el('label', 'Permission');
    permission.append(role);
    const choices = el('div');
    choices.className = 'access-choices';
    function toggle(label, selected) {
      const wrapper = el('label');
      const control = el('input');
      control.type = 'checkbox';
      control.checked = selected === true;
      wrapper.append(control, el('span', label));
      choices.append(wrapper);
      return control;
    }
    const spending = toggle('Share spending', member?.permissions?.spending);
    const reservations = toggle('Share reservations', member?.permissions?.reservations);
    const rights = () => ({ role: role.value,
      permissions: { spending: spending.checked, reservations: reservations.checked } });
    const hint = el('small');
    const content = el('div');
    const controls = el('div');
    const submit = el('button', member ? 'Save access' : 'Invite');
    submit.className = 'primary';
    let version = 0;
    function reset() {
      version++;
      content.replaceChildren();
      const edit = role.value === 'editor';
      hint.textContent = (edit ? 'Can edit the itinerary.' : 'Can view the itinerary.')
        + (spending.checked ? (edit ? ' Can see spending and add payments.' : ' Can see spending.') : '')
        + (reservations.checked ? ' Can view reservation times and status.' : '');
    }
    const preview = button('Preview guest view', async () => {
      const request = ++version;
      const active = () => request === version && form.isConnected;
      content.replaceChildren(el('p', 'Checking guest view…'));
      try {
        const result = await client.extension('invitations', { action: 'preview', ...rights(),
          ...(member && { email: member.email, expectedVersion: member.version }) });
        if (active()) content.replaceChildren(guestPreview(result));
      } catch {
        if (active()) content.replaceChildren(el('p', 'Could not preview this trip. Check access and retry.'));
      }
    });
    form.onchange = reset;
    reset();
    controls.append(preview, submit);
    if (member) controls.append(button('Cancel', () => {
      form.replaceWith(accessForm());
      panel.querySelector('input').focus();
    }));
    controls.className = 'line';
    form.append(who, permission, choices, hint, controls, content);
    form.onsubmit = event => {
      event.preventDefault();
      if (submit.disabled) return;
      reset();
      const existing = !member && guests.find(row => row.email.toLowerCase() === address.value.trim().toLowerCase());
      if (existing) {
        const message = panel.querySelector('[role="status"]');
        if (existing.reinvite) {
          message.textContent = 'This guest is blocked. Remove this guest and invite them again.';
          return;
        }
        message.textContent = 'This guest is already invited. Review your choices in Change access before saving.';
        const edit = accessForm({ ...existing, ...rights() });
        form.replaceWith(edit);
        edit.querySelector('select').focus();
        return;
      }
      void run({ action: member ? 'update' : 'invite', email: address.value.trim(), ...rights(),
        ...(member && { expectedVersion: member.version }) });
    };
    return form;
  }

  function guestPreview({ role, trip, traveler }) {
    const view = el('section');
    view.setAttribute('aria-label', 'Guest preview');
    if (trip.currency && trip.spending) view.append(spendingSummary(trip));
    const editable = role === 'editor';
    function sample(label, accessibleName = label) {
      const control = button(label, null);
      control.setAttribute('aria-label', accessibleName);
      control.disabled = true;
      return control;
    }
    const scenario = trip.selectedScenario;
    view.append(el('h2', trip.title), el('small', 'Revision ' + trip.revision + ' · Route ' + trip.routeRevision
      + ' · Visits ' + trip.factsRevision + ' · ' + role), el('small', 'Active version ' + trip.currentVersionId));
    view.append(el('small', traveler ? 'Your traveler · ' + travelerLabel(traveler) : 'Your traveler is unresolved.'));
    if (scenario) view.append(el('small', 'Scenario ' + scenario.scenarioId + ' · ' + scenario.revisionId));
    if (editable) {
      const file = el('input');
      file.type = 'file';
      file.disabled = true;
      const label = el('label', 'Review proposal file');
      label.append(file);
      view.append(el('small', 'Preview only. The controls below are disabled.'), label);
      if (trip.undo) view.append(sample(trip.undo === 'approval' ? 'Undo approved change' : 'Undo last edit'));
    }
    for (const day of trip.days) {
      view.append(el('h3', ['Day ' + (day.offset + 1), day.date].filter(Boolean).join(' · ')));
      for (const visit of day.visits) {
        const fact = trip.visitFacts.find(item => item.visitId === visit.visitId);
        if (fact) view.append(el('p', visit.name + ' · visited ' + fact.actualDate));
        else {
          view.append(el('strong', visit.name), el('small',
            [visit.time, visit.location, visit.fixed && 'Fixed'].filter(Boolean).join(' · ')));
          const details = travelDetails(visit);
          if (details) view.append(el('small', details));
          if (editable) {
            const tools = el('div');
            tools.className = 'line';
            if (!visit.fixed) {
              tools.append(sample('Edit schedule', 'Edit schedule ' + visit.name), sample('Rename', 'Rename ' + visit.name));
              if (trip.days.length > 1) tools.append(sample('Move', 'Move ' + visit.name));
            }
            if (day.date) tools.append(sample('Complete', 'Complete ' + visit.name));
            view.append(tools);
          }
        }
      }
      const bookings = trip.reservations?.filter(r => r.dayId === day.dayId) ?? [];
      if (bookings.length) view.append(el('h3', 'Reservations'));
      for (const r of bookings) view.append(el('p', [r.name, r.status, r.date, r.time, r.timeZone].join(' · ')));
      const payments = trip.expenses?.filter(item => item.dayId === day.dayId) ?? [];
      if (payments.length) view.append(el('h3', 'Paid'));
      for (const item of payments) view.append(paymentDetails(trip, item));
      if (editable) {
        const number = day.offset + 1;
        const tools = el('div');
        tools.className = 'line';
        tools.append(sample('Add activity', 'Add activity for day ' + number));
        if (day.delay) tools.append(sample('Compare after a delay', 'Compare after a delay on day ' + number));
        if (day.date && trip.currency && trip.travelers) tools.append(sample('Add expense', 'Add expense for day ' + number));
        view.append(tools);
      }
    }
    if (trip.pendingVisits.length) view.append(el('h3', 'Pending visits'));
    for (const name of trip.pendingVisits) view.append(el('p', name));
    return view;
  }

  function render({ members, travelers, rosterVersion }) {
    const form = accessForm();
    const tripId = state.trip?.tripId;
    const link = el('a', location.origin + '/' + (tripId ? '#trip=' + encodeURIComponent(tripId) : ''));
    link.href = link.textContent;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    const help = el('small', 'No email is sent. Share this link with guests and ask them to sign in with the invited Google account. ');
    help.append(link);
    if (navigator.clipboard?.writeText) {
      const copy = button('Copy link', async () => {
        try {
          await navigator.clipboard.writeText(link.href);
          copy.textContent = 'Link copied';
        } catch {
          copy.textContent = 'Select the link above to copy';
        }
      });
      copy.className = 'secondary';
      help.append(copy);
    }
    guests = members.filter(member => member.role === 'viewer' || member.role === 'editor');
    const note = el('p', 'Guests start with just this itinerary. Private notes, provider references and other trips stay hidden.');
    const instructions = el('small', 'Choose a traveler by their position on this trip. Linking does not change access. Choose No linked traveler to remove a link.');
    return [note, form, help, el('h2', 'Guests · ' + guests.length),
      ...(guests.length && travelers ? [instructions] : []), ...guests.map(member => guestRow(member, travelers, rosterVersion))];
  }

  async function run(input) {
    const current = ++sequence;
    let message = panel.querySelector('[role="status"]');
    if (!message) {
      message = el('p');
      message.role = 'status';
      panel.replaceChildren(el('h2', 'Who can open this trip'), message);
    }
    message.textContent = input.action === 'list' ? 'Checking access…' : 'Updating access…';
    for (const control of panel.querySelectorAll('input, button, select')) control.disabled = true;
    try {
      const result = await client.extension('invitations', input);
      if (!section.isConnected || sequence !== current) return;
      panel.replaceChildren(el('h2', 'Who can open this trip'), message, ...render(result));
      if (input.action === 'update') {
        // The server checks the expected version even for an unchanged form.
        const saved = result.members.find(member => member.email === input.email);
        if (!saved) throw new Error('Missing guest.');
        if (saved.version === input.expectedVersion) message.textContent = 'No changes to save.';
        else message.textContent = saved.status === 'active'
          ? 'Access updated. The guest should sign in again.' : 'Access updated.';
        return;
      }
      message.textContent = input.action === 'list' ? '' :
        input.action === 'link' ? (input.participantId ? 'Traveler linked for this trip.' : 'Traveler link removed.') :
        input.action === 'invite' ? 'Invitation saved. Share the sign-in link below.' : 'Access removed.';
    } catch (error) {
      if (!section.isConnected || sequence !== current) return;
      message.textContent = input.action === 'list' ? 'Could not load guests.' :
        input.action === 'link' && error?.status === 409
          ? 'The traveler list or invitation changed. Refresh access and review the travelers before saving.'
          : 'Could not confirm the change. Check access before trying again.';
      panel.replaceChildren(message, button('Refresh access', () => run({ action: 'list' })));
    }
  }

  close();
  return () => {
    close();
    section.remove();
  };
}
