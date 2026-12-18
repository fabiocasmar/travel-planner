// English messages double as keys and readable fallbacks. Only translate
// application messages. Pass user text as a parameter or render it directly.
const preference = 'travel-planner:language';
let current = 'en';
let catalog = {};
export const locale = () => current === 'es' ? 'es-ES' : 'en-US';

export function chooseLanguage(language, messages) {
  current = language === 'es' ? 'es' : 'en';
  catalog = messages;
}

export function t(key, ...values) {
  const message = current === 'es' && Object.hasOwn(catalog, key) ? catalog[key] : key;
  return values.length ? message.replace(/\{(\d+)\}/g, (_, index) => values[index]) : message;
}

// Keep custom labels literal even when they happen to match a UI message.
// This module also runs in the shared client without the planner domain.
const transportIds = new Set(['walking', 'vehicle', 'cycling', 'transit', 'subway', 'bus', 'train', 'ferry', 'cable-car']);
export const travelMode = value => transportIds.has(value) ? t(value) : value;

// Recompute only explicitly bound application labels. A language switch
// must keep the live control, its input and any pending request attached.
// Detached panels are not retained, even if a request finishes after exit.
const labels = new WeakMap();
export function bindText(node, read, accessible) {
  const update = () => {
    // Keep ordinary text replacements observable in live regions. Only
    // edit a text node in place when a label also wraps a control or link.
    if (!node.childElementCount) node.textContent = read();
    else {
      const text = [...node.childNodes].find(child => child.nodeType === Node.TEXT_NODE);
      if (text) text.data = read();
      else node.prepend(read());
    }
    if (accessible) node.setAttribute('aria-label', accessible());
  };
  labels.set(node, update);
  node.dataset.liveLabel = '';
  update();
  return node;
}

// Native date and select widgets can clip their value without reporting
// overflow. Show a wrapping copy only when the label needs more width.
// Keep it outside the accessible name and out of submitted form values.
export function watchValues(container) {
  const measure = document.createElement('canvas').getContext('2d');
  if (!measure || typeof ResizeObserver !== 'function') return () => {};
  const resize = new ResizeObserver(entries => {
    for (const { target } of entries) if (container.contains(target)) update(target);
  });
  function update(control) {
    const style = getComputedStyle(control);
    measure.font = style.fontSize + ' ' + style.fontFamily;
    const date = control.type === 'date';
    const value = date ? calendarDate(control.value) : control.selectedOptions[0]?.text;
    const padding = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
    const available = control.clientWidth - padding - parseFloat(style.fontSize) * (date ? 1.5 : .65);
    const needed = value && control.clientWidth && measure.measureText(value).width > available;
    const existing = control.previousElementSibling;
    const note = existing?.classList.contains('full-value') && existing;
    if (!needed) {
      if (note) note.remove();
      return;
    }
    const copy = note || document.createElement('small');
    // Generated text stays outside the wrapping label's DOM text.
    copy.dataset.value = value;
    if (!note) {
      copy.className = 'full-value';
      copy.setAttribute('aria-hidden', 'true');
      control.before(copy);
    }
  }
  function refresh() {
    resize.disconnect();
    if (!container.isConnected || container.matches('dialog:not([open])')) return;
    for (const control of container.querySelectorAll('label > select, label > input[type=date]')) {
      update(control);
      resize.observe(control);
    }
  }
  const changed = event => {
    if (['select-one', 'date'].includes(event.target.type)) queueMicrotask(refresh);
  };
  container.addEventListener('input', changed);
  container.addEventListener('change', changed);
  container.addEventListener('close', () => resize.disconnect());
  refresh();
  return refresh;
}

