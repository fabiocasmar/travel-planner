// Cache only the public shell of this optional page. Responses to /shared/api
// and other requests, including private files, never enter this cache.
// The shared handler supplies the release hash and public file digests.
const prefix = 'travel-planner-shared-shell-';
const cacheName = prefix + shell.version;
const assets = new Map(shell.files.map(([path, integrity]) => [new URL(path, self.registration.scope).href, integrity]));

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const existed = await caches.has(cacheName);
    const cache = await caches.open(cacheName);
    try {
      await cache.addAll([...assets].map(([url, integrity]) => new Request(url, {
        integrity, credentials: 'omit', cache: 'no-cache', redirect: 'error',
      })));
    } catch (error) {
      if (!existed) await caches.delete(cacheName);
      throw error;
    }
    await self.skipWaiting();
  })());
});

const readerCache = 'travel-planner-reader-v2';
const reader = '/shared/saved.html';
const readerPrefix = '/shared/offline-reader/';
const readerScripts = new Set(['saved.mjs', 'offline.mjs', 'client.mjs', 'domain/today.mjs', 'ui/today.mjs',
  'i18n/language.mjs', 'i18n/shared.mjs', 'i18n/domain.mjs']);

self.addEventListener('message', event => {
  if (event.data === 'reader-version') event.ports[0]?.postMessage(readerCache);
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    await self.clients.claim();
    for (const key of await caches.keys()) {
      if (key.startsWith(prefix) && key !== cacheName) await caches.delete(key);
    }
  })());
});

self.addEventListener('message', event => {
  const port = event.ports[0];
  if (event.data !== 'shared-shell-version' || !port) return;
  event.waitUntil((async () => {
    // Missing dependencies make the shell unusable even with a cached
    // home page. A readiness check must never create a missing cache.
    const files = await Promise.all([...assets.keys()].map(url => caches.match(url, { cacheName })));
    port.postMessage(files.every(Boolean) ? shell.version : null);
  })());
});

// The reader can outlive several shell releases. As in the hosted worker,
// reconstruct each response so relative imports stay under the reader
// prefix instead of resolving against the original live module URLs.
async function readerCopy(path) {
  const cached = await caches.match(path, { cacheName: readerCache }).catch(() => null);
  if (!cached) return null;
  const headers = new Headers(cached.headers);
  headers.delete('content-encoding');
  headers.delete('content-length');
  const body = path === reader ? (await cached.text()).replaceAll('"/shared/', '"' + readerPrefix)
    : await cached.arrayBuffer();
  return new Response(body, { headers });
}

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.search) return;
  if (url.pathname.startsWith(readerPrefix)) {
    const file = url.pathname.slice(readerPrefix.length);
    const script = request.destination === 'script' && readerScripts.has(file);
    const style = request.destination === 'style' && file === 'style.css';
    if (!script && !style) return;
    event.respondWith(readerCopy('/shared/' + file).then(copy => copy ?? Response.error()));
    return;
  }
  const navigation = request.mode === 'navigate' && ['/shared/', reader].includes(url.pathname);
  if (!navigation && !assets.has(request.url)) return;
  event.respondWith(fetch(request).catch(async error => {
    if (navigation) {
      const copy = await readerCopy(reader);
      if (copy) return copy;
    }
    const saved = assets.has(request.url) && await caches.match(request.url, { cacheName });
    if (!saved) throw error;
    return saved;
  }));
});
