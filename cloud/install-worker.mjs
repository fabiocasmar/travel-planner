// Only the generic reader and its fixed dependencies may be retrieved
// from the opt-in cache. No session, API, query or private page falls back.
self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('message', event => {
  if (event.data === 'reader-version') event.ports[0]?.postMessage('travel-planner-reader-v2');
});

// Reload the current navigation, including its fragment. Never read the
// fragment into this document or try to restore a previous signed-in view.
// Only the static fallback document can read the existing interface choice.
// A denied or missing preference leaves the browser-language copy intact.
const script = `try {
  const language = localStorage.getItem('travel-planner:language');
  const root = document.documentElement;
  if ((language === 'es' || language === 'en') && language !== root.lang) {
    root.lang = language;
    for (const label of document.querySelectorAll('[data-alternate]')) {
      label.textContent = label.dataset.alternate;
    }
    document.title = document.querySelector('h1').textContent;
  }
} catch { /* Storage can be unavailable. */ }
const retry = () => location.reload();
document.querySelector('button').addEventListener('click', retry);
addEventListener('online', retry, { once: true });`;
const style = `:root { background: #f8f7f1; color: #173b36; font: 100%/1.5 system-ui, sans-serif; }
body { margin: 0; display: grid; min-height: 100svh; place-items: center; }
main { max-width: 26rem; padding: 1.5rem; overflow-wrap: anywhere; }
strong { color: #12594e; }
h1 { font: 400 2.5rem/1.1 Georgia, serif; margin-block: 1rem; }
button { min-height: 48px; padding: .75rem 1.25rem; border: 0; border-radius: .75rem; background: #12594e; color: white; font: inherit; font-weight: 600; cursor: pointer; }
button:focus-visible { outline: 3px solid #a34314; outline-offset: 4px; }`;

// Pin only the two constant blocks above. The browser test checks each hash.
const policy = [
  "default-src 'none'", "frame-ancestors 'none'", "base-uri 'none'", "form-action 'none'",
  "script-src 'sha256-GJ8R4U9qI3nVPQhiOntX5jcci1DQRJ+CGpV6HWGgYNE='",
  "style-src 'sha256-53u6AjbJEjG++vc3gDI+279SlZbpxwnLrArceJ69aEY='",
].join('; ');

function offline() {
  const spanish = /^es(-|$)/i.test(self.navigator.language);
  const title = ['You are offline', 'Sin conexión'];
  const hint = ['This page will reopen when you reconnect. You can also try again now.',
    'Cuando vuelva la conexión, la página se abrirá de nuevo. También puedes reintentarlo ahora.'];
  const action = ['Try again', 'Reintentar'];
  const primary = spanish ? 1 : 0;
  const copy = pair => ' data-alternate="' + pair[1 - primary] + '">' + pair[primary];
  const html = '<!doctype html><html lang="' + (spanish ? 'es' : 'en') + '"><head><meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width, initial-scale=1"><title>' + title[primary] + '</title>'
    + '<style>' + style + '</style></head><body><main><strong>Travel Planner</strong>'
    + '<h1' + copy(title) + '</h1><p' + copy(hint) + '</p><button type="button"' + copy(action) + '</button></main>'
    + '<script>' + script + '</script></body></html>';
  return new Response(html, { status: 503, headers: {
    'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
    'Content-Security-Policy': policy, 'Referrer-Policy': 'no-referrer',
  } });
}

const reader = '/shared/saved.html';
const prefix = '/shared/offline-reader/';
const modules = new Set(['saved', 'offline', 'client', 'domain/today', 'ui/today', 'i18n/language', 'i18n/shared', 'i18n/domain']
  .map(name => name + '.mjs'));
const lookup = path => caches.match(path, { cacheName: 'travel-planner-reader-v2' }).catch(() => null);

// Keep an offline document and all of its relative imports together.
// A live page must never receive a cached module from a different build.
// Reconstruct the response so the browser resolves imports under prefix.
async function copy(response, document = false) {
  const headers = new Headers(response.headers);
  headers.delete('content-encoding');
  headers.delete('content-length');
  const body = document ? (await response.text()).replaceAll('"/shared/', '"' + prefix) : await response.arrayBuffer();
  return new Response(body, { headers });
}

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.search) return;
  if (request.mode === 'navigate' && ['/', '/planner/', '/shared/', reader].includes(url.pathname)) {
    event.respondWith(fetch(request).catch(async () => {
      const cached = await lookup(reader);
      return cached ? copy(cached, true) : offline();
    }));
    return;
  }
  if (!url.pathname.startsWith(prefix)) return;
  const file = url.pathname.slice(prefix.length);
  const script = request.destination === 'script' && modules.has(file);
  const style = request.destination === 'style' && file === 'style.css';
  if (!script && !style) return;
  event.respondWith(lookup('/shared/' + file).then(cached => cached ? copy(cached) : Response.error()));
});
