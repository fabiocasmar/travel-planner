import { clearCollections, library, pageSession, saved } from './cloud-cache.mjs';
import { validateId } from '../domain/validation.mjs';
import { createUsage } from './cloud-usage.mjs';

export const plannerUsage = createUsage();

// Keep the verified role outside the trip. Copying a snapshot or importing
// a file cannot transfer this page's permission to start an export.
const ownerSnapshots = new WeakMap();
function templateAccess(trip) {
  const source = ownerSnapshots.get(trip);
  const current = () => source && source.session === pageSession()
    && source.tripId === trip.tripId && source.revision === trip.revision;
  if (!current()) return;
  const active = () => current() && requestedTrip() === source.tripId;
  return async () => {
    if (!active()) return false;
    const result = await request({ action: 'templateAccess', tripId: source.tripId, expectedRevision: source.revision },
      { deferSignIn: true });
    return active() && result?.allowed === true && result.tripId === source.tripId && result.revision === source.revision;
  };
}

// The independent planner can test cloud storage without shipping the
// shared reader. Only its versioned storage keys cross this boundary.
function forgetDeviceDays() {
  try {
    localStorage.removeItem('travel-planner:selected-days:v2');
    localStorage.removeItem('travel-planner:selected-days:v2:clock');
  } catch { /* Continue server sign-out. */ }
  try { localStorage.removeItem('travel-planner:selected-days:v2:approach'); } catch { /* Continue server sign-out. */ }
  if (globalThis.caches) void caches.delete('travel-planner-reader-v2').catch(() => {});
}

export async function signOut() {
  forgetDeviceDays();
  const result = await fetch('/logout', { method: 'POST', credentials: 'same-origin', redirect: 'error' });
  if (!result.ok) throw new Error('Could not sign out.');
  clearCollections();
  plannerUsage.clearSession();
}

export function requestedTrip() {
  const match = /^#trip=([\w-]+)$/.exec(location.hash);
  try { return match && validateId(match[1]); } catch { return null; }
}

export function signInAgain() {
  location.replace('/' + (requestedTrip() ? location.hash : ''));
}

