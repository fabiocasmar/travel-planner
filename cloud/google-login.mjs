import { createHash } from 'node:crypto';

const style = `
:root { color-scheme: light; background: #f8f7f1; color: #173b36; font: 16px/1.5 system-ui, sans-serif; }
* { box-sizing: border-box; min-width: 0; }
body { margin: 0; min-height: 100svh; display: grid; place-items: center; padding: clamp(16px, 4vw, 40px); }
main { width: min(100%, 440px); overflow-wrap: anywhere; }
header, .brand, .privacy { display: flex; align-items: center; gap: 7px; }
header { justify-content: space-between; flex-wrap: wrap; padding: 0 2px 18px; }
.brand { font-size: clamp(17px, 4vw, 20px); font-weight: 700; letter-spacing: -.04em; }
.privacy, .note { color: #49665f; font-size: 14px; }
section { background: white; border: 1px solid #dcded5; border-radius: 20px; overflow: hidden; box-shadow: 0 12px 36px #07342c08; }
.landscape { display: block; width: 100%; height: auto; }
.content { padding: clamp(20px, 6vw, 36px); }
h1 { margin: 0; font: 400 clamp(34px, 8vw, 44px)/1.08 Georgia, serif; letter-spacing: -.04em; }
p { margin: 12px 0 0; color: #49665f; text-wrap: pretty; }
button { display: flex; justify-content: center; align-items: center; gap: 12px; width: 100%;
  min-height: 50px; margin-top: 24px; padding: 10px 12px; font: 500 16px/1.3 system-ui, sans-serif;
  color: #1f1f1f; background: #fff; border: 1px solid #747775; border-radius: 10px; cursor: pointer; }
#language {
  appearance: none; cursor: pointer; width: auto; min-height: 44px; padding: 8px 30px 8px 10px;
  color: #12594e; background-color: white;
  background-image: linear-gradient(45deg, transparent 50%, currentColor 50%),
    linear-gradient(135deg, currentColor 50%, transparent 50%);
  background-position: right 15px center, right 10px center;
  background-size: 5px 5px; background-repeat: no-repeat;
}
select { border: 1px solid #acc0b9; border-radius: 10px; min-height: 44px; padding: 8px; color: inherit; font: inherit; background: white; }
button svg { flex-shrink: 0; }
button:hover { background: #f4f8f7; }
button:disabled { color: #49665f; cursor: wait; }
button:focus-visible, select:focus-visible { outline: 3px solid #b85b2e; outline-offset: 3px; }
[role=alert], noscript { color: #872f21; font-size: 15px; }
[role=alert]:empty { margin: 0; }
.note { margin: 18px auto 0; text-align: center; text-wrap: balance; }
`;

