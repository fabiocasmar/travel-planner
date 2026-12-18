import { pilot } from '../src/i18n/pilot.mjs';
import { createHash } from 'node:crypto';

const style = `
:root { color-scheme: light; color: #173b36; background: #faf9f4; font: 16px/1.5 system-ui, sans-serif; }
* { box-sizing: border-box; min-width: 0; }
body { margin: 0; min-height: 100svh; display: grid; place-items: center; padding: clamp(16px, 4vw, 40px); }
main { width: min(100%, 444px); overflow-wrap: anywhere; }
header, .brand, .mode { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
header { justify-content: space-between; padding: 0 2px 20px; }
.brand { font-weight: 700; letter-spacing: -.04em; font-size: clamp(17px, 4vw, 20px); }
.mode { color: #49665f; font-size: 14px; gap: 5px; }
section { background: white; border-radius: 20px; border: 1px solid #dcded5; overflow: hidden; }
.scene { display: block; width: 100%; height: auto; }
.content { padding: clamp(20px, 5vw, 36px); }
h1 { font: 400 clamp(36px, 7vw, 44px)/1.1 Georgia, serif; letter-spacing: -.04em; margin: 0; }
p { margin: 8px 0 0; color: #49665f; text-wrap: balance; }
fieldset { border: 0; padding: 0; margin: 22px 0 0; }
label { display: block; font-size: 15px; font-weight: 600; }
#language {
  appearance: none; cursor: pointer; width: auto; min-height: 44px; padding: 8px 30px 8px 10px;
  color: #12594e; background-color: white;
  background-image: linear-gradient(45deg, transparent 50%, currentColor 50%),
    linear-gradient(135deg, currentColor 50%, transparent 50%);
  background-position: right 15px center, right 10px center;
  background-size: 5px 5px; background-repeat: no-repeat;
}
select { color: inherit; background: white; border: 1px solid #82968e; border-radius: 10px; padding: 8px; min-height: 44px; font: inherit; }
input + label { margin-top: 16px; }
input, button { display: block; width: 100%; min-height: 48px; border-radius: 10px; font: inherit; }
input { margin-top: 6px; padding: 10px 12px; color: inherit; background: white; border: 1px solid #82968e; }
button { cursor: pointer; border: 0; margin-top: 24px; color: white; background: #12594e; font-weight: 600; }
button:hover { background: #083f37; }
button:disabled { cursor: wait; background: #49665f; }
:focus-visible { outline: 3px solid #b85b2e; outline-offset: 3px; }
[role=alert], noscript { color: #872f21; }
[role=alert]:empty { margin: 0; }
.reminder { font-size: 14px; margin: 18px auto 0; text-align: center; }
`;

const hash = source => "'sha256-" + createHash('sha256').update(source).digest('base64') + "'";

