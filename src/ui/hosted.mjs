import { shared as messages } from '../i18n/shared.mjs';
import { bindText, feedback, t } from '../i18n/language.mjs';
import { mountInvitations } from '../../cloud/sync/invitations.mjs';
import { usageButton } from './cloud-usage.mjs';
import { createTripStorage, plannerUsage, request, requestedTrip } from '../storage/cloud.mjs';
import { usePrivateWeather } from '../storage/weather.mjs';
import { loadPrivate, readPrivate, savePrivate } from '../storage/cloud-private.mjs';
import { button, el } from './controls.mjs';
import { reportError } from './views.mjs';

async function signOut(event) {
  const control = event.currentTarget;
  control.disabled = true;
  try {
    const result = await fetch('/logout', { method: 'POST', credentials: 'same-origin', redirect: 'error' });
    if (!result.ok) throw new Error();
    plannerUsage.clearSession();
    location.replace('/');
  } catch {
    control.disabled = false;
    reportError(() => t('Sign-out was not confirmed. Check your connection and try again.'));
  }
}

function setup() {
  usePrivateWeather({ readPrivate, savePrivate });
  // Keep the pending sign-out tied to the original disabled control.
  const label = () => t('Sign out');
  const exit = bindText(button(label(), signOut, 'quiet'), label, label);
  document.querySelector('.mode').replaceChildren(usageButton(plannerUsage), exit);
  // Do not restore a signed-out account's data from back/forward cache.
  window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
}

function sharing(container, tripId) {
  const controls = el('div', null, 'sharing');
  const shared = button(t('Open shared view'), async () => {
    shared.disabled = true;
    try {
      await request({ action: 'select', tripId });
      if (shared.isConnected) location.assign('/shared/');
    } catch (error) {
      shared.disabled = false;
      if (shared.isConnected) reportError(() => feedback(error.message));
    }
  }, 'quiet');
  const label = () => t('Open shared view');
  bindText(shared, label, label);
  mountInvitations(controls, {
    state: { phase: 'confirmed', role: 'owner', features: ['invitations'], trip: { tripId } },
    client: { extension: (_, input) => request({ action: 'invitations', tripId, input }) },
  });
  controls.append(shared);
  container.append(controls);
}

export const site = {
  mode: 'cloud', messages, readPrivate, savePrivate,
  createTripStorage, loadPrivate, setup, sharing, requestedTrip,
  get loading() { return t('Loading your planner…'); },
  setTrip: tripId => history.replaceState(null, '', location.pathname + (tripId ? '#trip=' + tripId : '')),
  get saved() { return t('Saved to cloud'); },
  get readError() { return t('Could not load your trips. Check your connection and reload the planner.'); },
  get deletion() { return t('This deletes the cloud trip, shortlist, scenarios, activities and expenses for everyone. Guests lose access.'); },
  get privateLocation() { return t('in your private cloud account'); },
  get cancellation() { return t('Cancellation planned privately.'); },
};
