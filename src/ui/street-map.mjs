// Hosted planner only. The transport sees tile indices and never receives
// a trip, account, activity or directions link.
import { visibleTiles } from '../domain/geography.mjs';
import { t } from '../i18n/language.mjs';
import { button, el } from './controls.mjs';

async function tile(address, signal) {
  const response = await fetch('https://tile.openstreetmap.org/' + address + '.png', {
    signal, credentials: 'omit', mode: 'cors', redirect: 'error', referrerPolicy: 'origin',
  });
  if (!response.ok || response.headers.get('content-type')?.split(';')[0] !== 'image/png') throw new Error();
  const image = await createImageBitmap(await response.blob());
  if (image.width === 256 && image.height === 256) return image;
  image.close();
  throw new Error();
}

export function mountStreets(container, frame, redraw) {
  if (location.protocol !== 'https:' || typeof createImageBitmap !== 'function') return;
  const section = el('div', null, 'street-option');
  const details = el('div');
  const message = el('p');
  message.role = 'status';
  const label = el('label', null, 'choice');
  const allow = el('input');
  allow.type = 'checkbox';
  label.append(allow, el('span', t('Allow street tiles for this map')));
  const load = button(t('Load street map'), () => {
    if (!allow.checked || !container.isConnected || document.hidden || !navigator.onLine) return;
    const follow = details.contains(document.activeElement);
    enabled = true;
    stop.hidden = false;
    link.href = 'https://www.openstreetmap.org/copyright';
    link.hidden = false;
    if (follow) stop.focus({ preventScroll: true });
    details.hidden = true;
    frame.scrollIntoView({ block: 'center' });
    if (follow) stop.scrollIntoView({ block: 'nearest' });
    redraw();
  });
  const stop = button(t('Turn off street map'), () => disable(''));
  const link = el('a', t('© OpenStreetMap contributors'), 'map-credit');
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.hidden = stop.hidden = true;
  frame.append(link);
  details.append(el('strong', t('Optional street detail')),
    el('p', t('OpenStreetMap receives your IP address, the planner site and the areas you view as you pan, zoom or switch days. Your browser may cache tiles. Permission ends when you close this map.')),
    label, load);
  section.append(details, stop, message);
  container.append(section);
  let enabled = false, current, timer, deadline, hasView = false;
  const images = new Map();
  const events = new AbortController();
  function controls() {
    const disabled = !allow.checked || !navigator.onLine || !hasView;
    if (disabled && document.activeElement === load) allow.focus();
    load.disabled = disabled;
  }
  controls();
  allow.onchange = controls;

  function cancel() {
    clearTimeout(timer);
    clearTimeout(deadline);
    current?.abort();
    current = null;
  }

  function disable(notice) {
    cancel();
    for (const image of images.values()) image.close();
    images.clear();
    enabled = false;
    allow.checked = false;
    details.hidden = false;
    // Disconnection and tile errors can arrive while the user is elsewhere.
    if (document.activeElement === stop || document.activeElement === link) allow.focus();
    link.hidden = stop.hidden = true;
    link.removeAttribute('href');
    message.textContent = notice;
    controls();
    redraw();
  }
  const unavailable = () => disable(t('Street map unavailable. Use the local map or schematic.'));
  const offline = () => enabled ? disable(t('Street map disconnected. Use the local map or schematic.')) : controls();
  window.addEventListener('offline', offline, { signal: events.signal });
  window.addEventListener('online', controls, { signal: events.signal });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && enabled) disable('');
  }, { signal: events.signal });

  // Normal browser HTTP caching applies. Retain decoded images only while
  // on screen. Cancel work on pan and wait for gestures to settle.
  async function request(addresses, batch) {
    if (batch !== current || document.hidden || !container.isConnected) return;
    deadline = setTimeout(unavailable, 8000);
    const missing = [...addresses].filter(address => !images.has(address));
    async function worker() {
      while (missing.length && !batch.signal.aborted) {
        const address = missing.shift();
        const image = await tile(address, batch.signal);
        if (batch.signal.aborted || !container.isConnected) {
          image.close();
          return;
        }
        images.set(address, image);
      }
    }
    try {
      await Promise.all([worker(), worker()]);
      if (batch !== current) return;
      clearTimeout(deadline);
      message.textContent = t('Street map active.');
      redraw();
    } catch {
      if (batch === current) unavailable();
    }
  }

  return {
    paint(ctx, view, dragging) {
      hasView = Boolean(view);
      controls();
      if (!enabled) return;
      cancel();
      const tiles = view ? visibleTiles(view) : [];
      const key = row => [row.zoom, row.column, row.row].join('/');
      const addresses = new Set(tiles.map(key));
      for (const [address, image] of images) {
        if (addresses.has(address)) continue;
        image.close();
        images.delete(address);
      }
      for (const row of tiles) {
        const image = images.get(key(row));
        if (image) ctx.drawImage(image, row.x, row.y, row.size, row.size);
      }
      if (!tiles.length) message.textContent = '';
      else if (addresses.size !== images.size) {
        message.textContent = t('Loading street detail…');
        if (!dragging) {
          const batch = current = new AbortController();
          timer = setTimeout(() => request(addresses, batch), 200);
        }
      } else message.textContent = t('Street map active.');
    },
    close() {
      cancel();
      events.abort();
      for (const image of images.values()) image.close();
      images.clear();
    },
  };
}
