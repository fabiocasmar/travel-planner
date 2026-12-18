// Literal UI calls include all three JavaScript quote styles. Computed
// labels are exercised separately against the values their producers emit.
export function explicitKeys(source) {
  const keys = [];
  for (const [, quote, raw] of source.matchAll(/\b(?:t|show)\(\s*(['"\x60])((?:\\.|(?!\1)[^\n\\])*)\1/g)) {
    if (quote === '\x60' && raw.includes('${')) continue;
    keys.push(raw.replace(/\\(['"\\\x60])/g, '$1'));
  }
  return keys;
}

// Include error and check arguments without closing punctuation, and
// sentence literals from blockers, warnings and draft feedback.
export function messages(source) {
  const errors = /(?:new (?:Type|Range)?Error\s*\(|\bcheck\([^;]*?,|\bmessage\s*=)\s*(['"\x60])((?:\\.|(?!\1)[^\n\\])+)\1\s*\)/g;
  const sentences = /(['"\x60])([A-Z](?:\\.|(?!\1)[^\n\\])*[.!?])\1/g;
  const keys = new Set();
  for (const pattern of [errors, sentences]) {
    for (const [, , raw] of source.matchAll(pattern)) keys.add(raw.replace(/\\(['"\\\x60])/g, '$1'));
  }
  return [...keys];
}
