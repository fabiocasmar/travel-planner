import { bindText, calendarDate, t, watchValues } from './i18n/language.mjs';

const topics = new Map([['destination', 'Destination'], ['accommodation', 'Accommodation'], ['activity', 'Activity']]);

function node(tag, label, style) {
  const el = document.createElement(tag);
  if (style) el.className = style;
  if (label) bindText(el, typeof label === 'function' ? label : () => t(label));
  return el;
}

function button(label, run, primary = false) {
  const control = node('button', label, primary ? 'primary' : 'secondary');
  control.type = 'button';
  control.onclick = run;
  return control;
}

function select(label, entries) {
  const wrapper = node('label', label);
  const menu = node('select');
  for (const [value, read] of entries) menu.add(bindText(new Option('', value), read));
  wrapper.append(menu);
  return { wrapper, menu };
}

function choice(type, label) {
  const wrapper = node('label', null, 'poll-choice');
  const input = node('input');
  input.type = type;
  wrapper.append(input, label);
  return { input, wrapper };
}

// Host and guest use the same controls. The server derives identity, role,
// membership and the allowed winner for every request.
export function mountPoll(container, { role, request, trip, applied, applyFailed }) {
  const owner = role === 'owner';
  const panel = node('section', null, 'group-poll');
  panel.id = 'group-poll';
  panel.hidden = true;
  const title = node('h2', 'Group poll');
  title.id = 'poll-title';
  title.tabIndex = -1;
  panel.setAttribute('aria-labelledby', title.id);
  const status = node('p'), error = node('p');
  status.role = 'status';
  error.role = 'alert';
  error.tabIndex = -1;
  error.hidden = true;
  const body = node('fieldset');
  body.setAttribute('aria-labelledby', title.id);
  const refreshValues = watchValues(panel);
  const refresh = button('Refresh poll', load);
  const toggle = button('Group poll', () => {
    panel.hidden = !panel.hidden;
    toggle.setAttribute('aria-expanded', String(!panel.hidden));
    if (!panel.hidden) {
      title.focus();
      load();
    } else {
      generation++;
      error.hidden = true;
      render();
    }
  });
  toggle.setAttribute('aria-controls', panel.id);
  toggle.setAttribute('aria-expanded', 'false');
  panel.append(title, status, error, body, refresh);
  container.append(toggle, panel);

  let generation = 0, openRevision = 0, recheckOpening = false;
  function editing(value) {
    panel.toggleAttribute('data-editing', value);
  }
  function render(...children) {
    editing(false);
    body.replaceChildren(...children);
    refresh.hidden = false;
    refreshValues();
  }
  function report(message, target = error) {
    bindText(error, () => t(message));
    error.hidden = false;
    target.focus();
  }
  function lock(busy, writing = false) {
    panel.toggleAttribute('data-writing', busy && writing);
    toggle.disabled = busy && writing;
    body.disabled = refresh.disabled = busy;
    panel.setAttribute('aria-busy', String(busy));
  }
  async function send(input, done, message = '') {
    if (body.disabled && !panel.hidden) return;
    const current = ++generation;
    const visible = () => current === generation && panel.isConnected && !panel.hidden;
    const here = panel.contains(document.activeElement);
    error.hidden = true;
    lock(true, input.op !== 'load' && input.op !== 'preview');
    bindText(status, () => t('Checking poll…'));
    try {
      const response = await request(input);
      // A successful write belongs to the trip even if its original panel
      // was replaced. Only the panel updates depend on its visibility.
      if (input.op === 'apply') {
        openRevision = response.revision;
        await applied?.(response.revision, panel);
      }
      if (!visible()) return;
      if (input.op === 'load' && response.tripRevision) openRevision = response.tripRevision;
      lock(false);
      bindText(status, () => t(message));
      done(response);
      if (here && (document.activeElement === document.body || !document.activeElement?.isConnected)) title.focus();
    } catch (cause) {
      if (!visible()) {
        if (input.op === 'apply') applyFailed?.();
        return;
      }
      lock(false);
      bindText(status, () => '');
      if ([401, 403].includes(cause.status)) {
        render();
        report('Poll access ended. Reopen the trip.');
      } else if ((cause.status === 409 && input.replaceInvalid)
          || (cause.status === 422 && input.op === 'load' && recheckOpening)) {
        report('The poll or trip changed. Copy your options before reopening the trip.');
      } else if (cause.status === 409 && input.op === 'open') {
        recheckOpening = true;
        report('Your options are still here. Try opening again to check the latest revision, or cancel to see the current poll.');
      } else if (cause.status === 409) {
        render();
        report(applied && (input.op === 'preview' || input.op === 'apply')
          ? 'The poll or trip changed. Reopen the trip and review the outcome again.'
          : 'The poll or trip changed. Refresh the poll or reopen the trip.');
      } else if (cause.status === 422 && input.op === 'load') {
        render();
        if (owner) body.append(button('Replace unreadable poll', () => create(null, true)));
        report(owner ? 'This poll cannot be read. You can replace it or try refreshing.'
          : 'This poll cannot be read. Ask the owner to replace it.');
      } else if (cause.status === 422) {
        report(input.op === 'open' ? 'Use distinct public options without contact or booking details.'
          : 'Check the selected option or day. Refresh the poll before trying again.');
      } else {
        report('No confirmation. Retry the same action or refresh the poll to check the result.');
      }
    }
  }
  function load() {
    recheckOpening = false;
    lock(false);
    void send({ op: 'load' }, show);
  }

  function create(previous, replacing = false) {
    error.hidden = true;
    bindText(status, () => '');
    recheckOpening = false;
    const topic = select('Poll topic', [...topics].map(([value, key]) => [value, () => t(key)]));
    const options = node('div');
    const fields = [];
    function add() {
      const number = fields.length + 1;
      const wrapper = node('label', () => t('Option {0}', number));
      const field = node('input');
      field.type = 'text';
      field.maxLength = 80;
      field.autocomplete = 'off';
      wrapper.append(field);
      options.append(wrapper);
      fields.push(field);
      more.hidden = fields.length === 8;
      if (number > 2) field.focus();
    }
    const more = button('Add option', add);
    add();
    add();
    const share = choice('checkbox', node('span', 'These choices are safe to share with everyone on this trip.'));
    const replace = replacing && choice('checkbox', node('span',
      'I understand that replacing this unreadable poll deletes its votes and results.'));
    const key = crypto.randomUUID();
    let opening;
    const open = button('Open poll', () => {
      const labels = fields.map(field => field.value.trim()).filter(Boolean);
      if (labels.length < 2) return report('Enter at least two options.', fields.find(field => !field.value.trim()));
      if (!share.input.checked) return report('Confirm that everyone can see these choices.', share.input);
      if (replace && !replace.input.checked) return report('Confirm that the unreadable poll can be deleted.', replace.input);
      const publish = () => {
        // The server identifies an opening by the entire request. After
        // an unknown result retry it exactly, even if a watch has advanced.
        // Only a verified conflict or different choices need a new revision.
        const kind = topic.menu.value;
        if (!opening || recheckOpening || opening.kind !== kind || opening.labels.length !== labels.length
            || labels.some((label, index) => label !== opening.labels[index])) {
          opening = { op: 'open', previous: previous?.id ?? null, key, kind, ...(replacing && { replaceInvalid: true }),
            expectedRevision: Math.max(trip().revision, openRevision), labels, confirmed: true };
        }
        recheckOpening = false;
        void send(opening, show, 'Poll opened.');
      };
      if (!recheckOpening) return publish();
      // Only retry against the decision the owner actually saw. Never
      // replace a different poll that another session has since closed.
      void send({ op: 'load' }, ({ poll }) => {
        if (poll?.id !== previous?.id || poll?.status === 'open') {
          return report('Another poll has replaced this one. Copy your options before cancelling to see it.');
        }
        publish();
      });
    }, true);
    const changed = () => editing(topic.menu.selectedIndex !== 0 || share.input.checked
      || (replace && replace.input.checked) || fields.some(field => field.value !== ''));
    share.input.onchange = changed;
    if (replace) replace.input.onchange = changed;
    options.oninput = topic.menu.onchange = () => {
      share.input.checked = false;
      if (replace) replace.input.checked = false;
      changed();
    };
    render(node('p', 'Enter two to eight public names. Keep private prices, contacts, links and booking details out.'),
      ...(previous ? [node('p', 'Opening another poll replaces these results. It does not undo an applied decision.', 'notice')] : []),
      topic.wrapper, options, more, share.wrapper, ...(replace ? [replace.wrapper] : []), open, button('Cancel', () => load()));
    refresh.hidden = true;
    fields[0].focus();
  }

  function review(poll, dayId) {
    const target = { id: poll.id, expectedRevision: trip().revision, dayId };
    void send({ op: 'preview', ...target }, preview => {
      const cancel = button('Cancel', () => show({ poll }));
      if (preview.existing) {
        render(node('p', 'This destination is already in the trip.'), cancel);
        return;
      }
      const effect = () => preview.kind === 'destination'
        ? t('Add {0} to the trip destinations?', preview.label)
        : t('Add {0} as a flexible stop at the end of day {1}?', preview.label, preview.day);
      const input = { op: 'apply', ...target, review: preview.review, key: crypto.randomUUID(), confirmed: true };
      const confirm = button('Apply to trip', () => {
        void send(input, result => {
          show({ poll: { ...poll, status: 'applied', appliedRevision: result.revision } });
        });
      }, true);
      render(node('h3', 'Review outcome'), node('p', effect),
        node('p', 'This saves a new trip revision. It will not book anything or record a payment.'), cancel, confirm);
      editing(true);
      if (panel.contains(document.activeElement) || document.activeElement === document.body) cancel.focus();
    });
  }

  function show({ poll }) {
    render();
    if (!poll) {
      body.append(node('p', 'No group poll yet.'));
    } else {
      const { id, kind, labels, counts, leaders, mine, version } = poll;
      const open = poll.status === 'open';
      const total = counts.reduce((sum, n) => sum + n, 0);
      body.append(node('h3', () => t(topics.get(kind)) + ' · ' + t(open ? 'Voting open' : 'Voting closed')),
        node('p', () => t('Total votes · {0}', total)));
      if (!total) body.append(node('p', 'No votes yet.'));
      else if (leaders.length > 1) body.append(node('p', () => t('Tie · {0}', leaders.map(i => labels[i]).join(', '))));
      else body.append(node('p', () => t(open ? 'Leading · {0}' : 'Winner · {0}', labels[leaders[0]])));
      const options = node('div');
      if (open) {
        options.setAttribute('role', 'radiogroup');
        options.setAttribute('aria-labelledby', title.id);
      }
      const radios = [];
      for (const [index, label] of labels.entries()) {
        const text = node('span');
        text.textContent = label;
        const row = node('div', null, 'poll-row');
        if (open) {
          const { wrapper, input } = choice('radio', text);
          input.name = 'poll-choice';
          input.checked = mine === index;
          input.onchange = () => editing(index !== mine);
          radios.push(input);
          row.append(wrapper);
        } else row.append(text);
        const count = node('small', () => t('Votes · {0}', counts[index]));
        count.id = 'poll-count-' + index;
        if (open) radios[index].setAttribute('aria-describedby', count.id);
        row.append(count);
        options.append(row);
      }
      body.append(options);
      if (open) {
        if (mine !== null) body.append(node('p', () => t('Your vote · {0}', labels[mine])));
        body.append(node('p', 'One vote per member. You can change it until the owner closes the poll. Refresh to see other votes.'),
          button(mine === null ? 'Save vote' : 'Change vote', () => {
            const selected = radios.findIndex(radio => radio.checked);
            if (selected < 0) return report('Choose an option before voting.', radios[0]);
            void send({ op: 'vote', id, choice: selected, version }, show, 'Vote saved.');
          }, true));
        if (owner) {
          body.append(node('p', 'Closing freezes the votes of current members. It does not change the trip.'),
            button('Close poll', () => void send({ op: 'close', id }, show, 'Voting closed.')));
        }
      } else if (poll.status === 'applied') {
        bindText(status, () => t('Applied in revision {0}.', poll.appliedRevision));
      } else if (leaders.length !== 1) {
        body.append(node('p', 'No winner. The owner can open another poll.'));
      } else if (owner) {
        const { days } = trip();
        let picker;
        if (kind !== 'destination' && days.length) {
          picker = select('Add to day', days.map(day => [day.dayId, () =>
            t('Day {0}', day.offset + 1) + (day.date ? ' · ' + calendarDate(day.date) : '')]));
          picker.menu.onchange = () => editing(picker.menu.selectedIndex !== 0);
          body.append(picker.wrapper);
        }
        body.append(button('Review outcome', () => review(poll, picker?.menu.value ?? null), true));
      }
    }
    if (owner && poll?.status !== 'open') body.append(button('New poll', () => create(poll)));
    refreshValues();
  }
}
