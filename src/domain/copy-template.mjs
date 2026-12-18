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
        name: publicLabel(stop.name), location, city: stop.city?.trim() || city, estimateMinor: stop.estimateMinor,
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
function reviewer(trip, preclear) {
  const words = value => value.normalize('NFKC').replace(/[\u00ad\u200c\u200d]/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const labels = new Set([
    ...trip.participants.map(person => person.name),
    ...(trip.reservations ?? []).map(item => item.providerReference),
  ].filter(Boolean).map(words).filter(Boolean));
  const exact = new Set();
  // A title can be an automatically assigned city. Short notes such as
  // “lunch” should not suppress a longer place name. These are hints for
  // the editable draft. Names and references stay blocked after review.
  if (preclear) {
    const visits = trip.days.flatMap(day => day.visits);
    const title = words(trip.title);
    if (![...trip.destinations, ...visits.map(visit => visit.city)].some(place => words(place) === title)) {
      labels.add(title);
    }
    for (const note of [trip.planning?.notes, trip.wrapUp?.reflection, ...visits.map(visit => visit.note)]) {
      if (!note) continue;
      const phrase = words(note);
      if (phrase.includes(' ')) labels.add(phrase);
      else if (phrase) exact.add(phrase);
    }
  }
  const lengths = new Set([...labels].map(text => text.split(' ').length));
  function sensitive(text) {
    const key = words(text);
    if (exact.has(key)) return true;
    const tokens = key.split(' ');
    for (const length of lengths) {
      for (let i = 0; i <= tokens.length - length; i++) {
        const phrase = tokens.slice(i, i + length).join(' ');
        if ((phrase.length > 1 || tokens.length === 1) && labels.has(phrase)) return true;
      }
    }
    return false;
  }
  return (value, limit, optional = false) => {
    const text = templateLabel(value, limit, optional, 'export');
    if (text && sensitive(text)) {
      throw new TypeError('Remove personal names or private text before exporting.');
    }
    return text;
  };
}

export function templateDraft(trip, { preclear = true } = {}) {
  const check = reviewer(trip, preclear);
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

export function communityTemplate(trip, { title, attribution, days }, { reviewed = false } = {}) {
  const check = reviewer(trip, !reviewed);
  const draft = templateDraft(trip);
  if (days.length !== draft.days.length) throw new TypeError('Invalid itinerary template.');
  // Identify the original schedule position, even after excluded stops.
  // Never include a rejected value in the error or its field description.
  function label(field, value, limit, offset, index) {
    try { return check(value, limit, field === 'city'); }
    catch (error) {
      error.templateField = offset === undefined ? { field } : { field, offset, index };
      throw error;
    }
  }
  return validateTemplate({
    schemaVersion: 3, kind: 'itinerary-template',
    title: label('title', title, 150), attribution: label('attribution', attribution, 100),
    days: draft.days.map(({ offset, stops }) => {
      if (days[offset].length !== stops.length) throw new TypeError('Invalid itinerary template.');
      return { offset, stops: stops.flatMap(({ kind }, index) => {
        const stop = days[offset][index];
        if (stop === null) return [];
        return [{ kind, name: label('name', stop.name, 200, offset, index),
          city: label('city', stop.city, 150, offset, index) }];
      }) };
    }),
  });
}
