import { bindText, feedback, locale, t } from '../i18n/language.mjs';
import { button, editor, el, field } from './controls.mjs';

function showTrash(request, home) {
  const time = new Intl.DateTimeFormat(locale(), { dateStyle: 'medium', timeStyle: 'medium' });
  const dialog = el('dialog', null, 'cloud-trash');
  dialog.setAttribute('aria-label', t('Trash'));
  const close = button(t('Close'), () => dialog.close(), 'quiet');
  const header = el('div', null, 'row');
  header.append(el('h2', t('Trash')), close);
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
    error.textContent = feedback(cause.message);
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
      if (cause.code === 'TRASH_GONE') return load(cause);
      report(cause);
    }
  }

  function row({ trashId, title, deletedAt, expiresAt }) {
    const item = el('article');
    const name = el('h3', title);
    name.id = 'deleted-' + trashId;
    const dates = el('small', t('Deleted {0} · Restore until {1}', time.format(deletedAt), time.format(expiresAt)));
    dates.id = 'time-' + trashId;
    const actions = el('div', null, 'actions tools');
    const purge = () => editor(t('Delete forever?'), t('Confirm permanent deletion'), [
      el('p', t('Permanently remove “{0}” and its private settings from Trash? This cannot be undone.', title), 'wide'),
      el('small', dates.textContent, 'wide'),
    ], async () => {
      try {
        await request({ action: 'purgeTrash', trashId, confirmed: true });
      } catch (cause) {
        if (cause.code !== 'TRASH_GONE') throw cause;
        return load(cause);
      }
      await load();
    });
    actions.append(button(t('Restore trip'), () => restore(trashId)), button(t('Delete forever'), purge, 'quiet danger'));
    for (const control of actions.children) control.setAttribute('aria-describedby', name.id + ' ' + dates.id);
    item.append(name, dates, actions);
    return item;
  }

  async function load(gone) {
    list.replaceChildren();
    status.textContent = t('Loading Trash…');
    error.hidden = true;
    try {
      const { entries, limit, retentionDays } = await request({ action: 'trash' });
      if (!dialog.open) return;
      status.textContent = t('{0} of {1} trips. You have {2} days to restore a trip with its private settings. Restored trips are unshared. Expired copies stay stored until cleanup. The hosted service checks daily and when you open My trips or use Trash.', entries.length, limit, retentionDays);
      list.append(...entries.map(row));
      if (!entries.length) list.append(el('p', t('Trash is empty.')));
      if (gone) report(gone);
    } catch (cause) {
      status.textContent = feedback(gone?.message ?? '');
      report(cause);
    }
  }

  document.body.append(dialog);
  dialog.showModal();
  load();
}

export function trashButton(request, home) {
  const label = () => t('Trash');
  const control = button(label(), () => showTrash(request, home), 'quiet');
  control.setAttribute('aria-haspopup', 'dialog');
  return bindText(control, label, label);
}

export function confirmOversizedDeletion(trip, remove) {
  const confirm = field(t('I understand this trip cannot be restored from Trash.'), 'confirmed', 'yes',
    { type: 'checkbox', required: true });
  confirm.className = 'choice wide';
  editor(t('Delete without recovery?'), t('Delete permanently (no recovery)'), [
    el('p', t('Deleting this trip also removes its journal. Trip backups exclude journal entries.'), 'wide'),
    el('p', t('“{0}” is too large for Trash and is still active. Cancel to download a backup first.', trip.title), 'wide'),
    el('p', t('Permanent deletion removes this trip, private settings, shortlist and scenarios. Guest and assistant access ends immediately. This cannot be undone.'), 'wide'),
    confirm,
  ], input => {
    if (!input.confirmed) throw new Error(t('Confirm that this trip cannot be restored.'));
    return remove();
  });
}
