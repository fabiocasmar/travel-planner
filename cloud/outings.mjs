import { requireFields, requiredText, validateId } from '../src/domain/validation.mjs';
import { endDateFor } from '../src/domain/trips.mjs';
import { periods, validateWeather } from '../src/domain/weather.mjs';
import { publicOperator } from '../src/domain/transport.mjs';

function check(valid) {
  if (!valid) throw new TypeError('Invalid private outing details.');
}

export function validateOuting(key, value) {
  const match = /^(operators|weather)-(.+)$/.exec(key);
  check(match && Array.isArray(value));
  validateId(match[2]);
  const seen = new Set();
  return value.map(row => {
    if (match[1] === 'operators') {
      requireFields(row, ['city', 'mode', 'address']);
      const city = requiredText(row.city, 150);
      const mode = row.mode;
      const id = JSON.stringify([city, mode]);
      const address = publicOperator(row.address);
      check(address && !seen.has(id) && ['train', 'ferry', 'cable-car'].includes(mode));
      seen.add(id);
      return { city, mode, address };
    }
    requireFields(row, ['visitId', 'context', 'entry']);
    const { visitId, context, entry } = row;
    check(!seen.has(validateId(visitId)) && Array.isArray(context) && context.length === 6);
    seen.add(visitId);
    const [day, date, latitude, longitude, zone, period] = context;
    validateId(day);
    check(endDateFor(date, 1) === date && Number.isFinite(latitude) && Math.abs(latitude) <= 90
      && Number.isFinite(longitude) && Math.abs(longitude) <= 180);
    new Intl.DateTimeFormat('en', { timeZone: requiredText(zone, 100) });
    validateWeather(entry);
    check(period === '' || (periods.includes(period) && period === entry.period));
    return row;
  });
}
