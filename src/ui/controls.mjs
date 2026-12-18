// DOM helpers keep labels, file contents and user data out of HTML strings.
export function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}

export function button(label, action, style = 'secondary') {
  const node = el('button', label, style);
  node.type = 'button';
  node.setAttribute('aria-label', label);
  node.onclick = action;
  return node;
}

export function field(label, name, value = '', options = {}) {
  const wrapper = el('label', label);
  const input = el('input');
  Object.assign(input, { name, value }, options);
  wrapper.append(input);
  return wrapper;
}

export function select(label, name, options, value) {
  const wrapper = el('label', label);
  const input = el('select');
  input.name = name;
  for (const [key, text] of options) input.add(new Option(text, key));
  if (value != null) input.value = value;
  wrapper.append(input);
  return wrapper;
}

export function editor(title, submitLabel, fields, save, watch) {
  const opener = document.activeElement;
  const section = opener?.closest('#workspace .panel')?.getAttribute('aria-labelledby');
  const dialog = el('dialog');
  const heading = el('h2', title);
  dialog.setAttribute('aria-label', title);
  const form = el('form');
  const grid = el('div', null, 'fields');
  grid.append(...fields);
  const error = el('p', null, 'error');
  error.role = 'alert';
  error.tabIndex = -1;
  error.hidden = true;
  const actions = el('div', null, 'actions');
  const submit = el('button', submitLabel);
  submit.type = 'submit';
  let finished = false;
  function close() {
    finished = true;
    draft?.clear();
    dialog.close();
  }
  actions.append(button('Cancel', close), submit);
  form.append(heading, grid, error, actions);
  dialog.append(form);
  const cancel = actions.querySelector('button[type=button]');
  let retainDraft = false;
  function lockCancel(locked) {
    cancel.disabled = locked;
    if (locked) dialog.setAttribute('closedby', 'none');
    else dialog.removeAttribute('closedby');
  }
  const draft = watch?.(form, retain => {
    retainDraft = retain;
    lockCancel(submit.disabled || retainDraft);
  });
  // A second dismissal request may bypass the cancel event entirely.
  dialog.addEventListener('keydown', event => {
    if (cancel.disabled && event.key === 'Escape') event.preventDefault();
  });
  dialog.oncancel = event => {
    if (cancel.disabled) event.preventDefault();
    else draft?.clear();
  };
  dialog.addEventListener('close', event => {
    // Older engines may dismiss a modal with a system back gesture.
    // Preserve the pending form and its original payment identity.
    if (draft && !finished && cancel.disabled && dialog.isConnected) {
      // Keep editor cleanup listeners attached until the real close.
      event.stopImmediatePropagation();
      if (!dialog.open) dialog.showModal();
    }
  }, true);
  dialog.onclose = () => {
    dialog.remove();
    if (document.querySelector('dialog[open]') || document.activeElement !== document.body) return;
    // Saving rebuilds the workspace. Give keyboard users a meaningful position
    // even if the browser can no longer restore the original button.
    const target = opener?.isConnected && opener !== document.body ? opener
      : (section && document.getElementById(section)) || document.querySelector('main h1');
    target?.focus({ preventScroll: true });
  };
  form.onsubmit = async event => {
    event.preventDefault();
    if (submit.disabled || submit.hidden) return;
    submit.disabled = true;
    lockCancel(true);
    error.hidden = true;
    form.setAttribute('aria-busy', 'true');
    try {
      const data = Object.fromEntries(new FormData(form));
      if (draft) {
        grid.inert = true;
        await draft.flush();
      }
      await save(data);
      close();
    } catch (cause) {
      // A foreground conflict can close a nested confirmation and replace
      // this form with its review. Keep focus on that review.
      if (submit.hidden || !dialog.open) return;
      error.textContent = cause.message || 'Could not save. Please try again.';
      form.removeAttribute('aria-busy');
      error.hidden = false;
      error.focus({ preventScroll: true });
      error.scrollIntoView({ block: 'nearest' });
      // Keep Save, Cancel and Escape locked until the cloud editor checks
      // whether the payment committed. Closing early would erase its ID.
      await draft?.failed?.(cause);
    } finally {
      form.removeAttribute('aria-busy');
      if (draft) {
        draft.settled();
        grid.inert = false;
      }
      submit.disabled = false;
      lockCancel(retainDraft);
    }
  };
  document.body.append(dialog);
  dialog.showModal();
  return form;
}

export function decimal(minor, currency) {
  if (minor == null) return '';
  if (minor < 0) return '-' + decimal(-minor, currency);
  const digits = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits;
  const amount = String(minor).padStart(digits + 1, '0');
  return digits ? amount.slice(0, -digits) + '.' + amount.slice(-digits) : amount;
}

export function money(minor, currency) {
  return new Intl.NumberFormat('en', { style: 'currency', currency, currencyDisplay: 'code' })
    .format(decimal(minor, currency));
}
