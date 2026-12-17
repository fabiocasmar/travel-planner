import { button, editor, el } from './controls.mjs';

const time = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'medium' });

function showTrash(request, home) {
  const dialog = el('dialog', null, 'cloud-trash');
  dialog.setAttribute('aria-label', 'Trash');
  const close = button('Close', () => dialog.close(), 'quiet');
  const header = el('div', null, 'row');
  header.append(el('h2', 'Trash'), close);
  const status = el('p');
  status.role = 'status';
  const list = el('div');
  const error = el('p', null, 'error');
  error.role = 'alert';
  error.tabIndex = -1;
  error.hidden = true;
  dialog.append(header, status, error, list);
  dialog.onclose = () => dialog.remove();
  dialog.oncancel = event => { if (close.disabled) event.preventDefault(); };

  function report(cause) {
    error.textContent = cause.message;
    error.hidden = false;
    error.focus();
  }

  async function restore(trashId) {
    if (close.disabled) return;
    const controls = dialog.querySelectorAll('button');
    for (const control of controls) control.disabled = true;
    error.hidden = true;
    try {
      await request({ action: 'restoreTrash', trashId });
      dialog.close();
      await home();
    } catch (cause) {
      for (const control of controls) control.disabled = false;
      report(cause);
    }
  }

  function row({ trashId, title, deletedAt, expiresAt }) {
    const item = el('article');
    const name = el('h3', title);
    name.id = 'deleted-' + trashId;
    const dates = el('small', 'Deleted ' + time.format(deletedAt) + ' · Expires ' + time.format(expiresAt));
    dates.id = 'time-' + trashId;
    const actions = el('div', null, 'actions tools');
    const purge = () => editor('Delete forever?', 'Confirm permanent deletion', [
      el('p', 'Permanently remove “' + title + '” and its private settings from Trash? This cannot be undone.', 'wide'),
      el('small', dates.textContent, 'wide'),
    ], async () => {
      await request({ action: 'purgeTrash', trashId, confirmed: true });
      await load();
    });
    actions.append(button('Restore trip', () => restore(trashId)), button('Delete forever', purge, 'quiet danger'));
    for (const control of actions.children) control.setAttribute('aria-describedby', name.id + ' ' + dates.id);
    item.append(name, dates, actions);
    return item;
  }

  async function load() {
    list.replaceChildren();
    status.textContent = 'Loading Trash…';
    error.hidden = true;
    try {
      const { entries, limit, retentionDays } = await request({ action: 'trash' });
      if (!dialog.open) return;
      status.textContent = entries.length + ' of ' + limit + ' trips. You have ' + retentionDays
        + ' days to restore a trip with its private settings. Restored trips are unshared.';
      list.append(...entries.map(row));
      if (!entries.length) list.append(el('p', 'Trash is empty.'));
    } catch (cause) {
      status.textContent = '';
      report(cause);
    }
  }

  document.body.append(dialog);
  dialog.showModal();
  load();
}

export function trashButton(request, home) {
  const control = button('Trash', () => showTrash(request, home), 'quiet');
  control.setAttribute('aria-haspopup', 'dialog');
  return control;
}
