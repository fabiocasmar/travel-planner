import { login } from '../src/i18n/login.mjs';
import { bindText, installLanguage, t } from '../src/i18n/language.mjs';
import { initializeApp } from 'firebase/app';
import { browserPopupRedirectResolver, GoogleAuthProvider, initializeAuth, inMemoryPersistence,
  signInWithPopup, signOut } from 'firebase/auth';

const { webKey, authDomain, projectId, planner } = document.querySelector('script[data-web-key]').dataset;
const app = initializeApp({ apiKey: webKey, authDomain, projectId });
const auth = initializeAuth(app, { persistence: inMemoryPersistence, popupRedirectResolver: browserPopupRedirectResolver });
const provider = new GoogleAuthProvider();
provider.setCustomParameters({ prompt: 'select_account' });

const button = document.querySelector('button');
const label = button.querySelector('span');
const alert = document.querySelector('[role=alert]');
const language = installLanguage(login, () => {
  auth.languageCode = language.value;
  label.textContent = t('Continue with Google');
});
auth.languageCode = language.value;
const denied = () => t('Use the Google account that was invited, or ask the trip owner for access.');

function issue(code) {
  switch (code) {
    case 'auth/popup-blocked': return t('Allow pop-ups for this site and try again.');
    case 'auth/cancelled-popup-request':
    case 'auth/popup-closed-by-user': return t('Sign-in was cancelled. You can try again.');
    case 'auth/web-storage-unsupported': return t('Allow browser storage for sign-in and try again.');
    case 'auth/user-disabled':
    case 'auth/admin-restricted-operation':
    case 'auth/account-exists-with-different-credential': return denied();
    default: return t('Could not sign in. Check your connection and try again.');
  }
}

button.addEventListener('click', async () => {
  if (button.disabled) return;
  language.disabled = button.disabled = true;
  label.textContent = t('Signing in…');
  bindText(alert, () => '');
  try {
    const { user } = await signInWithPopup(auth, provider);
    const token = await user.getIdToken();
    if (typeof token !== 'string' || !token.trim()) throw new Error();
    const response = await fetch('/session', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }),
      credentials: 'same-origin', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(20000),
    });
    if (response.status === 204) {
      await signOut(auth);
      const route = /^#trip=[\w-]{1,100}$/.test(location.hash) ? location.hash : '';
      location.replace(planner === 'true' ? '/planner/' + route : '/shared/');
      return;
    }
    bindText(alert, response.status === 403 ? denied : () => issue());
  } catch (error) {
    const code = error.code;
    bindText(alert, () => issue(code));
  }
  await signOut(auth).catch(() => {});
  label.textContent = t('Continue with Google');
  language.disabled = button.disabled = false;
  button.focus();
});
button.disabled = false;
