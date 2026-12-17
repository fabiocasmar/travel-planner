// The browser retains the worker itself. Do not store requests, responses,
// fragments or user information. Only handle the three navigation shells.
self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET' || request.mode !== 'navigate') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.search || !['/', '/planner/', '/shared/'].includes(url.pathname)) return;
  event.respondWith(fetch(request).catch(() => {
    const spanish = /^es(-|$)/i.test(self.navigator.language);
    const title = spanish ? 'Sin conexión' : 'You are offline';
    const hint = spanish ? 'Vuelve a conectarte y recarga esta página para abrir tu viaje.'
      : 'Reconnect and reload this page to open your trip.';
    const html = '<!doctype html><html lang="' + (spanish ? 'es' : 'en') + '"><head><meta charset="utf-8">'
      + '<meta name="viewport" content="width=device-width, initial-scale=1"><title>' + title + '</title></head>'
      + '<body><main><p>Travel Planner</p><h1>' + title + '</h1><p>' + hint + '</p></main></body></html>';
    return new Response(html, { status: 503, headers: {
      'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    } });
  }));
});
