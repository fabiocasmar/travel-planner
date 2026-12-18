import { mountActivity } from '../../cloud/sync/activity.mjs';
import { mountInvitations } from '../../cloud/sync/invitations.mjs';
import { confirmOversizedDeletion, trashButton } from './cloud-trash.mjs';
import { versionsButton } from './itineraries.mjs';
import { usageButton } from './cloud-usage.mjs';
import { createTripStorage, plannerUsage, request, requestedTrip, signOut as endSession } from '../storage/cloud.mjs';
import { usePrivateWeather } from '../storage/weather.mjs';
import { loadPrivate, readPrivate, savePrivate } from '../storage/cloud-private.mjs';
import { button, el } from './controls.mjs';
import { reportError } from './views.mjs';
import { drafts } from './drafts.mjs';

async function signOut(event) {
  const control = event.currentTarget;
  control.disabled = true;
  try {
    await endSession();
    drafts.signedOut();
    location.replace('/');
  } catch {
    control.disabled = false;
    reportError('Sign-out was not confirmed. Check your connection and try again.');
  }
}

function setup({ home }) {
  document.querySelector('#library .tools').append(trashButton(request, home));
  usePrivateWeather({ readPrivate, savePrivate });
  const mode = document.querySelector('.mode');
  mode.replaceChildren(usageButton(plannerUsage), button('Sign out', signOut, 'quiet'));
  // Do not restore a signed-out account's data from back/forward cache.
  window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
}

function sharing(container, tripId, revision, openTrip) {
  const controls = el('div', null, 'sharing');
  const shared = button('Open shared view', async () => {
    shared.disabled = true;
    try {
      await request({ action: 'select', tripId });
      if (shared.isConnected) location.assign('/shared/');
    } catch (error) {
      shared.disabled = false;
      if (shared.isConnected) reportError(error.message);
    }
  }, 'quiet');
  mountInvitations(controls, {
    state: { phase: 'confirmed', role: 'owner', features: ['invitations'], trip: { tripId } },
    client: { extension: (_, input) => request({ action: 'invitations', tripId, input }) },
  });
  controls.append(shared);
  container.append(controls);
  const activity = el('div', null, 'history-control');
  mountActivity(activity, input => request({ action: 'history', tripId, input }));
  activity.prepend(versionsButton(request, tripId, revision, openTrip));
  container.append(activity);
}

export const site = {
  mode: 'cloud', readPrivate, savePrivate,
  createTripStorage, setup, sharing, requestedTrip, drafts, confirmOversizedDeletion,
  loadPrivate: async () => drafts.connect(await loadPrivate()),
  loading: 'Loading your planner…',
  setTrip: tripId => history.replaceState(null, '', location.pathname + (tripId ? '#trip=' + tripId : '')),
  saved: 'Saved to cloud',
  readError: 'Could not load your trips. Check your connection and reload the planner.',
  deletion: 'Move this trip, private settings, shortlist and scenarios to Trash. Guests lose access immediately and assistant access ends. '
    + 'Restore it without sharing within 30 days from My trips → Trash. '
    + 'Expired copies can stay stored until you next open My trips or use Trash.',
  privateLocation: 'in your private cloud account',
  cancellation: 'Cancellation planned privately.',
};