function constraintMessage(input) {
  const { validity: problem, type, min, max, step } = input;
  const numeric = type === 'number' || type === 'range';
  const bound = value => numeric ? decimalText(value) : calendarDate(value).replace('T', ' ');
  if (problem.badInput) {
    if (numeric) return t('Enter a valid number.');
    if (type === 'time') return t('Enter a valid time.');
    if (type === 'date') return t('Enter a valid date.');
    if (type === 'datetime-local') return t('Enter a valid date and time.');
  }
  if (problem.valueMissing) return type === 'checkbox' ? t('Select this option to continue.') : t('Please complete this field.');
  if (problem.tooShort) return t('Use at least {0} characters.', input.minLength);
  if (problem.tooLong) return t('Use at most {0} characters.', input.maxLength);
  if (problem.patternMismatch) return input.title ? t('Use the required format. {0}', input.title) : t('Use the required format.');
  if (problem.rangeUnderflow) return t('Enter a value of at least {0}.', bound(min));
  if (problem.rangeOverflow) return t('Enter a value of at most {0}.', bound(max));
  if (problem.stepMismatch && numeric) {
    const start = min || input.defaultValue || '0';
    if (Number(step || 1) === 1 && Number.isInteger(Number(start))) return t('Enter a whole number.');
    return t('Use increments of {0} starting at {1}.', bound(step || '1'), bound(start));
  }
  if (problem.typeMismatch && type === 'email') return t('Enter a valid email address.');
  if (problem.typeMismatch && type === 'url') return t('Enter a valid web address.');
}

export function installLanguage(messages, redraw) {
  // Keep detailed native English when the browser matches the UI. Other
  // locales need explicit English prompts too. Only clear our own errors.
  const translated = new WeakSet();
  let serial = 0;
  const errors = new WeakMap();
  function clearPrompt(input) {
    const notice = errors.get(input);
    if (notice) {
      const prior = (input.getAttribute('aria-describedby') ?? '').split(' ').filter(id => id && id !== notice.id);
      if (prior.length) input.setAttribute('aria-describedby', prior.join(' '));
      else input.removeAttribute('aria-describedby');
      input.removeAttribute('aria-invalid');
      notice.remove();
      errors.delete(input);
    }
    if (translated.delete(input)) input.setCustomValidity('');
  }
  document.addEventListener('input', event => clearPrompt(event.target), true);
  function describeInvalid(input) {
    if (!input.validity) return;
    const nativeEnglish = current === 'en' && /^en(?:-|$)/i.test(navigator.language);
    if (!nativeEnglish && !input.validity.customError) {
      const prompt = constraintMessage(input);
      if (prompt) {
        input.setCustomValidity(prompt);
        translated.add(input);
      }
    }
    // Keep the native prompt and provide the same text to assistive
    // technology after it closes. A label's accessible name stays stable.
    if (!input.closest('dialog, .invitations')) return;
    let notice = errors.get(input);
    if (!notice) {
      notice = document.createElement('small');
      notice.id = 'field-error-' + ++serial;
      notice.className = 'field-error';
      const label = input.closest('label');
      // An error outside the wrapping label does not change its name.
      (label || input).after(notice);
      input.setAttribute('aria-describedby', [input.getAttribute('aria-describedby'), notice.id].filter(Boolean).join(' '));
      errors.set(input, notice);
    }
    input.setAttribute('aria-invalid', 'true');
    notice.textContent = input.validationMessage;
  }
  document.addEventListener('invalid', event => describeInvalid(event.target), true);
  const menu = document.createElement('select');
  menu.id = 'language';
  for (const [id, name] of [['en', 'English'], ['es', 'Español']]) {
    const option = new Option(name, id);
    option.lang = id;
    menu.add(option);
  }
  // Bind only the marked shell text before rendering any trip content.
  const bindings = [];
  for (const node of document.querySelectorAll('[data-i18n]')) {
    for (const child of node.childNodes) {
      if (child.nodeType !== Node.TEXT_NODE || !child.data.trim()) continue;
      const key = child.data.trim();
      bindings.push(() => { child.data = current === 'es' ? t(node.dataset.i18n || key) : key; });
    }
    for (const attr of ['aria-label', 'placeholder']) {
      const key = node.getAttribute(attr);
      if (key) bindings.push(() => node.setAttribute(attr, t(key)));
    }
  }
  function apply(value) {
    chooseLanguage(value, messages);
    for (const input of document.querySelectorAll('input, select, textarea')) {
      if (translated.delete(input)) input.setCustomValidity('');
      if (!errors.has(input)) continue;
      // Preserve the existing description and its ID without firing
      // another invalid event or opening a second validation bubble.
      if (input.validity.valid) clearPrompt(input);
      else describeInvalid(input);
    }
    menu.value = document.documentElement.lang = current;
    menu.setAttribute('aria-label', t('Language'));
    for (const translate of bindings) translate();
    for (const node of document.querySelectorAll('[data-live-label]')) labels.get(node)?.();
  }
  let stored;
  try { stored = localStorage.getItem(preference); } catch { /* Storage can be disabled. */ }
  apply(stored);
  menu.onchange = () => {
    apply(menu.value);
    try { localStorage.setItem(preference, current); } catch { /* Keep the in-page choice. */ }
    redraw();
  };
  (document.querySelector('header .wrap') ?? document.querySelector('header')).append(menu);
  return menu;
}

