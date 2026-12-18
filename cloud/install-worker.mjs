// The browser retains the worker itself. Do not store requests, responses,
// fragments or user information. Only handle the three navigation shells.
self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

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

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET' || request.mode !== 'navigate') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.search || !['/', '/planner/', '/shared/'].includes(url.pathname)) return;
  event.respondWith(fetch(request).catch(offline));
});
