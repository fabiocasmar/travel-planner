import { confirmSavedSignOut, forgetDeviceDays } from '../shared/offline.mjs';
import { shared } from '../shared/i18n/shared.mjs';
import { installLanguage, t } from '../shared/i18n/language.mjs';
const message = document.getElementById('status');
const list = document.getElementById('trips');

let status = 'Checking invitations…';
const actions = new Map();
function redraw() {
  document.body.dataset.printHint = t('Open a shared trip to choose days and print its itinerary.');
  message.textContent = t(status);
  for (const [button, { label, title }] of actions) {
    button.textContent = t(label);
    button.setAttribute('aria-label', button.textContent + ' · ' + title);
  }
}
function show(key) {
  status = key;
  redraw();
}
installLanguage(shared, redraw);
redraw();

async function request(input) {
  const response = await fetch('/planner/api', {
    method: 'POST', cache: 'no-store', redirect: 'error', credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  });
  if (response.status === 401) location.replace('/');
  if (!response.ok) throw new Error();
  return response.json();
}

async function open(tripId, opener) {
  list.inert = true;
  message.hidden = false;
  show('Opening trip…');
  message.tabIndex = -1;
  message.focus();
  try {
    await request({ action: 'select', tripId });
    location.replace('/shared/');
  } catch {
    list.inert = false;
    show('Could not open this trip. Refresh to check access.');
    if (document.activeElement === message) opener?.focus();
  }
}

async function start() {
  const target = /^#trip=([\w-]{1,100})$/.exec(location.hash)?.[1];
  const { trips } = await request({ action: 'list' });
  for (const { title, tripId, role } of trips) {
    const row = document.createElement('section');
    const name = document.createElement('h2');
    name.textContent = title;
    const button = document.createElement('button');
    button.className = 'primary';
    actions.set(button, { label: role === 'editor' ? 'Open to edit' : 'View trip', title });
    button.onclick = () => open(tripId, button);
    row.append(name, button);
    list.append(row);
  }
  if (target && trips.some(item => item.tripId === target)) return open(target);
  message.hidden = !target && trips.length > 0;
  show('No matching invitation. Sign in again with the Google account invited to this trip.');
}

document.getElementById('sign-out').onclick = async () => {
  if (!confirmSavedSignOut(t)) return;
  forgetDeviceDays();
  try {
    if ((await fetch('/logout', { method: 'POST', redirect: 'error' })).ok) return location.replace('/');
  } catch { /* Keep sign-out available for retry. */ }
  message.hidden = false;
  show('Could not sign out. Check your connection and retry.');
};
window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
start().catch(() => { show('Could not load invitations. Refresh to try again.'); });