// Hosted metadata lives in this page only. Never fall back to local
// writes when the network or session disappears.
export async function request(body, { deferSignIn = false } = {}) {
  const session = pageSession();
  const payload = JSON.stringify(body);
  const signal = AbortSignal.timeout(35000);
  const finish = plannerUsage.begin(new TextEncoder().encode(payload).byteLength);
  let response, bytes, success = false, timedOut = false;
  try {
    response = await fetch('/planner/api', {
      method: 'POST', credentials: 'same-origin', redirect: 'error', cache: 'no-store',
      headers: { 'Content-Type': 'application/json' }, body: payload, signal,
    });
    bytes = await response.arrayBuffer();
    if (response.ok) {
      const result = JSON.parse(new TextDecoder().decode(bytes));
      saved(body);
      if (result?.role === 'owner' && ['load', 'save', 'duplicate'].includes(body.action) && result.trip?.tripId) {
        const { tripId, revision } = result.trip;
        if (Number.isSafeInteger(revision) && revision > 0) ownerSnapshots.set(result.trip, { tripId, revision, session });
      }
      success = true;
      return result;
    }
  } catch (error) {
    timedOut = signal.aborted || error?.name === 'TimeoutError';
    if (body.action === 'duplicate' && (!response || response.ok)) {
      throw Object.assign(new Error('No response confirming your copy. Retry here with the same choices, or check My trips and Trash.'), { status: 0 });
    }
    if (bytes) throw Object.assign(new Error('The planner returned an invalid response. Reload before trying again.'), { status: 0 });
    if (!response || response.ok) {
      throw Object.assign(new Error('No response from the planner. Check your connection and reload before trying again.'), { status: 0 });
    }
    // Keep the HTTP error and session handling even if the error body failed.
  } finally {
    finish({ received: bytes?.byteLength ?? 0, failed: !success, timedOut });
  }
  if (response.status === 401) {
    clearCollections();
    const error = new Error('Your session expired. Sign in again.');
    if (deferSignIn) error.status = 401;
    else signInAgain();
    throw error;
  }
  const failure = message => Object.assign(new Error(message), { status: response.status });
  if (['previewItinerary', 'restoreItinerary'].includes(body.action)) {
    if (response.status === 403) throw failure('This itinerary is unavailable. Check your access and reopen the trip.');
    if (response.status === 409) throw failure('The trip or itinerary history changed. Reopen the trip and compare again.');
    if (response.status === 413 || response.status === 422) {
      const message = response.status === 413 ? 'This version is too large to restore. Choose another version.'
        : 'This version cannot be restored. Choose another version.';
      throw Object.assign(failure(message), { code: 'ITINERARY_VERSION' });
    }
  }
  if (body.action === 'poll') throw failure('The planner could not confirm this request. Reload before trying again.');
  if (response.status === 403) throw failure('Access denied. Check your Google account and reopen the planner.');
  if (response.status === 507) throw new Error('Trash is full. Go to My trips and open Trash to restore a trip or delete one forever.');
  if (response.status === 410 && body.action === 'duplicate') {
    throw failure('The original trip was deleted. Cancel and check Trash in My trips for a recovery copy.');
  }
  if (response.status === 410 && body.action === 'delete') {
    throw new Error('This trip was already removed. Go to My trips and open Trash to check for a recovery copy.');
  }
  if (response.status === 410) {
    throw Object.assign(new Error('This Trash entry has expired or was already removed.'), { code: 'TRASH_GONE' });
  }
  if (response.status === 409 && body.action === 'invitations' && body.input?.action === 'link') {
    throw Object.assign(new Error('The traveler list or invitation changed.'), { status: 409 });
  }
  if (response.status === 409 && body.action === 'restoreTrash') {
    throw new Error('A trip with this ID already exists. The deleted copy stays in Trash. Check My trips before trying again.');
  }
  if (response.status === 413 && body.action === 'delete') {
    const error = new Error('This trip is too large for Trash. It stays active. Download a backup before reducing its size.');
    // A proxy or a rejected request can also return 413. Only the owner
    // service's recovery check can offer a second deletion decision.
    if (!body.confirmedPermanent && bytes) {
      try {
        if (JSON.parse(new TextDecoder().decode(bytes))?.code === 'TRASH_SIZE') error.code = 'TRASH_SIZE';
      } catch { /* Ignore unrecognized response details. */ }
    }
    throw error;
  }
  if (response.status === 409 && body.action === 'duplicate') {
    let stale = false;
    try { stale = JSON.parse(new TextDecoder().decode(bytes))?.code === 'COPY_STALE'; }
    catch { /* Keep the safe recovery path for an unrecognized conflict. */ }
    if (stale) throw failure('The original changed. Cancel, check My trips for a previous copy and reopen the original trip to review the latest version.');
    throw failure('This copy may already exist. Check My trips and Trash before starting another copy. If necessary, reopen the original trip.');
  }
  if (response.status === 409) throw failure('The saved version changed or already exists. Reload before trying again.');
  if (response.status === 413) throw failure('This change is too large. Try a smaller trip or update.');
  if (response.status === 422) throw failure('The planner could not accept this change. Check the details and try again.');
  if (body.action === 'duplicate') throw failure('Copy not confirmed. Retry here with the same choices, or check My trips and Trash.');
  throw failure('The planner could not confirm this request. Reload before trying again.');
}

export function createTripStorage() {
  let pilotTripId;
  return {
    async listTrips() {
      const list = await library.read(request);
      pilotTripId = list.pilotTripId;
      return list.trips;
    },
    templateAccess,
    canDelete: id => Boolean(pilotTripId && pilotTripId !== id),
    loadTrip: async tripId => (await request({ action: 'load', tripId })).trip,
    duplicateTrip: async ({ tripId, revision }, options) =>
      (await request({ action: 'duplicate', tripId, expectedRevision: revision, options })).trip,
    saveTrip: async (trip, expectedRevision) =>
      (await request({ action: 'save', trip, expectedRevision })).trip,
    deleteTrip: (tripId, expectedRevision, confirmedPermanent) => request({
      action: 'delete', tripId, expectedRevision, ...(confirmedPermanent === true && { confirmedPermanent }),
    }),
  };
}
