import { upcomingVisits } from './visits.mjs';
import { createTrip, createVisit, endDateFor, planningOf, updateTrip, validateTrip } from './trips.mjs';

export { planningOf, stages } from './trips.mjs';

export function setPlanning(trip, changes) {
  return updateTrip(trip, { planning: { ...planningOf(trip), ...changes } });
}

export function nextAdventure(completed, title, selected = []) {
  if (planningOf(completed).stage !== 'Completed') throw new TypeError('Choose a completed trip.');
  if (!selected.length) return createTrip({ title });
  const places = [...completed.days.flatMap(d => d.visits), ...(completed.pendingVisits ?? [])];
  const chosen = new Set(selected);
  const visits = places.filter(v => chosen.has(v.visitId));
  if (chosen.size !== selected.length || visits.length !== chosen.size) throw new TypeError('Choose places from this trip.');
  const idea = createTrip({ title, relativeDays: 1 });
  idea.days[0].visits = visits.map(({ name, city }) => createVisit({ name, city }));
  return validateTrip(idea);
}

// Retry identity depends on the original idea and the inclusive date range, even
// after a reload. Only the insert-only storage guard can create the new record.
async function datedId(sourceId, startDate, endDate) {
  const key = new TextEncoder().encode(JSON.stringify([sourceId, startDate, endDate]));
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', key));
  return 'dated-' + Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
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
  if (idea.checklist?.length) {
    const owners = new Map(idea.participants.map((p, i) => [p.id, copy.participants[i].id]));
    copy.checklist = idea.checklist.map(t => ({
      ...t, taskId: crypto.randomUUID(), ownerId: owners.get(t.ownerId) ?? null,
    }));
  }
  const dayIds = new Map();
  const visitIds = new Map([[null, null]]); // Keep start and return endpoints.
  const freshVisits = visits => upcomingVisits(idea, { visits }).map(visit => {
    const visitId = crypto.randomUUID();
    visitIds.set(visit.visitId, visitId);
    return { ...structuredClone(visit), visitId };
  });
  for (const day of copy.days) {
    const source = scheduled.days[day.offset];
    dayIds.set(source.dayId, day.dayId);
    day.visits = freshVisits(source.visits);
  }
  if (idea.pendingVisits?.length) copy.pendingVisits = freshVisits(idea.pendingVisits);
  // Carry only route inputs that still belong to the new schedule. Approved
  // meals, breaks and directed estimates use the copy's new occurrence IDs.
  if (scheduled.routeData) {
    const { days, stops, legs } = scheduled.routeData;
    copy.routeData = {
      days: days.filter(d => dayIds.has(d.dayId)).map(d => ({ ...d, dayId: dayIds.get(d.dayId) })),
      stops: stops.filter(s => visitIds.has(s.visitId)).map(s => ({ ...s, visitId: visitIds.get(s.visitId) })),
      legs: legs.filter(l => dayIds.has(l.dayId) && visitIds.has(l.fromId) && visitIds.has(l.toId))
        .map(l => ({ ...l, dayId: dayIds.get(l.dayId), fromId: visitIds.get(l.fromId), toId: visitIds.get(l.toId) })),
    };
  }
  if (idea.selectedScenario) {
    copy.selectedScenario = { ...idea.selectedScenario };
    // Keep open scenario estimates with fresh IDs. Exclude guarantees, actual
    // payments and their links when moving to the newly dated itinerary.
    if (idea.forecastSettings) {
      const { currency, bufferMinor, items } = idea.forecastSettings;
      copy.forecastSettings = {
        currency, bufferMinor, cutoffDate: '', cashAvailableMinor: null, closedDayIds: [],
        items: items.filter(item => item.kind === 'manual' && !item.released && !item.minimumMinor
          && !item.paymentIds.length && dayIds.has(item.dayId)).map(item => ({
          ...item, dayId: dayIds.get(item.dayId), itemId: crypto.randomUUID(), paymentIds: [],
        })),
      };
    }
  }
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
    const visits = oldDay ? upcomingVisits(before, oldDay) : [];
    days.push({
      offset, before: oldDay?.date ?? null, after: newDay?.date ?? null,
      visits: visits.length, fixed: visits.filter(visit => visit.fixed).map(visit => visit.name),
    });
  }
  return { days, budget: { before: period(before), after: period(after) } };
}
