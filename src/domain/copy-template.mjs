import { requireFields, requiredText } from './validation.mjs';
import { mergeData } from './route-data.mjs';
import { validateTemplate } from './template.mjs';
import { createTrip, createVisit, endDateFor, validateTrip } from './trips.mjs';

export function hasContactDetails(value) {
  if (/\S+@\S+|(?:https?:\/\/|www\.)/i.test(value)) return true;
  // Don't join digits across complete calendar dates. Keep the delimiters
  // so a neighboring phone number is still tested in its entirety.
  const text = value.replace(/(?<![\d+-])\b\d{4}-\d{2}-\d{2}\b(?!-\d)/g, date => {
    const instant = new Date(date + 'T00:00:00Z');
    return Number.isFinite(instant.getTime()) && instant.toISOString().startsWith(date) ? 'date' : date;
  });
  return /(?:\d[\s().+-]*){9,}/.test(text);
}

// Local files bypass the build's privacy check. Reject obvious contact or
// reservation details even when they appear inside an allowed label.
export function publicLabel(value) {
  if (hasContactDetails(value)
      || /\b(?:booking|reservation|confirmation|pnr)\s+(?=[a-z\d-]*\d)[a-z\d-]{5,}\b/i.test(value)
      || /\b(?:booking|reservation|confirmation|pnr)\s*(?:code|ref(?:erence)?|id|number)?\s*[:#=-]\s*[\w-]{4,}/i.test(value)) {
    throw new TypeError('Remove contact, link or booking details from the template before copying.');
  }
  return value.trim();
}

// Version 1 is the priced fictional example. Version 2 accepts places only.
export function validateCopy(input) {
  if (input?.schemaVersion !== 2) return validateTemplate(input);
  requireFields(input, ['schemaVersion', 'kind', 'title', 'days']);
  if (input.kind !== 'itinerary-template' || input.title !== 'Saved itinerary' ||
      !Array.isArray(input.days) || !input.days.length || input.days.length > 36600) {
    throw new TypeError('Invalid place template.');
  }
  for (const [i, day] of input.days.entries()) {
    requireFields(day, ['offset', 'stops']);
    if (day.offset !== i || !Array.isArray(day.stops)) throw new TypeError('Invalid day order.');
    for (const stop of day.stops) {
      requireFields(stop, ['kind', 'name', 'city']);
      if (!['meal', 'visit'].includes(stop.kind) || typeof stop.city !== 'string' || stop.city.length > 150) {
        throw new TypeError('Invalid place.');
      }
      publicLabel(requiredText(stop.name, 200));
      publicLabel(stop.city);
    }
  }
  return input;
}

export function copyTemplate(input, { startDate, title, destination, participants }) {
  const template = validateCopy(input);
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
