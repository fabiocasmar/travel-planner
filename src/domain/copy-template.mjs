import { mergeData } from './route-data.mjs';
import { publicLabel, templateLabel, validateTemplate } from './template.mjs';
import { createTrip, createVisit, endDateFor, validateTrip } from './trips.mjs';

export { hasContactDetails, publicLabel, validateTemplate as validateCopy } from './template.mjs';

export function copyTemplate(input, { startDate, title, destination, participants }) {
  const template = validateTemplate(input);
  const importedTitle = publicLabel(template.title);
  const city = destination?.trim();
  const trip = createTrip({
    title: title?.trim() || importedTitle,
    startDate, endDate: endDateFor(startDate, template.days.length),
    currency: template.currency ?? '', participants, destinations: city ? [city] : [],
  });

  // Populate a new unsaved trip in one pass. A copy has no route edit history.
  const meals = [];
  for (const { offset, area, stops } of template.days) {
    const location = publicLabel(area ?? '');
    for (const stop of stops) {
      const visit = createVisit({
        name: publicLabel(stop.name), location, city: stop.city || city, estimateMinor: stop.estimateMinor,
      });
      trip.days[offset].visits.push(visit);
      if (stop.kind === 'meal') meals.push({ visitId: visit.visitId, meal: true });
    }
  }
  if (meals.length) trip.routeData = mergeData(undefined, { stops: meals });
  return validateTrip(trip);
}

// Build an allowlist from the schedule, never a clone of a trip or backup.
// Flag recognizable private labels as blanks so they can be replaced locally.
function reviewer(trip) {
  const words = value => value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const labels = new Set([
    trip.title, trip.planning?.notes, trip.wrapUp?.reflection,
    ...trip.participants.map(person => person.name),
    ...(trip.reservations ?? []).map(item => item.providerReference),
    ...trip.days.flatMap(day => day.visits.map(item => item.note)),
  ].filter(Boolean).map(words).filter(Boolean));
  const lengths = new Set([...labels].map(text => text.split(' ').length));
  function sensitive(text) {
    const tokens = words(text).split(' ');
    for (const length of lengths) {
      for (let i = 0; i <= tokens.length - length; i++) {
        const phrase = tokens.slice(i, i + length).join(' ');
        if ((phrase.length > 1 || tokens.length === 1) && labels.has(phrase)) return true;
      }
    }
    return false;
  }
  return (value, limit, optional = false) => {
    const text = templateLabel(value, limit, optional);
    if (text && sensitive(text)) {
      throw new TypeError('Remove personal names or private text before exporting.');
    }
    return text;
  };
}

export function templateDraft(trip) {
  const check = reviewer(trip);
  const safe = (text, length, optional) => {
    try { return check(text, length, optional); }
    catch { return ''; }
  };
  const meals = new Set(trip.routeData?.stops.filter(row => row.meal).map(row => row.visitId));
  let redacted = false;
  const days = trip.days.map(({ offset, visits }) => ({
    offset,
    stops: visits.map(visit => {
      const name = safe(visit.name, 200);
      const city = safe(visit.city, 150, true);
      if (!name || (!city && visit.city)) redacted = true;
      return { name, city, kind: meals.has(visit.visitId) ? 'meal' : 'visit' };
    }),
  }));
  return { days, redacted };
}

export function communityTemplate(trip, { title, attribution, days }) {
  const check = reviewer(trip);
  const draft = templateDraft(trip);
  if (days.length !== draft.days.length) throw new TypeError('Invalid itinerary template.');
  return validateTemplate({
    schemaVersion: 3, kind: 'itinerary-template',
    title: check(title, 150), attribution: check(attribution, 100),
    days: draft.days.map(({ offset, stops }) => {
      if (days[offset].length !== stops.length) throw new TypeError('Invalid itinerary template.');
      return { offset, stops: stops.flatMap(({ kind }, index) => {
        const stop = days[offset][index];
        if (stop === null) return [];
        return [{ kind, name: check(stop.name, 200), city: check(stop.city, 150, true) }];
      }) };
    }),
  });
}
