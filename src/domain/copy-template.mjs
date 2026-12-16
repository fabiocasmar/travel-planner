import { mergeData } from './route-data.mjs';
import { validateTemplate } from './template.mjs';
import { createTrip, createVisit, endDateFor, validateTrip } from './trips.mjs';

// Local files bypass the build's privacy check. Reject obvious contact or
// reservation details even when they appear inside an allowed label.
function publicLabel(value) {
  if (/\S+@\S+|(?:https?:\/\/|www\.)|(?:\d[\s().+-]*){9,}/i.test(value)
      || /\b(?:booking|reservation|confirmation|pnr)\s+(?=[a-z\d-]*\d)[a-z\d-]{5,}\b/i.test(value)
      || /\b(?:booking|reservation|confirmation|pnr)\s*(?:code|ref(?:erence)?|id|number)?\s*[:#=-]\s*[\w-]{4,}/i.test(value)) {
    throw new TypeError('Remove contact, link or booking details from the template before copying.');
  }
  return value.trim();
}

export function copyTemplate(input, { startDate, title, destination, participants }) {
  const template = validateTemplate(input);
  const importedTitle = publicLabel(template.title);
  const city = destination?.trim();
  const trip = createTrip({
    title: title?.trim() || importedTitle,
    startDate, endDate: endDateFor(startDate, template.days.length),
    currency: template.currency, participants, destinations: city ? [city] : [],
  });

  // Populate a new unsaved trip in one pass. A copy has no route edit history.
  const meals = [];
  for (const { offset, area, stops } of template.days) {
    const location = publicLabel(area);
    for (const stop of stops) {
      const visit = createVisit({
        name: publicLabel(stop.name), location, city, estimateMinor: stop.estimateMinor,
      });
      trip.days[offset].visits.push(visit);
      if (stop.kind === 'meal') meals.push({ visitId: visit.visitId, meal: true });
    }
  }
  if (meals.length) trip.routeData = mergeData(undefined, { stops: meals });
  return validateTrip(trip);
}
