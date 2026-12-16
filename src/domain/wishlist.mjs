import { addVisit, updateTrip } from './trips.mjs';
import { requiredText, requireFields, validateId } from './validation.mjs';

function text(value = '', limit) {
  if (typeof value !== 'string' || value.length > limit) throw new TypeError('Check the wishlist fields.');
  return value.trim();
}

// A stored URL is inert text. Query strings and fragments never enter storage.
function localLink(input) {
  const link = text(input, 2048);
  if (!link) return '';
  const url = URL.parse(link);
  if (!/^https:\/\/[^/]/i.test(link) || /[\s\\\x00-\x1f\x7f]/.test(link)
      || !url || url.username || url.password) throw new TypeError('Use a public HTTPS address.');
  url.search = '';
  url.hash = '';
  if (url.href.length > 2048) throw new TypeError('Choose a shorter public link.');
  return url.href;
}

const key = value => value.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ');

function uniqueTags(tags) {
  if (!Array.isArray(tags)) throw new TypeError('Enter a list of tags.');
  const unique = new Map();
  for (const value of tags) {
    const tag = requiredText(value, 80);
    if (!unique.has(key(tag))) unique.set(key(tag), tag);
  }
  if (unique.size > 60) throw new TypeError('Keep up to 60 tags per place.');
  return [...unique.values()];
}

export function createPlace(input) {
  return {
    placeId: validateId(input.placeId ?? crypto.randomUUID()),
    name: requiredText(input.name, 200),
    city: text(input.city, 150),
    link: localLink(input.link),
    tags: uniqueTags(input.tags ?? []),
    privateNote: text(input.privateNote, 4000),
  };
}

export function validateWishlist(items) {
  if (!Array.isArray(items)) throw new TypeError('Invalid wishlist.');
  const seen = new Set();
  for (const item of items) {
    const fields = ['placeId', 'name', 'city', 'link', 'tags', 'privateNote'];
    requireFields(item, fields);
    const clean = createPlace(item);
    if (seen.has(item.placeId) || fields.some(field => JSON.stringify(clean[field]) !== JSON.stringify(item[field]))) {
      throw new TypeError('Invalid wishlist entry.');
    }
    seen.add(item.placeId);
  }
  return items;
}

export function duplicateOf(items, candidate) {
  return items.find(item => item.placeId === candidate.placeId)
    ?? items.find(item => key(item.name) === key(candidate.name)
      && (!item.city || !candidate.city || key(item.city) === key(candidate.city)));
}

export function savePlace(items, candidate, { editing = false, decision } = {}) {
  const others = editing ? items.filter(item => item.placeId !== candidate.placeId) : items;
  const match = duplicateOf(others, candidate);
  if (!match) return [...others, candidate];
  if (decision === 'separate') {
    const freshId = match.placeId === candidate.placeId ? crypto.randomUUID() : candidate.placeId;
    return [...others, { ...candidate, placeId: freshId }];
  }
  if (decision !== 'merge') throw new TypeError('Choose whether to merge these places.');
  const notes = new Set([match.privateNote, candidate.privateNote].filter(Boolean));
  const merged = createPlace({
    ...match, city: match.city || candidate.city, link: match.link || candidate.link,
    tags: [...match.tags, ...candidate.tags], privateNote: [...notes].join('\n'),
  });
  return others.map(item => item === match ? merged : item);
}

// Share and assistant previews use only these labels. Never pass a raw entry.
export function publicPlace(place) {
  const name = requiredText(place.name, 200);
  const city = text(place.city, 150);
  if ([name, city].some(value => /(?:[a-z]+:\/\/|www\.|\.[a-z]{2,}[/?#]|[?&]utm_)/i.test(value))) {
    throw new TypeError('Remove links from the place name and city before sharing.');
  }
  return { name, city };
}

export function addPlaceToTrip(trip, dayId, place) {
  let target = trip;
  if (!trip.days.length && !trip.startDate && dayId === null) {
    // Adding the first relative day and its stop is one atomic route change.
    const { days } = updateTrip(trip, { relativeDays: 1 });
    target = { ...trip, days };
    dayId = days[0].dayId;
  }
  return addVisit(target, dayId, { placeId: validateId(place.placeId), ...publicPlace(place) });
}
