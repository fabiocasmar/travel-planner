import { request } from './cloud.mjs';

async function compare(operation, tripId, tripRevision, fields) {
  const { value } = await request({ action: 'options', operation, tripId, tripRevision, ...fields });
  return value;
}

export function loadShortlist(tripId, tripRevision) {
  return compare('loadShortlist', tripId, tripRevision);
}

export function saveShortlist(list, tripRevision) {
  return compare('saveShortlist', list.tripId, tripRevision, { list });
}

export function loadScenarios(tripId, tripRevision) {
  return compare('loadScenarios', tripId, tripRevision);
}

export function saveScenarios(list, tripRevision, sourceRevision) {
  return compare('saveScenarios', list.tripId, tripRevision, { list, sourceRevision });
}

export function promoteScenario({ tripId, revision }, tripRevision, scenarioId, language) {
  return compare('promote', tripId, tripRevision, { revision, scenarioId, language });
}

export function saveApprovedEstimate({ tripId, revision }, tripRevision, approval) {
  return compare('approve', tripId, tripRevision, { revision, approval });
}

export function loadAlternative(storage, tripId, tripRevision) {
  return compare('loadAlternative', tripId, tripRevision);
}

export function startAlternative(selection, language) {
  const { tripId, revision } = selection.choices[selection.winner];
  return compare('branch', tripId, revision, { selection, language });
}
