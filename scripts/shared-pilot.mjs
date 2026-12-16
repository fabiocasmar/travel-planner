import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { addVisit, createTrip, endDateFor, toBackup } from '../src/domain/trips.mjs';
import { configureRoute } from '../src/domain/routes.mjs';
import { makeProposal } from '../src/domain/proposals.mjs';

// Both files come from the same snapshot. A new run has independent IDs,
// so an old proposal cannot accidentally select another pair's trip.
export function sharedPilot(now = Date.now()) {
  const startDate = new Date(now + 7 * 86400000).toISOString().slice(0, 10);
  let trip = createTrip({
    title: 'Harbor weekend', startDate, endDate: endDateFor(startDate, 2),
    currency: 'EUR', participants: ['Traveler 1', 'Traveler 2'],
  });
  trip.selectedScenario = { scenarioId: 'coast', revisionId: 'pilot-1' };
  const [first, second] = trip.days;
  for (const [day, name, location] of [
    [first, 'Lookout', 'West bluff'], [first, 'Gallery', 'Dock lane'], [second, 'Pier', 'South quay'],
  ]) {
    trip = addVisit(trip, day.dayId, {
      name, location, timeZone: 'UTC', durationMinutes: 20, estimateMinor: 0, mode: 'walking',
    });
  }
  const [lookout, gallery] = trip.days[0].visits;
  const [pier] = trip.days[1].visits;
  const leg = (day, from, to) => ({
    dayId: day.dayId, fromId: from.visitId, toId: to.visitId, mode: 'walking', minutes: 5, estimateMinor: 0,
  });
  trip = configureRoute(trip, {
    days: trip.days.map(({ dayId }) => ({ dayId, startTime: '09:00', timeZone: 'UTC' })),
    stops: [lookout, gallery, pier].map(({ visitId }) => ({ visitId, alwaysOpen: true })),
    legs: [leg(first, lookout, gallery), leg(second, pier, lookout)],
  });
  const proposal = makeProposal(trip, [{
    type: 'moveVisit', visitId: lookout.visitId, dayId: second.dayId,
  }], crypto.randomUUID());
  return { backup: toBackup(trip), proposal };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const parent = join(root, '.private');
  const { backup, proposal } = sharedPilot();
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  const folder = mkdtempSync(join(parent, 'shared-pilot-'));
  for (const [name, data] of [['shared-trip', backup], ['move-lookout', proposal]]) {
    const path = join(folder, name + '.json');
    writeFileSync(path, JSON.stringify(data), { flag: 'wx', mode: 0o600 });
    console.log(relative(root, path));
  }
}
