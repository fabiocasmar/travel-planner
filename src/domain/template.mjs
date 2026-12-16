import { requiredText, requireFields } from './validation.mjs';

function check(condition) {
  if (!condition) throw new TypeError('Invalid itinerary template.');
}

// Both the package builder and the local preview accept the same JSON shape.
export function validateTemplate(value) {
  requireFields(value, ['schemaVersion', 'kind', 'title', 'currency', 'exampleOnly', 'days']);
  check(value.kind === 'itinerary-template' && value.schemaVersion === 1 && value.exampleOnly === true);
  requiredText(value.title, 150);
  check(Intl.supportedValuesOf('currency').includes(value.currency));
  check(Array.isArray(value.days) && value.days.length > 0);
  for (const [offset, day] of value.days.entries()) {
    requireFields(day, ['offset', 'area', 'stops']);
    check(day.offset === offset && Array.isArray(day.stops));
    requiredText(day.area, 150);
    for (const stop of day.stops) {
      requireFields(stop, ['kind', 'name', 'estimateMinor']);
      check(['visit', 'meal'].includes(stop.kind));
      requiredText(stop.name, 200);
      check(Number.isSafeInteger(stop.estimateMinor) && stop.estimateMinor >= 0);
    }
  }
  return value;
}
