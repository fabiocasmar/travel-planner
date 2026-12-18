import { requireFields, requiredText, validateId } from './validation.mjs';
import { hasContactDetails } from './copy-template.mjs';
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

// A plain word after "booking" or "reservation" can be an ordinary place
// or instruction. Keep those words unless the token contains a digit, is
// capitalized like a code, or follows an explicit identifier marker.
export function hasBookingReference(value) {
  // Normalize punctuation for classification only. Preserve the owner's
  // original spelling in safe labels. Check abbreviations in both locales.
  // Bare "no" can be a negation. Require an abbreviation mark before
  // classifying a letters-only token after "no" or "nr" as a locator.
  const text = value.replace(/\b(?:no|nr)\s*[.:#º°=]/gi, 'number ')
    .normalize('NFKC').replace(/[.·:–—]/g, ' ');
  const numbered = /\b(?:booking|confirmation|reservation|reserva|confirmaci[oó]n|pnr|record[\s_-]*locator)(?:[\s_-]*(?:code|ref(?:erence)?|id|number|no|nr|n[uú]m(?:ero)?|c[oó]digo))?[\s#=_-]*(?=[a-z\d_-]*\d)[a-z\d][a-z\d_-]{3,}\b/i;
  const explicit = /\b(?:pnr|record[\s_-]*locator|(?:booking|confirmation|reservation|reserva|confirmaci[oó]n)[\s_-]*(?:code|ref(?:erence)?|id|number|n[uú]m(?:ero)?|c[oó]digo))[\s#=_-]+[a-z\d][a-z\d_-]{3,}\b/i;
  const marked = /\b(?:booking|confirmation|reservation|reserva|confirmaci[oó]n)\s*[#=]\s*[a-z\d][a-z\d_-]{3,}\b/i;
  if (numbered.test(text) || explicit.test(text) || marked.test(text)) return true;
  // Look ahead so a second marker in "booking confirmation" is checked too.
  for (const [, word] of text.matchAll(/\b(?:booking|confirmation|reservation|reserva|confirmaci[oó]n)(?=[\s_-]+([a-z][a-z_-]{3,})\b)/gi)) {
    if (word === word.toUpperCase()) return true;
  }
  return false;
}

// Ignore private free text and reject obvious booking or contact details
// even in names, modes or addresses. Never spread a source trip into a copy.
function safeText(value, fallback = '') {
  if (!value || hasContactDetails(value) || hasBookingReference(value)) return fallback;
  return value.trim();
}

export function copyName(trip, translate = key => key) {
  const label = safeText(trip.title);
  return label ? (translate('Copy of ') + label).slice(0, 200).replace(/[\uD800-\uDBFF]$/, '') : translate('New trip');
}

export function inspectDuplicate(source, options) {
  validateTrip(source);
  const hasAttempt = Object.hasOwn(options, 'attemptId');
  requireFields(options, ['title', 'startDate', 'tasks', 'estimates', 'locations', ...(hasAttempt ? ['attemptId'] : [])]);
  if (hasAttempt) validateId(options.attemptId);
  const { tasks, estimates, locations } = options;
  if (typeof options.startDate !== 'string' || [tasks, estimates, locations].some(v => typeof v !== 'boolean')) {
    throw new TypeError('Choose a date or leave it blank and review the copy options.');
  }
  const title = safeText(requiredText(options.title, 200));
  if (!title) throw new TypeError('Remove contact or booking details from the copy name.');
  // Report only counts. Filtered strings must stay out of preview data.
  const excluded = { labels: safeText(source.title) ? 0 : 1, tasks: 0 };
  function label(value, fallback = '') {
    const text = safeText(value);
    if (!text && value?.trim()) excluded.labels++;
    return text || fallback;
  }
  const startDate = options.startDate || source.startDate;
  const length = source.days.length || (startDate ? 1 : 0);
  const copy = createTrip({
    title, startDate, endDate: startDate ? endDateFor(startDate, length) : '', relativeDays: length,
    destinations: source.destinations.map(value => label(value)).filter(Boolean), currency: source.currency,
    budgetMinor: estimates ? source.budgetMinor : null,
    planning: { stage: startDate ? 'Planning' : 'Dreaming', archived: false, timeWindow: '', notes: '' },
  });
  const days = new Map(), visits = new Map([[null, null]]), places = new Map();
  function fresh(visit) {
    const next = createVisit({
      name: label(visit.name, 'Unnamed activity'), location: locations ? label(visit.location) : '',
      city: label(visit.city), mode: label(visit.mode), time: visit.time, timeZone: visit.timeZone,
      durationMinutes: visit.durationMinutes, estimateMinor: estimates ? visit.estimateMinor : null,
      placeId: places.get(visit.placeId),
    });
    visits.set(visit.visitId, next.visitId);
    places.set(visit.placeId, next.placeId);
    return next;
  }
  // Reuse the planned order, including completed stops, without copying
  // actual dates, booking locks, attendance, history or provider records.
  for (const day of source.days) {
    const current = copy.days[day.offset];
    days.set(day.dayId, current.dayId);
    current.visits = day.visits.map(fresh);
  }
  if (source.pendingVisits?.length) copy.pendingVisits = source.pendingVisits.map(fresh);
  if (source.routeData) {
    const routes = source.routeData;
    const endpoints = new Map();
    const rules = routes.days.map(day => {
      const origin = locations ? label(day.origin) : '';
      const returnTo = locations ? label(day.returnTo) : '';
      endpoints.set(day.dayId, { origin, returnTo });
      return { ...day, dayId: days.get(day.dayId), origin, returnTo };
    });
    copy.routeData = {
      days: rules,
      stops: routes.stops.map(stop => ({ ...stop, visitId: visits.get(stop.visitId),
        latitude: locations ? stop.latitude : null, longitude: locations ? stop.longitude : null })),
      legs: routes.legs.filter(leg => (leg.fromId || endpoints.get(leg.dayId)?.origin)
          && (leg.toId || endpoints.get(leg.dayId)?.returnTo))
        .map(leg => ({ ...leg, dayId: days.get(leg.dayId), fromId: visits.get(leg.fromId), toId: visits.get(leg.toId),
          estimateMinor: estimates ? leg.estimateMinor : null })),
    };
  }
  if (tasks) {
    copy.checklist = [];
    for (const task of source.checklist ?? []) {
      if (task.reservationId) continue;
      const title = safeText(task.title);
      if (!title) {
        excluded.tasks++;
        continue;
      }
      const { daysBefore, time, zone } = task;
      copy.checklist.push({ title, daysBefore, time, zone,
        taskId: crypto.randomUUID(), status: 'open', ownerId: null, remind: false });
    }
  }
  return { trip: validateTrip(copy), excluded };
}

export function previewDuplicate(source, options) {
  return inspectDuplicate(source, options).trip;
}

export async function duplicateTrip(source, options) {
  const copy = previewDuplicate(source, options);
  // A hosted dialog keeps its attempt ID through retries. A new dialog
  // can create another plan while the first is recoverable from Trash.
  // Preserve the original stable key for offline and older requests.
  const key = JSON.stringify(options.attemptId
    ? ['duplicate-v2', source.tripId, source.revision, options.attemptId]
    : ['duplicate-v1', source.tripId, source.revision, copy.title, copy.startDate,
      options.tasks, options.estimates, options.locations]);
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key)));
  copy.tripId = 'copy-' + Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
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
