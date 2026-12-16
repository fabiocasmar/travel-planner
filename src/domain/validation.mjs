// Stable record keys must work as both object keys and single path segments.
export function validateId(id) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(id)
      || ['__proto__', 'constructor', 'prototype'].includes(id)) {
    throw new TypeError('Invalid record ID.');
  }
  return id;
}

export function requiredText(value, maxLength) {
  if (typeof value !== 'string' || value.length > maxLength || !value.trim()) {
    throw new TypeError('Invalid text field.');
  }
  return value.trim();
}

export function requireFields(record, fields) {
  if (!record || typeof record !== 'object' || Array.isArray(record)
      || Object.keys(record).length !== fields.length
      || fields.some(field => !Object.hasOwn(record, field))) {
    throw new TypeError('Unexpected record fields.');
  }
}

// Firestore orders map keys independently of the browser. Preserve array order
// and reject non-JSON values when comparing a revision or reviewed candidate.
export function canonical(value) {
  const check = valid => {
    if (!valid) throw new TypeError('Invalid proposal.');
  };
  return JSON.stringify(value, (_, item) => {
    if (item && typeof item === 'object') {
      if (Array.isArray(item)) return item;
      check(Object.getPrototypeOf(item) === Object.prototype);
      return Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]]));
    }
    check(item === null || ['string', 'boolean'].includes(typeof item) || Number.isFinite(item));
    return item;
  });
}
