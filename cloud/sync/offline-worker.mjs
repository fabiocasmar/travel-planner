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

self.addEventListener('message', event => {
  if (event.data === 'reader-version') event.ports[0]?.postMessage('travel-planner-reader-v2');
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

self.addEventListener('fetch', event => {
  const { request } = event;
  const reader = new URL('./saved.html', self.registration.scope).href;
  const home = new URL('./', self.registration.scope).href;
  const savedScript = new URL('./saved.mjs', self.registration.scope).href;
  if (request.method !== 'GET' || (!assets.has(request.url) && ![reader, savedScript].includes(request.url))) return;
  event.respondWith(fetch(request).catch(async error => {
    if ([home, reader, savedScript].includes(request.url)) {
      const copy = await caches.match(request.url === home ? reader : request.url, { cacheName: 'travel-planner-reader-v2' });
      if (copy) return copy;
    }
    const saved = await caches.match(request.url, { cacheName });
    if (!saved) throw error;
    return saved;
  }));
});