// Calendar dates are not instants. Preserve the original day in every zone.
export function calendarDate(value) {
  return current === 'es' && value ? value.replace(/^(\d{4})-(\d{2})-(\d{2})/, '$3/$2/$1') : value;
}

export function dateRange(start, end) {
  const zone = 'UTC';
  return new Intl.DateTimeFormat(locale(), { month: 'short', day: 'numeric', year: 'numeric', timeZone: zone })
    .formatRange(new Date(start), new Date(end));
}

// Normalize form input only. Stored money is always integer minor units,
// exchange rates and imported machine records always use canonical decimals.
export function decimalInput(text) {
  if (current !== 'es') return text;
  if (text.includes('.')) throw new TypeError('Use a comma for decimals and omit grouping separators.');
  return text.replace(',', '.');
}

export function decimalText(canonical) {
  return current === 'es' ? canonical?.replace('.', ',') : canonical;
}

function canonicalAmount(minor, currency) {
  if (minor == null) return '';
  if (minor < 0) return '-' + canonicalAmount(-minor, currency);
  const digits = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits;
  const amount = String(minor).padStart(digits + 1, '0');
  return digits ? amount.slice(0, -digits) + '.' + amount.slice(-digits) : amount;
}

export function decimal(minor, currency) {
  return decimalText(canonicalAmount(minor, currency));
}

export function money(minor, currency) {
  return new Intl.NumberFormat(locale(), { style: 'currency', currency, currencyDisplay: 'code' })
    .format(canonicalAmount(minor, currency));
}

// Domain validation stays independent of browser language. Translate known
// messages at the display boundary, keeping embedded names literal.
export function feedback(message) {
  if (!message || current === 'en' || Object.hasOwn(catalog, message)) return t(message);
  const reminder = /^(Access|Pace|Rest|Packing|Weather comfort) · (.*)$/s.exec(message);
  if (reminder) return t(reminder[1]) + ' · ' + reminder[2];
  const theme = /^Include an? (art|history|food|nature) outing$/.exec(message);
  if (theme) return t('Include a {0} outing', t(theme[1]));
  const insight = /^(Typical estimated walking between confirmed visits was |The most frequent recognized theme among confirmed activities was |Net daily spending on days with recorded costs fell in the range )(.*)\.$/.exec(message);
  if (insight) return t(insight[1]) + t(insight[2]).replaceAll(' to under ', t(' to under ')).replaceAll(' and ', t(' and ')) + '.';
  const amount = /^Enter a nonnegative amount with up to (\d+) decimal places\.$/.exec(message);
  if (amount) return t('Enter a nonnegative amount with up to {0} decimal places.', amount[1]);
  const shorter = /^Shortening would remove activities or expenses on day\(s\) ([\d, ]+)\.(?: Fixed stops include (.*)\.)? Keep these days or move the affected items first\.$/s.exec(message);
  if (shorter) return t('Shortening would remove activities or expenses on day(s) ') + shorter[1] + '.'
    + (shorter[2] ? t(' Fixed stops include ') + shorter[2] + '.' : '') + t(' Keep these days or move the affected items first.');
  const late = /^Late for (.*) by (\d+) min\.$/s.exec(message);
  if (late) return t('Late for ') + late[1] + t(' by ') + late[2] + t(' min.');
  for (const prefix of ['Enter the travel mode and minutes to ', 'Enter a duration for ', 'Check opening hours for ',
    'Confirm accessibility for ', 'This activity overlaps ', 'Late return by ', 'What would you allow for one meal in ',
    'Each lunch uses your estimate in ', 'Add dated rates to compare in ',
    'Planned pace · ', 'Estimated travel time · ']) {
    if (message.startsWith(prefix)) return t(prefix) + message.slice(prefix.length);
  }
  const different = ' differs from the reference.';
  if (message.endsWith(different)) return t(message.slice(0, -different.length)) + t(different);
  for (const suffix of [' is inaccessible.', ' is fixed.', ' is already complete.', ' closes too early.',
    ' crosses the day boundary.']) {
    if (message.endsWith(suffix)) return message.slice(0, -suffix.length) + t(suffix);
  }
  return message;
}
