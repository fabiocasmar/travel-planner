// The picker, import path, list and map use one mode vocabulary.
const definitions = [
  { id: 'walking', label: 'Walking', maps: 'walking', aliases: ['walk', 'on-foot'] },
  { id: 'vehicle', label: 'Vehicle', maps: 'driving', aliases: ['driving', 'drive', 'car', 'taxi'] },
  { id: 'cycling', label: 'Cycling', maps: 'bicycling', aliases: ['bike', 'bicycle', 'bicycling'] },
  { id: 'transit', label: 'Public transit', maps: 'transit', aliases: ['public-transport', 'public-transit'] },
  { id: 'subway', label: 'Subway', maps: 'transit', aliases: ['metro'] },
  { id: 'bus', label: 'Bus', maps: 'transit' },
  { id: 'train', label: 'Train', aliases: ['rail'] },
  { id: 'ferry', label: 'Ferry' },
  { id: 'cable-car', label: 'Cable car', aliases: ['cablecar'] },
];

export const modes = Object.freeze(definitions.map(({ id, label }) => Object.freeze({ id, label })));
const byName = new Map();
for (const entry of definitions) {
  for (const name of [entry.id, ...(entry.aliases ?? [])]) byName.set(name, entry);
}

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

export function normalizeMode(value) {
  const original = text(value);
  const key = original.toLowerCase().replace(/[\s_]+/g, '-');
  return byName.get(key)?.id ?? original;
}

// Read only the operator configured for this destination and exact mode.
// Never append trip details to a third-party operator page.
function operatorUrl(services, city, mode) {
  if (!city || !services || !Object.hasOwn(services, city)) return null;
  const local = services[city];
  if (!local || !Object.hasOwn(local, mode)) return null;
  return normalizeOperator(local[mode]);
}

function normalizeOperator(value) {
  const address = text(value);
  if (!/^https:\/\/[^/]/i.test(address) || /[\s\\\x00-\x1f\x7f]/.test(address)) return null;
  try {
    const url = new URL(address);
    return url.username || url.password ? null : url.href;
  } catch {
    return null;
  }
}

export function directions({ mode: input, origin, destination, city, services }) {
  const mode = normalizeMode(input);
  const entry = byName.get(mode);
  const label = entry?.label ?? (mode || 'No mode selected');
  const missing = warning => ({ mode, label, url: null, warning });
  if (!entry) return missing('Choose a supported travel mode.');
  if (!text(origin) || !text(destination)) return missing('Add locations for both stops to get directions.');

  if (!entry.maps) {
    const url = operatorUrl(services, text(city), mode);
    if (!url) return missing('Choose a destination and add a valid local operator link.');
    return { mode, label, url, warning: '' };
  }

  const params = new URLSearchParams({
    api: '1', origin: text(origin), destination: text(destination), travelmode: entry.maps,
  });
  const url = 'https://www.google.com/maps/dir/?' + params;
  const warning = entry.maps === 'transit' && mode !== 'transit'
    ? 'Transit directions may include other services. Check the route before leaving.'
    : '';
  return { mode, label, url, warning };
}

// Uploaded links must be reusable public pages, without account details,
// query strings, fragments, IP literals or local hostnames.
export function publicOperator(address) {
  if (typeof address !== 'string' || address.length > 2048 || /[?#]/.test(address)) return null;
  const href = normalizeOperator(address);
  if (!href) return null;
  const host = new URL(href).hostname;
  return /\.[a-z][a-z0-9-]+$/i.test(host) && !/\.(local|localhost|internal)$/i.test(host) ? href : null;
}
