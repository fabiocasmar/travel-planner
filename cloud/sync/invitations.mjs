import { paymentDetails, spendingSummary } from './payments.mjs';
import { travelDetails } from './itinerary.mjs';
import { bindText, calendarDate, t } from './i18n/language.mjs';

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
  let guests = [];

  function close() {
    sequence++;
    guests = [];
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

  function travelerLabel(person) {
    return t('Traveler ') + person.number + (person.name ? ' · ' + person.name : '');
  }

  function travelerPicker(member, travelers, rosterVersion) {
    const box = el('div');
    box.className = 'traveler-picker';
    const current = travelers.find(person => person.id === member.participantId);
    const select = el('select');
    bindText(select, () => '', () => t('Traveler for {0}', member.email));
    select.add(bindText(new Option('', ''), () => t('No linked traveler')));
    for (const person of travelers) select.add(bindText(new Option('', person.id), () => travelerLabel(person)));
    select.value = current?.id ?? '';
    const save = button('', () => run({
      action: 'link', email: member.email, expectedVersion: member.version,
      expectedRosterVersion: rosterVersion, participantId: select.value || null,
    }));
    bindText(save, () => t('Save traveler'), () => t('Save traveler for {0}', member.email));
    save.disabled = true;
    select.onchange = () => { save.disabled = select.value === (current?.id ?? ''); };
    box.append(el('small', () => current ? travelerLabel(current) : t('Traveler unresolved')), select, save);
    return box;
  }

  function guestRow(member, index, travelers, rosterVersion) {
    const { email, status, role, permissions } = member;
    const row = el('article');
    const controls = el('div');
    controls.className = 'line';
    const blocked = member.blocked || permissions === null;
    const label = blocked ? 'Access blocked' : status === 'active' ? 'Active' : 'Pending';
    const permission = role === 'editor' ? 'Can edit' : 'Can view';
    const edit = button('', () => {
      panel.querySelector('form').replaceWith(accessForm(member));
      panel.querySelector('select').focus();
    });
    bindText(edit, () => t('Change access'), () => t('Change access for {0}', email));
    edit.hidden = Boolean(member.reinvite);
    const remove = button('', () => {
      remove.hidden = true;
      edit.hidden = true;
      const cancel = button(() => t('Cancel'), () => {
        controls.replaceChildren(edit, remove);
        edit.hidden = Boolean(member.reinvite);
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
    controls.append(edit, remove);
    const labels = [label, permission, 'Itinerary', permissions?.spending && 'Spending', permissions?.reservations && 'Reservations'];
    row.append(el('strong', email), el('small', () => labels.filter(Boolean).map(key => t(key)).join(' · ')), controls);
    if (member.reviewSpending) row.append(el('small', () => t('Spending is hidden. Review the new details under Change access before sharing again.')));
    if (blocked) row.append(el('small', () => member.reinvite ? t('Remove this guest and invite them again.')
      : t('Repair access by reviewing the permissions under Change access and saving them.')));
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
    const who = el('label', () => t('Google account email'));
    who.append(address);
    const role = el('select');
    role.add(bindText(new Option('', 'viewer'), () => t('Can view')));
    role.add(bindText(new Option('', 'editor'), () => t('Can edit')));
    const permission = el('label', () => t('Permission'));
    permission.append(role);
    role.value = member?.role ?? 'viewer';
    const choices = el('div');
    choices.className = 'access-choices';
    function toggle(label, selected) {
      const wrapper = el('label');
      const control = el('input');
      control.type = 'checkbox';
      control.checked = selected === true;
      wrapper.append(control, el('span', () => t(label)));
      choices.append(wrapper);
      return control;
    }
    const spending = toggle('Share spending', member?.permissions?.spending);
    const reservations = toggle('Share reservations', member?.permissions?.reservations);
    const rights = () => ({ role: role.value,
      permissions: { spending: spending.checked, reservations: reservations.checked,
        ...(spending.checked && { spendingVersion: 2 }) } });
    const hint = el('small');
    const content = el('div');
    const controls = el('div');
    const submit = el('button', () => member ? t('Save access') : t('Invite'));
    submit.className = 'primary';
    let version = 0;
    function reset() {
      version++;
      content.replaceChildren();
      const edit = role.value === 'editor';
      bindText(hint, () => [edit ? t('Can edit the itinerary.') : t('Can view the itinerary.'),
        edit && !reservations.checked && t('Editors see which days allow schedule changes. Restrictions may suggest a private commitment.'),
        spending.checked && (edit ? t('Can see spending and add payments.') : t('Can see spending.')),
        spending.checked && t('Includes previous payments, traveler labels, payers, splits, beneficiaries, reimbursements, balances and the forecast.'),
        reservations.checked && t('Can view reservation times and status.')].filter(Boolean).join(' '));
    }
    const preview = button(() => t('Preview guest view'), async () => {
      const request = ++version;
      const active = () => request === version && form.isConnected;
      content.replaceChildren(el('p', () => t('Checking guest view…')));
      try {
        const result = await client.extension('invitations', { action: 'preview', ...rights(),
          ...(member && { email: member.email, expectedVersion: member.version }) });
        if (active()) content.replaceChildren(guestPreview(result));
      } catch {
        if (active()) content.replaceChildren(el('p', () => t('Could not preview this trip. Check access and retry.')));
      }
    });
    form.onchange = reset;
    reset();
    controls.append(preview, submit);
    if (member) controls.append(button(() => t('Cancel'), () => {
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
          bindText(message, () => t('This guest is blocked. Remove this guest and invite them again.'));
          return;
        }
        bindText(message, () => t('This guest is already invited. Review your choices in Change access before saving.'));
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
    bindText(view, () => '', () => t('Guest preview'));
    const editable = role === 'editor';
    function sample(label, prefix = label, suffix = '') {
      const control = button('', null);
      bindText(control, () => t(label), typeof prefix === 'function' ? prefix : () => t(prefix) + suffix);
      control.disabled = true;
      return control;
    }
    const scenario = trip.selectedScenario;
    view.append(el('h2', trip.title), el('small', () => [t('Revision ') + trip.revision, t('Route ') + trip.routeRevision,
      t('Visits ') + trip.factsRevision, t(role)].join(' · ')), el('small', () => t('Active version ') + trip.currentVersionId));
    view.append(el('small', () => traveler ? t('Your traveler · ') + travelerLabel(traveler) : t('Your traveler is unresolved.')));
    if (trip.currency && trip.spending) view.append(spendingSummary(trip));
    if (scenario) view.append(el('small', () => t('Scenario ') + scenario.scenarioId + ' · ' + scenario.revisionId));
    if (editable) {
      const file = el('input');
      file.type = 'file';
      file.disabled = true;
      const label = el('label', () => t('Review proposal file'));
      label.append(file);
      view.append(el('small', () => t('Preview only. The controls below are disabled.')), label);
      if (trip.undo) view.append(sample(trip.undo === 'approval' ? 'Undo approved change' : 'Undo last edit'));
    }
    for (const day of trip.days) {
      view.append(el('h3', () => [t('Day ') + (day.offset + 1), calendarDate(day.date)].filter(Boolean).join(' · ')));
      if (day.scheduleEditable === false) view.append(el('small', () => t('Schedule changes are unavailable on this day.')));
      const target = trip.days.some(d => d.dayId !== day.dayId && d.scheduleEditable !== false);
      const reorder = day.visits.filter(visit => !trip.visitFacts.some(fact => fact.visitId === visit.visitId)).length > 1;
      for (const visit of day.visits) {
        const fact = trip.visitFacts.find(item => item.visitId === visit.visitId);
        if (fact) view.append(el('p', () => visit.name + t(' · visited ') + calendarDate(fact.actualDate)));
        else {
          view.append(el('strong', visit.name), el('small',
            () => [visit.time, visit.location, visit.fixed && t('Fixed')].filter(Boolean).join(' · ')));
          if (travelDetails(visit)) view.append(el('small', () => travelDetails(visit)));
          if (editable) {
            const tools = el('div');
            tools.className = 'line';
            if (!visit.fixed) {
              if (day.scheduleEditable !== false) tools.append(sample('Edit schedule', () => t('Edit schedule {0}', visit.name)));
              tools.append(sample('Rename', 'Rename ', visit.name));
            }
            if (day.scheduleEditable !== false && (target || reorder) && !visit.fixed) tools.append(sample('Move', 'Move ', visit.name));
            if (day.date) tools.append(sample('Complete', 'Complete ', visit.name));
            view.append(tools);
          }
        }
      }
      const bookings = trip.reservations?.filter(r => r.dayId === day.dayId) ?? [];
      if (bookings.length) view.append(el('h3', () => t('Reservations')));
      for (const r of bookings) view.append(el('p', () => [r.name, t(r.status), calendarDate(r.date), r.time, r.timeZone].join(' · ')));
      const payments = trip.expenses?.filter(item => item.dayId === day.dayId) ?? [];
      if (payments.length) view.append(el('h3', () => t('Paid')));
      for (const item of payments) view.append(paymentDetails(trip, item));
      if (editable) {
        const number = day.offset + 1;
        const tools = el('div');
        tools.className = 'line';
        if (day.scheduleEditable !== false) tools.append(sample('Add activity', 'Add activity for day ', number));
        if (day.delay) tools.append(sample('Compare after a delay', 'Compare after a delay on day ', number));
        if (day.date && trip.currency && trip.travelers) tools.append(sample('Add expense', 'Add expense for day ', number));
        view.append(tools);
      }
    }
    if (trip.pendingVisits.length) view.append(el('h3', () => t('Pending visits')));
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
    guests = members.filter(member => member.role === 'viewer' || member.role === 'editor');
    const note = el('p', () => t('Guests start with just this itinerary. Private notes, provider references and other trips stay hidden.'));
    const instructions = el('small', () => t('Choose a traveler by their position on this trip. Linking does not change access. Choose No linked traveler to remove a link.'));
    return [note, form, help, el('h2', () => t('Guests · ') + guests.length),
      ...(guests.length && travelers ? [instructions] : []), ...guests.map((member, index) => guestRow(member, index, travelers, rosterVersion))];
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
    const heading = listing ? el('h2', () => t('Who can open this trip')) : panel.firstElementChild;
    heading.tabIndex = -1;
    delete heading.dataset.accessResult;
    if (listing) panel.replaceChildren(heading, message);
    else heading.nextElementSibling.replaceWith(message);
    bindText(message, () => listing ? t('Checking access…') : t('Updating access…'));
    // Keep keyboard focus separate from the live write status. Focusing the
    // status itself can cause TalkBack to announce the same change twice.
    const anchor = listing ? message : heading;
    anchor.focus();
    function replaceControls(...nodes) {
      while (message.nextSibling) message.nextSibling.remove();
      panel.append(...nodes);
      if (!listing) heading.dataset.accessResult = '';
    }
    for (const control of panel.querySelectorAll('input, button, select')) control.disabled = true;
    try {
      const result = await client.extension('invitations', input);
      if (!section.isConnected || sequence !== current) return;
      const here = document.activeElement === anchor;
      replaceControls(...render(result));
      if (input.action === 'update') {
        const saved = result.members.find(member => member.email === input.email);
        if (!saved) throw new Error('Missing guest.');
        bindText(message, () => saved.version === input.expectedVersion ? t('No changes to save.')
          : saved.status === 'active' ? t('Access updated. The guest should sign in again.') : t('Access updated.'));
      } else bindText(message, () => listing ? '' :
        input.action === 'link' ? (input.participantId ? t('Traveler linked for this trip.') : t('Traveler link removed.')) :
        input.action === 'invite' ? t('Invitation saved. Share the sign-in link below.') : t('Access removed.'));
      if (here && listing) panel.querySelector('input').focus();
    } catch (error) {
      if (!section.isConnected || sequence !== current) return;
      const here = document.activeElement === anchor;
      message.role = 'alert';
      bindText(message, () => listing ? t('Could not load guests.') :
        input.action === 'link' && error?.status === 409
          ? t('The traveler list or invitation changed. Refresh access and review the travelers before saving.')
          : t('Could not confirm the change. Check access before trying again.'));
      replaceControls(button(() => t('Refresh access'), () => run({ action: 'list' })));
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
