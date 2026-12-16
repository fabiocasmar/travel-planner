import { requiredText } from './validation.mjs';

// Each option is a separate consent boundary. A budget preference describes a
// range or habit and does not set the trip budget or post a transaction.
export const preferenceLabels = Object.freeze({
  departureCity: 'Departure city',
  departureAirports: 'Departure airports',
  language: 'Language',
  homeCurrency: 'Home currency',
  typicalBudget: 'Typical budget',
  interests: 'Interests',
  meals: 'Meals',
  accommodation: 'Accommodation',
  transport: 'Transport',
  pace: 'Pace',
  accessibility: 'Accessibility',
  weatherComfort: 'Weather comfort',
  packing: 'Packing preferences',
  ageRanges: 'Age ranges',
  restWindows: 'Rest windows',
  cashAvailabilityDates: 'Cash availability dates',
  familySuggestions: 'Enable family suggestions',
});

function checkCashDates(text) {
  const dates = text.split(',').map(part => part.trim());
  for (const date of dates) {
    const day = new Date(date);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(day.getTime())
        || day.toISOString().slice(0, 10) !== date) {
      throw new TypeError('Enter cash availability dates as YYYY-MM-DD, separated by commas.');
    }
  }
}

export function normalizePreferences(input) {
  if (!input || Object.getPrototypeOf(input) !== Object.prototype) {
    throw new TypeError('Expected a preference record.');
  }
  const result = {};
  for (const [key, raw] of Object.entries(input)) {
    if (!Object.hasOwn(preferenceLabels, key)) throw new TypeError('Unknown preference.');
    if (key === 'familySuggestions') {
      if (typeof raw !== 'boolean') throw new TypeError('Invalid preference switch.');
      if (raw) result[key] = true;
      continue;
    }
    if (typeof raw === 'string' && !raw.trim()) continue;
    let value = requiredText(raw, 500);
    if (key === 'homeCurrency') {
      value = value.toUpperCase();
      if (!Intl.supportedValuesOf('currency').includes(value)) {
        throw new TypeError('Choose a valid three-letter home currency.');
      }
    }
    if (key === 'cashAvailabilityDates') checkCashDates(value);
    result[key] = value;
  }
  return result;
}

export function selectPreferences(profile, keys) {
  const fields = normalizePreferences(profile);
  const selected = {};
  for (const key of keys) {
    if (!Object.hasOwn(fields, key)) throw new TypeError('Preference was not in the preview.');
    selected[key] = fields[key];
  }
  return selected;
}
