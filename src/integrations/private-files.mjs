import { bindText, locale, t } from '../i18n/language.mjs';
// Optional shared-session panel. The standalone planner never imports this
// module. The session adapter owns identity and trip selection on the server.
import { button, el, field } from '../ui/controls.mjs';

const maxBytes = 256 * 1024;
const label = (tag, read) => bindText(el(tag), read);
const names = new Map([
  ['text/plain', 'private-document.txt'], ['image/png', 'private-image.png'], ['application/json', 'trip-backup.json'],
]);

async function hash(bytes) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest, n => n.toString(16).padStart(2, '0')).join('');
}

function encode(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}

async function verifiedBytes(info, download) {
  if (!names.has(info.mediaType) || info.fileId !== download.fileId || info.mediaType !== download.mediaType
      || info.size !== download.size || info.sha256 !== download.sha256 || info.expiresAt <= Date.now()
      || typeof download.base64 !== 'string' || download.base64.length > 4 * Math.ceil(maxBytes / 3)) {
    throw new Error(t('Invalid download.'));
  }
  const bytes = Uint8Array.from(atob(download.base64), c => c.charCodeAt(0));
  if (!bytes.length || bytes.length > maxBytes || bytes.length !== info.size || await hash(bytes) !== info.sha256) {
    throw new Error(t('Invalid download.'));
  }
  return bytes;
}

export function mountPrivateFiles(container, { enabled = false, client, role } = {}) {
  if (enabled !== true || typeof client?.extension !== 'function' || !['owner', 'editor', 'viewer'].includes(role)) {
    return null;
  }
  const panel = el('section', null, 'panel');
  const status = el('p');
  status.role = 'status';
  const error = el('p', null, 'error');
  error.role = 'alert';
  error.hidden = true;
  const list = el('div');
  const actions = el('div', null, 'actions tools');
  const upload = field(t('Private attachment'), 'privateFile', '', { type: 'file', accept: '.txt,.png' });
  bindText(upload, () => t('Private attachment'));
  const input = upload.querySelector('input');
  const lifetime = field(t('Keep for days'), 'retention', '7', { type: 'number', min: 1, max: 30, required: true });
  bindText(lifetime, () => t('Keep for days'));
  const days = lifetime.querySelector('input');
  let active = true;
  let busy = false;
  const request = body => {
    if (!active) throw new Error(t('Session ended.'));
    return client.extension('privateFiles', body);
  };
  function action(read, operation) {
    return bindText(button('', async () => {
      if (!active || busy) return;
      busy = true;
      panel.setAttribute('aria-busy', 'true');
      error.hidden = true;
      bindText(status, () => '');
      try {
        await operation();
      } catch {
        input.value = '';
        list.replaceChildren();
        bindText(error, () => t('Private file operation unavailable. Check access, file format, integrity and expiry.'));
        error.hidden = false;
      } finally {
        busy = false;
        panel.removeAttribute('aria-busy');
      }
    }), read, read);
  }
  async function download(info) {
    const data = await request({ op: 'download', fileId: info.fileId });
    const bytes = await verifiedBytes(info, data);
    if (!active) return;
    const link = el('a');
    link.href = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
    link.download = names.get(info.mediaType);
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }
  async function refresh() {
    const files = await request({ op: 'list' });
    if (!active) return;
    list.replaceChildren();
    if (!files.length) list.append(label('p', () => t('No active files.')));
    for (const info of files) {
      if (!names.has(info.mediaType)) throw new Error(t('Unknown file.'));
      const item = el('article', null, 'comparison');
      item.append(label('strong', () => names.get(info.mediaType) + ' · ' + info.size + t(' bytes')),
        label('small', () => t('Saved · ') + new Date(info.createdAt).toLocaleString(locale())),
        label('small', () => t('Expires · ') + new Date(info.expiresAt).toLocaleString(locale())));
      const controls = el('div', null, 'actions tools');
      controls.append(action(() => t('Download file'), () => download(info)));
      if (role !== 'viewer') controls.append(action(() => t('Delete file'), async () => {
        if (!confirm(t('Permanently delete this file from shared storage?'))) return;
        await request({ op: 'remove', fileId: info.fileId });
        await refresh();
      }));
      item.append(controls);
      list.append(item);
    }
  }
  const ttl = () => days.valueAsNumber * 86400000;
  panel.append(label('h2', () => t('My private files')),
    label('p', () => t('Only your verified account can retrieve these files while you have trip access. Removing access deletes your uploads. Keep downloaded copies private.')));
  actions.append(action(() => t('List my files'), refresh));
  if (role !== 'viewer') {
    panel.append(label('p', () => t('Upload UTF-8 text or a small, metadata-free RGB or RGBA PNG. Maximum 256 KiB. File names stay on this device.')),
      upload, lifetime);
    actions.append(action(() => t('Save private file'), async () => {
      const file = input.files[0];
      if (!file || !['text/plain', 'image/png'].includes(file.type) || !file.size || file.size > maxBytes || !days.checkValidity()) {
        throw new Error(t('Invalid input.'));
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      const sha256 = await hash(bytes);
      await request({ op: 'upload', file: { mediaType: file.type, sha256, base64: encode(bytes), ttlMs: ttl() } });
      input.value = '';
      await refresh();
      bindText(status, () => t('Private file saved.'));
    }));
  }
  if (role === 'owner') {
    panel.append(label('p', () => t('A recovery copy includes the committed shared plan. It excludes attachments, provider codes, personal settings and unsynced edits. Download it before deleting the trip.')));
    actions.append(action(() => t('Save recovery copy'), async () => {
      if (!days.checkValidity()) return days.reportValidity();
      await request({ op: 'saveRecovery', ttlMs: ttl() });
      await refresh();
      bindText(status, () => t('Recovery copy saved. Use Restore backup in the local planner to open the downloaded file.'));
    }), action(() => t('Purge expired files'), async () => {
      await request({ op: 'purgeExpired' });
      await refresh();
    }));
  }
  panel.append(actions, error, status, list);
  container.append(panel);
  return () => {
    active = false;
    input.value = '';
    list.replaceChildren();
    panel.remove();
  };
}
