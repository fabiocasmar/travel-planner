const message = document.getElementById('status');
const list = document.getElementById('trips');

async function request(input) {
  const response = await fetch('/planner/api', {
    method: 'POST', cache: 'no-store', redirect: 'error', credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  });
  if (response.status === 401) location.replace('/');
  if (!response.ok) throw new Error();
  return response.json();
}

async function open(tripId) {
  list.inert = true;
  message.hidden = false;
  message.textContent = 'Opening trip…';
  try {
    await request({ action: 'select', tripId });
    location.replace('/shared/');
  } catch {
    list.inert = false;
    message.textContent = 'Could not open this trip. Refresh to check access.';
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
    button.textContent = role === 'editor' ? 'Open to edit' : 'View trip';
    button.onclick = () => open(tripId);
    row.append(name, button);
    list.append(row);
  }
  if (target && trips.some(item => item.tripId === target)) return open(target);
  message.hidden = !target && trips.length > 0;
  message.textContent = 'No matching invitation. Sign in again with the Google account invited to this trip.';
}

document.getElementById('sign-out').onclick = async () => {
  try {
    if ((await fetch('/logout', { method: 'POST', redirect: 'error' })).ok) return location.replace('/');
  } catch { /* Keep sign-out available for retry. */ }
  message.hidden = false;
  message.textContent = 'Could not sign out. Check your connection and retry.';
};
window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
start().catch(() => { message.textContent = 'Could not load invitations. Refresh to try again.'; });