export function createPilotLogin(apiKey) {
  if (typeof apiKey !== 'string' || !/^[A-Za-z0-9_-]{30,64}$/.test(apiKey)) {
    throw new TypeError('Configure a public Firebase Web API key for the pilot.');
  }
  const script = `
const form = document.querySelector('form');
const fields = document.querySelector('fieldset');
const submit = document.querySelector('button');
const email = document.getElementById('email');
const password = document.getElementById('password');
const error = document.querySelector('[role=alert]');

const messages = ${JSON.stringify(pilot).replaceAll('<', '\\u003c')};
const menu = document.getElementById('language');
const preference = 'travel-planner:language';
const t = key => menu.value === 'es' && Object.hasOwn(messages, key) ? messages[key] ?? key : key;
const bindings = [...document.querySelectorAll('title,h1,.mode,#hint,label,.reminder')].map(node => {
  const child = node.lastChild;
  const key = child.data.trim();
  return () => { child.data = t(key); };
});
const failure = () => t('Could not sign in. Check your test account details and try again.');
function validate(input) {
  input.setCustomValidity('');
  if (input.validity.valueMissing) input.setCustomValidity(t('Please complete this field.'));
  else if (input.validity.typeMismatch) input.setCustomValidity(t('Enter a valid email address.'));
}
for (const input of [email, password]) {
  input.addEventListener('invalid', () => validate(input));
  input.addEventListener('input', () => input.setCustomValidity(''));
}
function draw() {
  for (const input of [email, password]) if (input.validity.customError) validate(input);
  document.documentElement.lang = menu.value;
  menu.setAttribute('aria-label', t('Language'));
  for (const render of bindings) render();
  submit.textContent = t('Sign in');
  if (error.textContent) error.textContent = failure();
}
try { if (localStorage.getItem(preference) === 'es') menu.value = 'es'; } catch {}
menu.onchange = () => {
  try { localStorage.setItem(preference, menu.value); } catch {}
  draw();
};
draw();

function post(url, data, credentials) {
  return fetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
    cache: 'no-store', referrerPolicy: 'no-referrer', redirect: 'error', credentials,
    signal: AbortSignal.timeout(20000),
  });
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (fields.disabled) return;
  menu.disabled = fields.disabled = true;
  error.textContent = '';
  submit.textContent = t('Signing in…');
  try {
    const request = post('https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${apiKey}',
      { email: email.value.trim(), password: password.value, returnSecureToken: true }, 'omit');
    password.value = '';
    const response = await request;
    if (!response.ok) throw new Error();
    const { idToken } = await response.json();
    if (typeof idToken !== 'string' || !idToken.trim()) throw new Error();
    const session = await post('/session', { token: idToken }, 'same-origin');
    if (session.status !== 204) throw new Error();
    location.replace('/shared/');
  } catch {
    menu.disabled = fields.disabled = false;
    password.value = '';
    error.textContent = failure();
    submit.textContent = t('Sign in');
    password.focus();
  }
});
fields.disabled = false;
`;
  const csp = [
    "default-src 'none'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
    "connect-src 'self' https://identitytoolkit.googleapis.com",
    'script-src ' + hash(script), 'style-src ' + hash(style),
  ].join('; ');
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Sign in · Travel Planner private pilot</title>
  <style>${style}</style>
</head>
<body>
  <main>
    <header>
      <div class="brand">
        <svg width="32" height="32" viewBox="0 0 40 40" fill="none" aria-hidden="true">
          <rect width="40" height="40" rx="12" fill="#12594e"/>
          <path d="M10 28h13a4 4 0 0 0 0-8h-6a4 4 0 0 1 0-8h12" stroke="#fff" stroke-width="2.4"/>
          <circle cx="10" cy="28" r="3.4" fill="#fff"/><circle cx="29" cy="12" r="3.4" fill="#ffbc6f"/>
        </svg>
        Travel Planner
      </div>
      <span class="mode">
        <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
          <rect x="3.5" y="8" width="13" height="10" rx="2"/><path d="M6 8V6a4 4 0 1 1 8 0v2m-4 4v2"/>
        </svg>
        Private pilot
      </span>
      <select id="language" aria-label="Language"><option lang="en" value="en">English</option><option lang="es" value="es">${pilot.English}</option></select>
    </header>
    <section aria-labelledby="title">
      <svg class="scene" viewBox="0 0 440 112" aria-hidden="true">
        <path fill="#ffedcd" d="M0 0h440v112H0z"/>
        <circle fill="#f9a44f" cx="296" cy="46" r="29"/>
        <path fill="#9fc1b0" d="M0 82 73 48l45 10 55-36 52 37 24-9 36 16 77-32 78 33v30H0Z"/>
        <path fill="#fff7e9" d="m149 38 24-16 25 18-18-6-5 5-7-7Z"/>
        <path fill="#578f86" d="M0 86V44l68-21 71 43 31-9 56 25 105-19 56-28 53 6v45Z"/>
        <path fill="#90c6ba" d="M0 80h440v32H0z"/>
        <path fill="#ffdf9e" d="M255 80h75l-47 4 31 3-58 2 34-4Z"/>
        <path fill="#215b52" d="M0 45q59 2 86 25l76 15-162 9Zm440 7-64 17-44 11 108 6Z"/>
        <path fill="#16463f" d="M0 79q104 10 171 33H0Zm440 10q-89 0-154 23h154Z"/>
        <path fill="#fff9e8" d="M231 61v31h-21Z"/><path fill="#eb7b45" d="M234 69v23h11Z"/>
        <path fill="#173b36" d="M207 94h42l-5 5h-30Z"/>
        <path stroke="#fff9e8" stroke-width="2" d="M164 94h30m-4 9h43m33-6h40"/>
        <path fill="none" stroke="#215b52" stroke-width="2" stroke-linecap="round" d="M207 21q8 0 10 6 2-8 10-8m2 13q5 0 7 4 1-5 6-6"/>
      </svg>
      <div class="content">
        <h1 id="title">Sign in</h1>
        <p id="hint">Use your assigned test account only.</p>
        <noscript>Enable JavaScript to sign in.</noscript>
        <form method="post" autocomplete="off" aria-describedby="hint">
          <fieldset disabled>
            <label for="email">Email</label>
            <input type="email" id="email" required autocapitalize="none" spellcheck="false">
            <label for="password">Password</label>
            <input type="password" id="password" required>
            <button type="submit">Sign in</button>
          </fieldset>
          <p role="alert"></p>
        </form>
      </div>
    </section>
    <p class="reminder">Plan a fictional trip only. Leave out real names, booking details and personal information.</p>
  </main>
  <script>${script}</script>
</body>
</html>`;
  return { html, csp };
}
