import { compareFields, locateDraft, unsavedInput } from '../domain/owner-conflicts.mjs';
import { request, signInAgain } from '../storage/cloud.mjs';
import { button, el } from './controls.mjs';
import { tripFields } from './trips.mjs';
import { activityFields } from './visits.mjs';
import { expenseFields } from './ledger.mjs';

// Scope this to the three owner forms. Never retain confirmations, unnamed
// profile choices, read-only values, hidden inputs, files or credentials.
export function snapshot(form) {
  const fields = [];
  for (const input of form.elements) {
    if (!input.name || input.name === 'confirmed' || input.readOnly || input.disabled
        || !['text', 'date', 'time', 'number', 'checkbox', 'textarea', 'select-one'].includes(input.type)) continue;
    const label = input.closest('label');
    const title = label.querySelector('span')?.textContent ?? label.firstChild.textContent;
    const value = input.type === 'checkbox' ? input.checked : input.value;
    fields.push({ name: input.name, label: title, value, choice: input.selectedOptions?.[0]?.text });
  }
  return fields;
}

export function restore(form, fields) {
  // Rebuild dependent controls (e.g. Split) first. Reapply the saved values
  // after defaults such as the deposit's planned item have been calculated.
  for (const notify of [true, false]) {
    for (const { name, value } of fields) {
      const input = form.elements.namedItem(name);
      if (!input || input.readOnly || input.disabled || name === 'confirmed') continue;
      if (input.type === 'checkbox') input.checked = value;
      else input.value = value;
      if (notify && input.type === 'select-one') input.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }
}

function currentForm(trip, draft, { day, item }) {
  // Use the actual field builders, including dynamic selects and constraints.
  // A detached form has no save action, draft listeners or persisted state.
  const form = el('form');
  form.append(...(draft.kind === 'trip' ? tripFields(trip, draft.idea)
    : draft.kind === 'activity' ? activityFields(trip, item) : expenseFields(trip, day, item)));
  return form;
}

function value(field) {
  if (!field) return 'Unavailable';
  if (typeof field.value === 'boolean') return field.value ? 'Yes' : 'No';
  return field.choice ?? (field.value || 'Empty');
}

function changes(section, draft, latest, { blocked, confirmInsert }, retry) {
  // A missing record has no server snapshot. Compare against the
  // original form to isolate local edits, without presenting it as live.
  const review = compareFields(draft.base, draft.fields, latest ?? draft.base);
  const selected = new Set(), choices = new Map();
  const table = el('table');
  table.setAttribute('aria-label', 'Review changes');
  const heading = table.createTHead().insertRow();
  heading.append(el('th', 'Your draft'), el('th', 'Saved trip'));
  for (const { mine, saved, before, conflict, decision } of review.rows) {
    const group = table.createTBody();
    const label = (mine ?? saved ?? before).label;
    const title = el('th', label);
    title.colSpan = 2;
    title.scope = 'rowgroup';
    if (before) title.append(el('small', 'Originally · ' + value(before)));
    group.insertRow().append(title);
    group.insertRow().append(el('td', value(mine)), el('td', value(latest ? saved : undefined)));
    if (!blocked && conflict) {
      if (!choices.has(decision.key)) choices.set(decision.key, []);
      choices.get(decision.key).push(label);
    }
  }
  if (review.rows.some(row => row.mine?.addedShare)) {
    section.append(el('p', 'New travelers have no share in your draft. Review their shares before saving.', 'notice'));
  }
  if (review.rows.length) section.append(table);
  if (blocked) return section.append(el('p', blocked));
  let consent;
  const apply = button('Reapply reviewed changes', () => retry(review, new Set(selected), consent), '');
  function update() {
    apply.disabled = (confirmInsert && !consent.checked) || !review.patch(selected).length;
  }
  if (confirmInsert) {
    const control = el('label', null, 'choice');
    consent = el('input');
    consent.type = 'checkbox';
    consent.onchange = update;
    control.append(consent, el('span', 'Add this activity again'));
    section.append(el('p', 'This activity may have been saved and then removed. Check before adding it again.', 'notice'), control);
  }
  if (choices.size) {
    section.append(el('p', 'Both versions changed. Keep saved values unless you select your own. Linked fields change together.'));
    for (const [key, labels] of choices) {
      const control = el('label', null, 'choice');
      const input = el('input');
      input.type = 'checkbox';
      input.onchange = () => {
        if (input.checked) selected.add(key);
        else selected.delete(key);
        update();
      };
      control.append(input, el('span', 'Use mine for ' + labels.join(' · ')));
      section.append(control);
    }
  }
  update();
  if (confirmInsert || choices.size || !apply.disabled) {
    section.append(el('p', 'Reopen the form with your changes. Check it before saving.'), apply);
  } else section.append(el('p', 'No remaining changes to reapply.'));
}

let view, editor, banner, restricted, activeRead, sequence = 0;

// Secondary dialogs do not create encrypted drafts. Remember only the
// starting text of edited controls, in memory, until the control goes away.
// Never use a saved field label, selected record or file in a manual copy.
const originalText = new WeakMap();
document.addEventListener('beforeinput', ({ target }) => {
  if (target.closest('dialog[open]') && ['text', 'textarea', 'number'].includes(target.type)
      && !target.readOnly && !target.disabled && !originalText.has(target)) originalText.set(target, target.value);
}, true);

function expiredDialog(dialog, message) {
  const edits = [];
  for (const input of dialog.querySelectorAll('input,textarea')) {
    if (!originalText.has(input) || input.readOnly || input.disabled) continue;
    const value = unsavedInput({ base: [{ name: 'note', value: originalText.get(input) }],
      fields: [{ name: 'note', label: String(edits.length + 1), value: input.value }] });
    if (value) edits.push(value);
  }
  restrictView(null, dialog);
  dialog.setAttribute('aria-label', 'Unsaved changes');
  const title = el('h2', message);
  title.role = 'alert';
  title.tabIndex = -1;
  dialog.replaceChildren(title);
  if (edits.length) {
    const label = el('label', 'Your unsaved input');
    label.append(Object.assign(el('textarea'), { readOnly: true, value: edits.join('\n'), rows: 5 }));
    dialog.append(el('p', 'Select and copy your edits before leaving. Saved details are hidden.'), label);
  }
  const signIn = button('Sign in again', signInAgain);
  const access = restricted;
  access.replaceChildren();
  dialog.append(signIn);
  dialog.addEventListener('close', () => {
    access.append(signIn);
    signIn.focus();
  }, { once: true });
  title.focus();
}

function restrictView(subject, current = subject?.form?.closest('dialog')) {
  // Dialogs occupy the browser's top layer outside the restricted workspace.
  // Retain only the watched form that provides the redacted manual copy.
  for (const dialog of document.querySelectorAll('dialog[open]')) {
    if (dialog !== current) dialog.close();
  }
  if (!restricted) {
    const main = document.querySelector('main');
    main.classList.add('access-restricted');
    restricted = el('div', null, 'access-notice');
    // An unverified insert needs this action inside its locked dialog.
    if (!view.expired && (!subject?.form || !subject.read().unconfirmed)) {
      restricted.append(button('Reopen planner', () => location.reload()));
    }
    main.append(restricted);
  }
  if (subject?.form) subject.setTitle('Unsaved changes');
  else if (subject) subject.section.parentElement.classList.add('restricted-draft');
}

function releaseView() {
  if (!restricted) return;
  editor?.setTitle?.();
  document.querySelector('main .restricted-draft')?.classList.remove('restricted-draft');
  restricted.remove();
  restricted = null;
  document.querySelector('main').classList.remove('access-restricted');
}

function attach(subject) {
  editor?.dismiss?.();
  editor = subject;
  sequence++;
  if (subject.form) {
    const dialog = subject.form.closest('dialog');
    const original = dialog.getAttribute('aria-label');
    subject.setTitle = (title = original) => {
      dialog.setAttribute('aria-label', title);
      subject.form.querySelector('h2').textContent = title;
    };
    dialog.addEventListener('close', () => {
      if (editor === subject) editor = null;
    });
  }
}

function reset(context) {
  if (context) releaseView();
  sequence++;
  banner?.remove();
  activeRead = undefined;
  banner = editor = null;
  view = context?.trip ? { ...context, revision: context.trip.revision } : null;
}

function tripBanner() {
  banner ??= el('section', null, 'panel owner-conflict');
  if (!banner.isConnected) document.getElementById('page-heading').after(banner);
  return banner;
}

// A passive read can change what the action does while the reader is using
// it. Keep the same button and live region through failures and recovery.
function notice(message, reload) {
  const section = tripBanner();
  const label = reload ? 'Reload trip' : 'Check again';
  let title = section.querySelector('[role=status]');
  if (!title) {
    title = el('h3');
    title.role = 'status';
    section.replaceChildren(title, button(label, () => check({ reload: section.hasAttribute('data-reload') })));
  } else {
    if (section.hasAttribute('data-reload') === reload) return;
    const action = section.querySelector('button');
    action.textContent = label;
    action.setAttribute('aria-label', label);
  }
  section.toggleAttribute('data-reload', reload);
  title.textContent = message;
}

function render(subject, message) {
  const section = subject?.section ?? tripBanner();
  if (subject?.form) {
    const grid = subject.form.querySelector('.fields');
    grid.before(section);
    grid.hidden = subject.form.querySelector('button[type=submit]').hidden = true;
  }
  section.classList.add('owner-conflict');
  const title = el('h3', message);
  title.tabIndex = -1;
  section.replaceChildren(title);
  title.focus();
  return section;
}

function offerSignIn(subject, section) {
  // Keep one sign-in action available after a stored copy expires or
  // the owner cancels the editor, including after a previous denial.
  const access = restricted;
  const signIn = button('Sign in again', signInAgain);
  access.replaceChildren();
  if (!subject.form) return access.append(signIn);
  section.append(signIn);
  subject.form.closest('dialog').addEventListener('close', () => {
    access.append(signIn);
    signIn.focus();
  }, { once: true });
}

function checkFailed(subject, message, { offline = false, expired = false, passive = false } = {}) {
  if (!subject && offline && passive) return notice(message, false);
  if (offline && passive && subject?.form && subject.reviewed == null && !restricted) {
    // A background connection failure must not disturb the active
    // selection or the revision-guarded Save action. Preserve existing
    // explicit retry and payment confirmation controls.
    if (!subject.section.isConnected) {
      const status = el('p', message);
      status.role = 'status';
      subject.section.classList.add('owner-conflict');
      subject.section.replaceChildren(status, button('Check again', () => check()));
      subject.form.querySelector('.fields').before(subject.section);
    }
    return;
  }
  if (offline && passive && subject?.reviewed != null) {
    // A connection failure says nothing about the revision under review.
    // Preserve the choices and still recheck the revision before reapply.
    if (!subject.section.querySelector('[role=status]')) {
      const status = el('p', message);
      status.role = 'status';
      subject.section.append(status);
    }
    return;
  }
  if (!offline) restrictView(subject);
  const section = render(subject, message);
  if (subject) {
    subject.reviewed = null;
    if (restricted) {
      // Failed offline retries cannot disclose a form hidden by a prior denial.
      const previousError = subject.form?.querySelector(':scope > .error');
      if (previousError) previousError.hidden = true;
      section.querySelector('h3').role = 'alert';
      const value = unsavedInput(subject.read());
      if (value) {
        const label = el('label', 'Your unsaved input');
        label.append(Object.assign(el('textarea'), { readOnly: true, value, rows: 5 }));
        section.append(el('p', 'Select and copy your edits before leaving. Saved details are hidden.'), label);
      }
    } else if (subject.form) subject.form.querySelector('.fields').hidden = false;
  }
  // Losing connectivity cannot revoke a positive receipt. Denial or
  // expiry must still clear a verified snapshot before the editor closes.
  const unconfirmed = subject?.read().unconfirmed && !(offline && !restricted && subject.confirmed?.());
  if (unconfirmed) {
    subject.checked?.();
    section.append(el('p', 'The save may have completed. Check the trip before entering it again. Reopening may lose unsaved changes.'));
  }
  if (expired) return offerSignIn(subject, section);
  section.append(button('Check again', () => check()));
  if (subject?.form && unconfirmed) section.append(button('Reopen planner', () => location.reload()));
}

function review(subject, trip) {
  if (subject.reviewed === trip.revision) {
    subject.section.querySelector('[role=status]')?.remove();
    return;
  }
  subject.reviewed = trip.revision;
  const draft = subject.read();
  const target = locateDraft(draft, trip);
  const fields = target.blocked && !target.item ? null : snapshot(currentForm(trip, draft, target));
  const section = render(subject, 'Trip changed · revision ' + draft.revision + ' → ' + trip.revision);
  changes(section, draft, fields, target, (plan, selected, consent) =>
    check({ revision: trip.revision, plan, selected, consent }));
  section.append(button('Discard draft and reload', () => check({ discard: true }), 'quiet danger'));
}

async function check({ reload, discard, revision, plan, selected, consent, denied, passive = false, dateReview } = {}) {
  if (editor && !editor.form && !editor.section.isConnected) editor = null;
  const subject = editor;
  const available = () => dateReview
    ? dateReview.open && !dateReview.querySelector('form[aria-busy]')
    : !subject?.form?.hasAttribute('aria-busy');
  if (!view || view.expired || !available()) return;
  const { trip, display } = view;
  const run = ++sequence;
  const valid = () => run === sequence && subject === editor
    && (!subject || (subject.form ? subject.form.closest('dialog').open : subject.section.isConnected))
    && available();
  if (denied) return checkFailed(subject, 'Access denied. Check your account.');
  let latest;
  activeRead = run;
  try {
    latest = (await request({ action: 'load', tripId: trip.tripId }, { deferSignIn: true })).trip;
  } catch (error) {
    if (error.status === 401 && activeRead === run) {
      // A form may have opened during this read. Protect its edits even
      // when tab storage is unavailable or another draft owns the slot.
      const open = editor?.form ? editor.form.closest('dialog').open : editor?.section.isConnected;
      const dialog = document.querySelector('dialog[open]');
      if (!open && !dialog) return signInAgain();
      view.expired = true;
      banner?.remove();
      const message = 'Session expired. Copy your edits before signing in again.';
      if (dialog && !editor?.form) return expiredDialog(dialog, message);
      return checkFailed(editor, message, { expired: true });
    }
    if (!valid()) return;
    if (passive && dateReview && (error.status === 0 || error.status === 408 || error.status >= 500)) {
      // A failed background read does not invalidate the pending review.
      // Applying the change still requires an unchanged server revision.
      if (!dateReview.querySelector('[data-date-status]')) {
        const status = el('p', 'Could not check the latest trip. Check your connection.');
        status.dataset.dateStatus = '';
        status.role = 'status';
        dateReview.append(status);
      }
      return;
    }
    dateReview?.close();
    return checkFailed(subject, error.status === 403 ? 'Access denied. Check your account.'
      : 'Could not check the latest trip. Check your connection.', { offline: error.status !== 403, passive });
  } finally {
    if (activeRead === run) activeRead = undefined;
  }
  // Never use a cross-trip response or let a late read replace a newer view.
  if (!valid()) return;
  if (latest?.tripId !== trip.tripId || !Number.isSafeInteger(latest.revision) || latest.revision < view.revision) {
    return checkFailed(subject, 'Trip unavailable. Check your access.');
  }
  view.revision = latest.revision;
  releaseView();
  subject?.checked?.(latest);
  if (discard || (reload && !subject?.form)) {
    // Reloading the workspace offers the stored draft against the fresh
    // revision. Only the explicitly destructive action deletes the draft.
    if (discard) subject.discard();
    return display(latest, view.currentDay());
  }
  if (!subject) {
    if (trip.revision === latest.revision) return banner?.remove();
    return notice('Trip changed. Reload to see the latest edits.', true);
  }
  const draft = subject.read();
  if (latest.revision === draft.revision) {
    dateReview?.querySelector('[data-date-status]')?.remove();
    if (subject.form) {
      const restoreFocus = subject.section.contains(document.activeElement);
      subject.section.remove();
      const save = subject.form.querySelector('button[type=submit]');
      subject.form.querySelector('.fields').hidden = save.hidden = false;
      if (restoreFocus) save.focus({ preventScroll: true });
    }
    return;
  }
  // Approval was for the previous revision. Close the pending date review
  // and require a fresh impact check after the owner resolves the conflict.
  dateReview?.close();
  if (!plan || revision !== latest.revision) return review(subject, latest);
  const target = locateDraft(draft, latest);
  if (target.blocked || (target.confirmInsert && !consent?.checked)) return review(subject, latest);
  const form = currentForm(latest, draft, target);
  restore(form, plan.patch(selected));
  const fields = snapshot(form);
  // A removed choice, read-only value or cascading select must not be
  // silently lost when the same field can no longer accept its old value.
  if (!plan.matches(fields, selected)) {
    subject.section.querySelector('.error')?.remove();
    subject.section.append(el('p', 'A selection is no longer available with these changes. Review linked values or reload the trip.', 'error'));
    return;
  }
  subject.reopen(latest, { ...draft, revision: latest.revision, fields, reviewed: true }, target);
}

function foreground() {
  // Focus and visibility can arrive together. Reuse the check for this
  // editor and never supersede an explicit resolution or confirmation.
  // Only an explicit retry may replace a restricted copy. Returning to
  // this tab must preserve its selection while the owner copies edits.
  if (restricted || document.visibilityState !== 'visible' || activeRead === sequence) return;
  const dateReview = editor?.form?.hasAttribute('aria-busy')
    ? document.querySelector('dialog[open][data-date-review]') : null;
  if (!dateReview && editor?.form?.querySelector('button[type=submit]').disabled) return;
  void check({ passive: true, dateReview });
}
window.addEventListener('focus', foreground);
document.addEventListener('visibilitychange', foreground);

export const conflicts = { reset, attach, check };
