import { validateWeather } from '../domain/weather.mjs';
import { validateId } from '../domain/validation.mjs';

const localScope = () => location.protocol === 'file:' ? location.pathname : location.origin;
const key = (tripId, scope) => 'travel-planner:weather:v1:' + scope + ':' + validateId(tripId);
const context = stop => [stop.dayId, stop.date, stop.latitude, stop.longitude, stop.timeZone, stop.period];

function entries(store, id) {
  const data = JSON.parse(store.getItem(id) ?? '[]');
  if (!Array.isArray(data)) throw new TypeError('Invalid local weather data.');
  return data;
}

export function loadWeather(stop, store = localStorage, scope = localScope()) {
  const record = entries(store, key(stop.tripId, scope)).find(item => item.visitId === stop.visitId);
  if (!record || JSON.stringify(record.context) !== JSON.stringify(context(stop))) return null;
  return validateWeather(record.entry);
}

export function saveWeather(stop, entry, store = localStorage, scope = localScope()) {
  const id = key(stop.tripId, scope);
  const next = entries(store, id).filter(item => item.visitId !== stop.visitId);
  if (entry) next.push({ visitId: stop.visitId, context: context(stop), entry: validateWeather(entry) });
  if (next.length) store.setItem(id, JSON.stringify(next));
  else store.removeItem(id);
}

export function clearWeather(tripId, store = localStorage, scope = localScope()) {
  store.removeItem(key(tripId, scope));
}
