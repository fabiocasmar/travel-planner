// Cache only the public shell of this optional page. Responses to /shared/api
// and other requests, including private files, never enter this cache.
const cacheName = 'travel-planner-shared-shell-v1';
const files = ['./', './app.mjs', './style.css', './client.mjs', './start.mjs', './offline.mjs', './offline-ui.mjs', './device-days.mjs',
  './domain/today.mjs', './ui/today.mjs', './i18n/language.mjs', './i18n/shared.mjs', './i18n/domain.mjs'];
const assets = new Set(files.map(name => new URL(name, self.registration.scope).href));

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    await cache.addAll([...assets].map(url => new Request(url, {
      credentials: 'omit', cache: 'no-cache', redirect: 'error',
    })));
    await self.skipWaiting();
  })());
});

self.addEventListener('message', event => {
  if (event.data === 'reader-version') event.ports[0]?.postMessage('travel-planner-reader-v2');
});

self.addEventListener('activate', event => {
  event.waitUntil(self.clients.claim());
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