// Embed only the public Firebase web configuration. The server checks who
// was invited and which role is still active before creating any session.
export function createGoogleLogin({ apiKey, authDomain, projectId, planner = false }) {
  if (typeof apiKey !== 'string' || !/^[A-Za-z0-9_-]{30,64}$/.test(apiKey)
      || typeof projectId !== 'string' || !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(projectId)
      || authDomain !== projectId + '.firebaseapp.com') {
    throw new TypeError('Configure the Firebase Web app for Google sign-in.');
  }
  const csp = [
    "default-src 'none'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
    "connect-src 'self' https://identitytoolkit.googleapis.com https://securetoken.googleapis.com",
    "script-src 'self' https://apis.google.com", 'frame-src https://' + authDomain,
    "style-src 'sha256-" + createHash('sha256').update(style).digest('base64') + "'",
  ].join('; ');
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title data-i18n>Sign in · Travel Planner</title>
  <style>${style}</style>
</head>
<body>
  <main>
    <header>
      <div class="brand">
        <svg width="32" height="32" viewBox="0 0 40 40" fill="none" aria-hidden="true">
          <rect width="40" height="40" rx="12" fill="#12594e"/>
          <path d="M10 28h13a4 4 0 0 0 0-8h-6a4 4 0 1 1 0-8h12" stroke="#fff" stroke-width="2.4"/>
          <circle cx="10" cy="28" r="3.4" fill="#fff"/><circle cx="29" cy="12" r="3.4" fill="#ffbc6f"/>
        </svg>
        Travel Planner
      </div>
      <span class="privacy" data-i18n>
        <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
          <rect x="3.5" y="8" width="13" height="10" rx="2"/><path d="M6 8V6a4 4 0 1 1 8 0v2m-4 4v2"/>
        </svg>
        Invite only
      </span>
    </header>
    <section aria-labelledby="title">
      <svg class="landscape" viewBox="0 0 440 155" aria-hidden="true">
        <path fill="#ffedcd" d="M0 0h440v155H0z"/>
        <circle fill="#f9a44f" cx="286" cy="64" r="36"/>
        <path fill="#fff8e6" d="M70 45q6-8 23-6 14-23 34 0 24-3 29 6zm242-4q12-8 20-5 13-18 33 0 21-1 23 5z"/>
        <path fill="#a5c5b4" d="M0 92 55 59l48 14 68-45 39 34 26-8 55 32 58-25 91 32v62H0z"/>
        <path fill="#fff7e9" d="m129 56 42-28 29 25-19-6-3 7-11-11-12 11 3-8z"/>
        <path fill="#578f86" d="M0 98V41l72 9 74 36 32-12 77 24 47-14 20 6 65-40 53 7v55H0Z"/>
        <path fill="#85c2b9" d="M0 99h440v56H0z"/>
        <path fill="#ffdf9e" d="M245 99h84l-53 6 38 3-64 4 44-6zm9 18 52-3-12 4z"/>
        <path fill="#215b52" d="m0 59 54 18 58 23 64 9-176 8zm440-3-83 34-45 9 128 9Z"/>
        <path fill="#16463f" d="M0 96q51 9 76 26l118 33H0Zm440 12-71 16-119 31h190Z"/>
        <path fill="#fff9e8" d="M224 76v48h-30Z"/><path fill="#e66f42" d="M228 87v37h17Z"/>
        <path fill="#173b36" d="M190 127h60l-9 7h-40Z"/>
        <path stroke="#fff9e8" stroke-width="2" stroke-linecap="round" d="M153 128h23m-12 9h43m47-5h36m-77 9h27"/>
        <path fill="none" stroke="#215b52" stroke-width="2" stroke-linecap="round" d="M204 26q8 0 10 6 2-8 10-8m3 15q5 0 7 4 1-5 6-6"/>
      </svg>
      <div class="content">
        <h1 id="title" data-i18n>${planner ? 'Open your trips' : 'Open your trip'}</h1>
        <p id="hint" data-i18n>${planner ? 'Use your Google account to plan your own trips or open an invitation.' : 'Sign in with the Google account the trip owner invited.'}</p>
        <button type="button" disabled aria-describedby="hint">
          <svg width="20" height="20" viewBox="0 0 18 18" aria-hidden="true">
            <path fill="#4285f4" d="M17.64 9.205c0-.638-.057-1.252-.164-1.841H9v3.481h4.844a4.14 4.14 0 0 1-1.796 2.717v2.258h2.908c1.702-1.567 2.684-3.874 2.684-6.615Z"/>
            <path fill="#34a853" d="M9 18c2.43 0 4.468-.806 5.957-2.18l-2.91-2.258c-.805.54-1.835.859-3.047.859-2.344 0-4.328-1.584-5.036-3.711H.957v2.332A9 9 0 0 0 9 18Z"/>
            <path fill="#fbbc05" d="M3.964 10.71a5.4 5.4 0 0 1 0-3.42V4.958H.957a9 9 0 0 0 0 8.084Z"/>
            <path fill="#ea4335" d="M9 3.579c1.32 0 2.508.454 3.44 1.346l2.582-2.581C13.463.892 11.426 0 9 0A9 9 0 0 0 .957 4.958L3.964 7.29C4.672 5.163 6.656 3.579 9 3.579Z"/>
          </svg>
          <span data-i18n>Continue with Google</span>
        </button>
        <noscript>Enable JavaScript to sign in with Google.</noscript>
        <p role="alert"></p>
      </div>
    </section>
    <p class="note" data-i18n>${planner ? 'Private workspace · Only the owner and invited guests can sign in.' : 'Private pilot · Use fictional trip details only.'}</p>
  </main>
  <script type="module" src="/google-start.mjs" data-planner="${planner === true}" data-web-key="${apiKey}" data-auth-domain="${authDomain}" data-project-id="${projectId}"></script>
</body>
</html>`;
  return { html, csp };
}
