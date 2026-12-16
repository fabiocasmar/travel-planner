import { createTrip, endDateFor, planningOf, updateTrip, validateTrip } from './trips.mjs';

export { planningOf, stages } from './trips.mjs';

export function setPlanning(trip, changes) {
  return updateTrip(trip, { planning: { ...planningOf(trip), ...changes } });
}

export function nextAdventure(completed, title) {
  if (planningOf(completed).stage !== 'Completed') throw new TypeError('Choose a completed trip.');
  return createTrip({ title });
}

// Retry identity depends on the original idea and the inclusive date range, even
// after a reload. Only the insert-only storage guard can create the new record.
async function datedId(sourceId, startDate, endDate) {
  const key = new TextEncoder().encode(JSON.stringify([sourceId, startDate, endDate]));
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', key));
  return 'dated-' + Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
}

function upcoming(trip, visits) {
  const done = new Set(trip.visitFacts?.map(fact => fact.visitId));
  return visits.filter(visit => !done.has(visit.visitId));
}

export async function datedCopy(idea, { startDate, endDate }) {
  if (idea.startDate || !startDate) throw new TypeError('Choose a start date for an undated idea.');
  const dates = { startDate, endDate: endDate || endDateFor(startDate, idea.days.length) };
  // Run the same calendar and shortening guards used when editing an existing trip.
  const scheduled = updateTrip(idea, dates);
  const copy = createTrip({
    ...dates, title: idea.title, destinations: idea.destinations, currency: idea.currency,
    budgetMinor: idea.budgetMinor, participants: idea.participants.map(person => person.name),
    planning: { ...planningOf(idea), stage: 'Planning', archived: false },
  });
  copy.tripId = await datedId(idea.tripId, dates.startDate, dates.endDate);
  for (const [index, person] of idea.participants.entries()) {
    if (person.budgetMinor != null) copy.participants[index].budgetMinor = person.budgetMinor;
  }
  const freshVisits = visits => upcoming(idea, visits).map(visit => ({
    ...structuredClone(visit), visitId: crypto.randomUUID(),
  }));
  for (const day of copy.days) day.visits = freshVisits(scheduled.days[day.offset].visits);
  if (idea.pendingVisits?.length) copy.pendingVisits = freshVisits(idea.pendingVisits);
  return validateTrip(copy);
}

function period(trip) {
  return trip.startDate ? trip.startDate + ' – ' + trip.endDate : 'Undated';
}

export function dateImpact(before, after) {
  const days = [];
  const count = Math.max(before.days.length, after.days.length);
  for (let offset = 0; offset < count; offset++) {
    const oldDay = before.days[offset];
    const newDay = after.days[offset];
    if (oldDay?.date === newDay?.date) continue;
    const visits = upcoming(before, oldDay?.visits ?? []);
    days.push({
      offset, before: oldDay?.date ?? null, after: newDay?.date ?? null,
      visits: visits.length, fixed: visits.filter(visit => visit.fixed).map(visit => visit.name),
    });
  }
  return { days, budget: { before: period(before), after: period(after) } };
}
