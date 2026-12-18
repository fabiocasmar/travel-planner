import { bindText, decimalInput, feedback, t, watchValues } from '../i18n/language.mjs';

// A language change rebuilds the controls for the same in-memory trip.
// Keep each alert and pending operation attached to the latest controls.
// Reloads and saved revisions receive separate trip objects.
const alerts = new WeakMap();
export function tripAlert(trip, key, tag = 'p') {
  if (!alerts.has(trip)) alerts.set(trip, new Map());
  const nodes = alerts.get(trip);
  if (!nodes.has(key)) {
    const node = el(tag, null, 'error');
    node.role = 'alert';
    node.hidden = true;
    nodes.set(key, { node });
  }
  const entry = nodes.get(key);
  const { node } = entry;
  let update;
  return {
    node,
    bindPending(render) {
      update = render;
      if (entry.pending) {
        entry.pending.update = render;
        render(true, entry.pending.value);
      }
    },
    async run(work, value) {
      if (entry.pending) return;
      entry.pending = { update, value };
      node.hidden = true;
      try {
        update?.(true, value);
        return await work();
      } finally {
        const latest = entry.pending.update;
        delete entry.pending;
        latest?.(false);
      }
    },
    show(read) {
      bindText(node, read);
      node.hidden = false;
    },
  };
}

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
  node.onclick = event => {
    // Touch and WebKit clicks can open a modal without focusing its opener.
    if (document.activeElement !== node) node.focus({ preventScroll: true });
    return action.call(node, event);
  };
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

let descriptionId = 0;

function returnFocus(opener, section) {
  // An externally dismissed dialog may still be saving. Its opener
  // can remain mounted but disabled until that particular write settles.
  const available = node => node?.isConnected && node !== document.body && node.getClientRects().length
    && !node.matches(':disabled, [aria-disabled=true]') && !node.closest('[inert]');
  if (available(opener)) return opener;
  // A successful edit rebuilds the active day. Use the same record and
  // action, never an array index or a possibly repeated, user-entered name.
  const key = opener?.getAttribute('aria-describedby');
  const label = opener?.getAttribute('aria-label');
  if (key && label) {
    const control = [...document.querySelectorAll('#workspace button[aria-describedby]')].find(item =>
      item.getAttribute('aria-describedby') === key && item.getAttribute('aria-label') === label && available(item));
    if (control) return control;
  }
  const replacement = opener?.id ? document.getElementById(opener.id) : null;
  if (available(replacement)) return replacement;
  return (section && document.getElementById(section)) || document.querySelector('main h1');
}

export function editor(title, submitLabel, fields, save, watch, { returnTo, canSubmit, reportFieldError } = {}) {
  const opener = document.activeElement;
  const section = opener?.closest('#workspace .panel')?.getAttribute('aria-labelledby');
  const dialog = el('dialog');
  const heading = el('h2', title);
  dialog.setAttribute('aria-label', title);
  const form = el('form');
  const grid = el('div', null, 'fields');
  grid.append(...fields);
  const description = fields.filter(node => node.tagName === 'P' && !node.hidden);
  if (description.length) {
    dialog.setAttribute('aria-describedby', description.map(node => node.id ||= 'dialog-description-' + ++descriptionId).join(' '));
  }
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
  actions.append(button(t('Cancel'), close), submit);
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
    const target = returnTo?.() ?? returnFocus(opener, section);
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: 'nearest' });
  };
  form.onsubmit = async event => {
    event.preventDefault();
    if (submit.disabled || submit.hidden) return;
    submit.disabled = true;
    lockCancel(true);
    error.hidden = true;
    form.setAttribute('aria-busy', 'true');
    try {
      const data = readFields(form);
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
      form.removeAttribute('aria-busy');
      if (reportFieldError?.(cause)) return;
      error.textContent = feedback(cause.message) || t('Could not save. Please try again.');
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
      submit.disabled = canSubmit ? !canSubmit() : false;
      lockCancel(retainDraft);
    }
  };
  document.body.append(dialog);
  dialog.showModal();
  watchValues(dialog);
  return form;
}

export function readFields(form) {
  const values = Object.fromEntries(new FormData(form));
  for (const input of form.querySelectorAll('input[inputmode=decimal]')) {
    if (!Object.hasOwn(values, input.name)) continue;
    if (input.hasAttribute('data-invalid-decimal')) throw new TypeError(t('Check the decimal separator before saving this value.'));
    values[input.name] = decimalInput(values[input.name]);
  }
  return values;
}

export { money, decimal } from '../i18n/language.mjs';
