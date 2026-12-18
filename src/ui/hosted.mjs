import { mountPoll } from '../../cloud/sync/polls.mjs';
import { mountActivity } from '../../cloud/sync/activity.mjs';
import { owner } from '../i18n/owner.mjs';
import { shared as messages } from '../i18n/shared.mjs';
import { bindText, feedback, t } from '../i18n/language.mjs';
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
    reportError(() => t('Sign-out was not confirmed. Check your connection and try again.'));
  }
}

function setup({ home }) {
  document.querySelector('#library .tools').append(trashButton(request, home));
  usePrivateWeather({ readPrivate, savePrivate });
  // Keep the pending sign-out tied to the original disabled control.
  const label = () => t('Sign out');
  const exit = bindText(button(label(), signOut, 'quiet'), label, label);
  document.querySelector('.mode').replaceChildren(usageButton(plannerUsage), exit);
  // Editing the fragment of an already open link does not reload the page.
  // Reuse the authorized library load and preserve any open editor.
  window.addEventListener('hashchange', event => {
    if (event.newURL !== location.href || (location.hash && !location.hash.startsWith('#trip='))) return;
    const requested = requestedTrip();
    const workspace = document.getElementById('workspace');
    const current = workspace.dataset.active;
    if (requested && requested === current) return;
    const editing = document.querySelector('dialog[open], #group-poll:not([hidden])') || workspace.querySelector('.sharing input[type=email]')?.value
      || [...workspace.querySelectorAll('.leg input[type=url]')].some(input => input.value !== input.defaultValue);
    if (editing) {
      site.setTrip(current);
      reportError(() => t('Finish or cancel your edits before opening a different trip link.'));
      return;
    }
    void home(requested);
  });
  // Do not restore a signed-out account's data from back/forward cache.
  window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
}

function sharing(container, trip, openTrip) {
  const { tripId, revision } = trip;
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
  const group = el('div', null, 'trip-sharing');
  const activity = el('div', null, 'history-control');
  mountActivity(activity, input => request({ action: 'history', tripId, input }));
  activity.prepend(versionsButton(request, tripId, revision, openTrip));
  const polls = el('div', null, 'history-control');
  mountPoll(polls, {
    role: 'owner', trip: () => trip, request: input => request({ action: 'poll', tripId, input }),
    applied: () => openTrip(tripId),
  });
  group.append(controls, activity, polls);
  container.append(group);
}

export const site = {
  mode: 'cloud', messages: { ...messages, ...owner }, readPrivate, savePrivate,
  createTripStorage, setup, sharing, requestedTrip, drafts, confirmOversizedDeletion,
  loadPrivate: async () => drafts.connect(await loadPrivate()),
  get loading() { return t('Loading your planner…'); },
  setTrip: tripId => history.replaceState(null, '', location.pathname + (tripId ? '#trip=' + tripId : '')),
  get saved() { return t('Saved to cloud'); },
  get readError() { return t('Could not load your trips. Check your connection and reload the planner.'); },
  get deletion() { return t('Move this trip, private settings, shortlist and scenarios to Trash. Guests lose access immediately and assistant access ends. Restore it without sharing within 30 days from My trips → Trash. Expired copies stay stored until cleanup. The hosted service checks daily and when you open My trips or use Trash.'); },
  get privateLocation() { return t('in your private cloud account'); },
  get cancellation() { return t('Cancellation planned privately.'); },
};
