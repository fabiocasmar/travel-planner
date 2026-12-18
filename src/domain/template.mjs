import { requireFields } from './validation.mjs';

function check(condition, message = 'Invalid itinerary template.') {
  if (!condition) throw new TypeError(message);
}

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

function privacyError(action) {
  return new TypeError(action === 'export' ? 'Remove contact, link or booking details before exporting.'
    : 'Remove contact, link or booking details from the template before copying.');
}

// Local files bypass the build's privacy check. Reject obvious contact or
// reservation details even when they appear inside an allowed label.
export function publicLabel(value, action = 'copy') {
  if (hasContactDetails(value)
      || /\b(?:booking|reservation|confirmation|pnr)\s+(?=[a-z\d-]*\d)[a-z\d-]{5,}\b/i.test(value)
      || /\b(?:booking|reservation|confirmation|pnr)\s*(?:code|ref(?:erence)?|id|number)?\s*[:#=-]\s*[\w-]{4,}/i.test(value)) {
    throw privacyError(action);
  }
  return value.trim();
}

// All public labels are text, including credit. No link, markup or file
// contents are interpreted. Screen the normalized form without rewriting it.
export function templateLabel(value, limit, optional = false, action = 'copy') {
  check(typeof value === 'string');
  check(value.length <= limit, action === 'export' ? 'Shorten this public label before exporting.' : undefined);
  // Preserve joiners and soft hyphens in the returned label. Remove them
  // from the comparison so they cannot split a URL or private reference.
  const plain = value.normalize('NFKC').replace(/[\u00ad\u200c\u200d]/gu, '');
  check(plain.trim() || (optional && !value.trim()), action === 'export' ? 'Enter a public label with visible text.' : undefined);
  if (/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(plain)
      || /@|[a-z]+:\/\/|\b(?:mailto|javascript|tel|data|file|https?):|\b[\w-]+[.][a-z]{2,}\b/i.test(plain)
      || /\b(?:booking|reservation|confirmation|pnr|record locator|reserva|confirmación|passport|pasaporte)\b[ #:=_-]+.*\d/iu.test(plain)
      || /\b(?:api[ _-]?key|password|access[ _-]?token|secret|contraseña)\s*[:=]/iu.test(plain)
      || /\b(?:PNR|record locator|booking code|confirmation code)\s+[a-z0-9-]{4,}\b/i.test(plain)
      || /\b(?:address|dirección|room|habitación)\s*[:#]/iu.test(plain)
      || /\b\d{1,6}\s+[\p{L} .'-]{1,80}\b(?:street|road|avenue|boulevard|lane|drive|court|st|rd|ave|blvd|ln|ct)\b/iu.test(plain)
      || /\b(?:calle|avenida|paseo|carrera)\s+[\p{L} .'-]{1,80}\d/iu.test(plain)
      || /\b\d{1,4}[./-]\d{1,2}[./-]\d{1,4}\b/u.test(plain)
      || /(?:^|\s)(?:[a-z]:[\\/]|\/(?:users|home|private|var|tmp)\/)/iu.test(plain)
      || plain.replace(/\P{Nd}/gu, '').length >= 7) {
    throw privacyError(action);
  }
  publicLabel(plain, action);
  return value.trim();
}

export function validateTemplate(value) {
  const version = value?.schemaVersion;
  check(value?.kind === 'itinerary-template' && [1, 2, 3].includes(version));
  const priced = version === 1;
  requireFields(value, ['schemaVersion', 'kind', 'title', 'days',
    ...(priced ? ['currency', 'exampleOnly'] : version === 3 ? ['attribution'] : [])]);
  templateLabel(value.title, 150);
  if (priced) check(value.exampleOnly === true && Intl.supportedValuesOf('currency').includes(value.currency));
  if (version === 2) check(value.title === 'Saved itinerary');
  if (version === 3) templateLabel(value.attribution, 100);
  check(Array.isArray(value.days) && value.days.length > 0 && value.days.length <= 36600);
  let count = 0;
  for (const [offset, day] of value.days.entries()) {
    requireFields(day, priced ? ['offset', 'area', 'stops'] : ['offset', 'stops']);
    check(day.offset === offset && Array.isArray(day.stops));
    if (priced) templateLabel(day.area, 150);
    for (const stop of day.stops) {
      requireFields(stop, ['kind', 'name', priced ? 'estimateMinor' : 'city']);
      check(['visit', 'meal'].includes(stop.kind));
      templateLabel(stop.name, 200);
      if (priced) check(Number.isSafeInteger(stop.estimateMinor) && stop.estimateMinor >= 0);
      else templateLabel(stop.city, 150, true);
      count++;
    }
  }
  check(version !== 3 || count > 0);
  return value;
}

// JSON.parse keeps only the final occurrence of a key. Reject repeated
// fields, including escaped spellings, before accepting any file as public.
export function parseTemplate(text) {
  const data = JSON.parse(text);
  const objects = [];
  for (const [token] of text.matchAll(/"(?:[^"\\]|\\.)*"\s*:?|[{}]/g)) {
    if (token === '{') objects.push(new Set());
    else if (token === '}') objects.pop();
    else if (token.endsWith(':')) {
      const name = JSON.parse(token.slice(0, -1));
      check(!objects.at(-1).has(name));
      objects.at(-1).add(name);
    }
  }
  validateTemplate(data);
  // Normalize only this freshly parsed object. A blank city inherits the
  // destination selected at import, even for files written by hand.
  if (data.schemaVersion !== 1) {
    for (const day of data.days) for (const stop of day.stops) stop.city = stop.city.trim();
  }
  return data;
}
