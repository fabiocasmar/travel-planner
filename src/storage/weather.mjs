import { forecastEntry, forecastTarget, validateWeather } from '../domain/weather.mjs';
import { validateId } from '../domain/validation.mjs';

let privateStore;
export function usePrivateWeather(store) {
  privateStore = store;
}

const localScope = () => location.protocol === 'file:' ? location.pathname : location.origin;
const key = (tripId, scope) => privateStore ? 'weather-' + validateId(tripId)
  : 'travel-planner:weather:v1:' + scope + ':' + validateId(tripId);
const context = stop => [stop.dayId, stop.date, stop.latitude, stop.longitude, stop.timeZone, stop.period];

function entries(store, id) {
  if (privateStore) return privateStore.readPrivate(id, []);
  const data = JSON.parse(store.getItem(id) ?? '[]');
  if (!Array.isArray(data)) throw new TypeError('Invalid local weather data.');
  return data;
}

export function loadWeather(stop, store = privateStore ?? localStorage, scope = localScope()) {
  const record = entries(store, key(stop.tripId, scope)).find(item => item.visitId === stop.visitId);
  if (!record || JSON.stringify(record.context) !== JSON.stringify(context(stop))) return null;
  return validateWeather(record.entry);
}

// A valid manual reading takes priority, even when it is too old or dry
// for a rain comparison. Only the open panel can supply a fallback.
export function planningEntry(stop, readManual, readForecast) {
  let entry, unavailable = false;
  try { entry = readManual(stop); }
  catch { unavailable = true; }
  if (entry) return { source: 'manual', stop, entry };
  const forecast = readForecast?.(stop);
  if (!forecast && unavailable) throw new Error('Saved weather is unavailable. Reopen the trip and try again.');
  return forecast ?? null;
}

export function saveWeather(stop, entry, store = privateStore ?? localStorage, scope = localScope()) {
  const id = key(stop.tripId, scope);
  const next = entries(store, id).filter(item => item.visitId !== stop.visitId);
  if (entry) next.push({ visitId: stop.visitId, context: context(stop), entry: validateWeather(entry) });
  if (privateStore) return privateStore.savePrivate(id, next);
  if (next.length) store.setItem(id, JSON.stringify(next));
  else store.removeItem(id);
}

export function clearWeather(tripId, store = privateStore ?? localStorage, scope = localScope()) {
  // Private records are deleted with the trip in the same server transaction.
  if (!privateStore) store.removeItem(key(tripId, scope));
}

// A forecast belongs to one open panel. Its data never enters the
// manual record, local storage, a backup, a URL history or a trip write.
const oneHour = 3600000;
// Keep the labels the owner reviewed in this in-memory identity only.
// Two stops can produce the same rounded forecast request.
const forecastKey = stop => JSON.stringify([stop.tripId, stop.visitId, stop.name, stop.city, stop.time, ...context(stop)]);
// Only the cooldown timestamp is shared across this page. Language,
// trip and stop switches must not reset a provider's rate limit.
let retryAt = 0;

// Date.parse alone also accepts strings such as "1.5" on some engines.
// A canonical HTTP date must round-trip, including its weekday.
function retryDelay(header, now) {
  const fallback = 15 * 60000;
  if (/^\d+$/.test(header)) {
    const delay = Number(header) * 1000;
    return Number.isSafeInteger(delay) ? Math.max(60000, delay) : fallback;
  }
  if (!/^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(header)) return fallback;
  const date = new Date(header);
  return date.toUTCString() === header ? Math.max(60000, date.getTime() - now) : fallback;
}

export function forecastSession(request, clock = Date.now, timeout = 8000) {
  let approved, current, cached;
  function read(stop) {
    if (!cached || cached.key !== forecastKey(stop)) return null;
    const { entry, target, checkedAt } = cached;
    const now = clock();
    const elapsed = now - checkedAt;
    if (!entry || elapsed < 0 || elapsed >= oneHour || now >= target.epoch * 1000 + oneHour) {
      delete cached.entry;
      return { state: 'stale', checkedAt, target };
    }
    return { state: 'fresh', target, checkedAt, entry, age: Math.floor(elapsed / 60000) };
  }
  function review(stop) {
    approved = null;
    if (current || retryAt > clock() || read(stop)?.state === 'fresh') return null;
    const target = forecastTarget(stop, clock());
    if (target) approved = { key: forecastKey(stop), target };
    return target;
  }
  async function send(stop, target) {
    const consent = approved;
    approved = null;
    const key = forecastKey(stop);
    if (!consent || target !== consent.target || consent.key !== key || current || retryAt > clock()
        || target.epoch !== forecastTarget(stop, clock())?.epoch) return 'denied';
    const controller = current = new AbortController();
    const { signal } = controller;
    const stopped = new Promise(resolve => signal.addEventListener('abort', () => resolve(signal.reason), { once: true }));
    const timer = setTimeout(() => controller.abort('timeout'), timeout);
    const query = new URLSearchParams({
      latitude: target.latitude, longitude: target.longitude,
      hourly: 'apparent_temperature,wind_speed_10m,precipitation_probability',
      start_hour: target.utc, end_hour: target.utc, timeformat: 'unixtime',
    });
    async function load() {
      const response = await request('https://api.open-meteo.com/v1/forecast?' + query, {
        signal, mode: 'cors', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store',
      });
      if (signal.aborted) return signal.reason;
      if (response.status === 429) {
        const now = clock();
        retryAt = Math.max(retryAt, now + retryDelay(response.headers.get('Retry-After'), now));
        return 'limited';
      }
      if (!response.ok) return 'failed';
      const body = await response.json();
      if (signal.aborted || current !== controller) return 'revoked';
      const checkedAt = clock();
      const entry = forecastEntry(body, target, checkedAt);
      if (target.epoch !== forecastTarget(stop, checkedAt)?.epoch) return 'failed';
      cached = { key, target, checkedAt, entry };
      return 'fresh';
    }
    try { return await Promise.race([load(), stopped]); }
    catch { return signal.aborted ? signal.reason : 'failed'; }
    finally {
      clearTimeout(timer);
      if (current === controller) current = null;
    }
  }
  function forget() {
    approved = cached = null;
    current?.abort('revoked');
    current = null;
  }
  return { review, send, read, forget, limited: () => retryAt > clock() };
}
