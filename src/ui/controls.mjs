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

export function editor(title, submitLabel, fields, save) {
  const dialog = el('dialog');
  const heading = el('h2', title);
  dialog.setAttribute('aria-label', title);
  const form = el('form');
  const grid = el('div', null, 'fields');
  grid.append(...fields);
  const error = el('p', null, 'error');
  error.role = 'alert';
  error.hidden = true;
  const actions = el('div', null, 'actions');
  const submit = el('button', submitLabel);
  submit.type = 'submit';
  actions.append(button('Cancel', () => dialog.close()), submit);
  form.append(heading, grid, error, actions);
  dialog.append(form);
  const cancel = actions.querySelector('button[type=button]');
  dialog.oncancel = event => { if (cancel.disabled) event.preventDefault(); };
  dialog.onclose = () => dialog.remove();
  form.onsubmit = async event => {
    event.preventDefault();
    if (submit.disabled) return;
    submit.disabled = cancel.disabled = true;
    try {
      await save(Object.fromEntries(new FormData(form)));
      dialog.close();
    } catch (cause) {
      error.textContent = cause.message || 'Could not save. Please try again.';
      error.hidden = false;
      error.scrollIntoView({ block: 'nearest' });
    } finally {
      submit.disabled = cancel.disabled = false;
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
