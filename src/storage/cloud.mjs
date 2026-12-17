import { validateId } from '../domain/validation.mjs';

export function requestedTrip() {
  const match = /^#trip=([\w-]+)$/.exec(location.hash);
  try { return match && validateId(match[1]); } catch { return null; }
}

// Only the hosted build imports this adapter. Do not cache trip data or
// silently fall back to local writes when the network or session disappears.
export async function request(body) {
  let response;
  try {
    response = await fetch('/planner/api', {
      method: 'POST', credentials: 'same-origin', redirect: 'error', cache: 'no-store',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      signal: AbortSignal.timeout(35000),
    });
  } catch {
    throw Object.assign(new Error('No response from the planner. Check your connection and reload before trying again.'), { status: 0 });
  }
  if (response.status === 401) {
    location.replace('/' + (requestedTrip() ? location.hash : ''));
    throw new Error('Your session expired. Sign in again.');
  }
  const failure = message => Object.assign(new Error(message), { status: response.status });
  if (response.status === 403) throw failure('Access denied. Check your Google account and reopen the planner.');
  if (response.status === 409) throw failure('The saved version changed or already exists. Reload before trying again.');
  if (response.status === 413) throw new Error('This change is too large. Try a smaller trip or update.');
  if (response.status === 422) throw new Error('The planner could not accept this change. Check the details and try again.');
  if (!response.ok) throw failure('The planner could not confirm this request. Reload before trying again.');
  try { return await response.json(); }
  catch { throw failure('No response from the planner. Check the latest saved trip.'); }
}

export function createTripStorage() {
  let pilotTripId;
  return {
    async listTrips() {
      const list = await request({ action: 'list' });
      pilotTripId = list.pilotTripId;
      return list.trips;
    },
    canDelete: id => Boolean(pilotTripId && pilotTripId !== id),
    loadTrip: async tripId => (await request({ action: 'load', tripId })).trip,
    saveTrip: async (trip, expectedRevision) =>
      (await request({ action: 'save', trip, expectedRevision })).trip,
    deleteTrip: (tripId, expectedRevision) => request({ action: 'delete', tripId, expectedRevision }),
  };
}
