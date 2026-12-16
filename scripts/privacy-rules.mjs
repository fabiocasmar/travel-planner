const rules = [
  ['email', /[\w.+%-]+@[\w.-]+\.[a-z]{2,}/i],
  ['booking', /\b(?:reservation|booking|confirmation|pnr|record locator)(?:[ _-]?(?:code|number|id|ref(?:erence)?))?["']?\s*[:=#-]\s*["']?[\w-]{4,}/i],
  ['booking', /\b(?:reservation|booking|confirmation|pnr)\s+(?:code |number |ref )?(?=[a-z\d-]*\d)[a-z\d-]{5,}\b/i],
  ['private path', /(?:\/(?:Users|home)\/[^/\s]+\/|[a-z]:[\\/]Users[\\/]|file:\/\/\/)/i],
  ['credential', /(?:api[_-]?key|password|access[_-]?token|private[_-]?key|client[_-]?secret|authDomain|projectId)["']?\s*[:=]\s*["'][^"']+["']|-----BEGIN [\w ]*PRIVATE KEY-----|\b(?:AIza[\w-]{35}|gh[pors]_[\w]{30,})\b/i],
];

export function privateCategories(text) {
  return rules.filter(([, pattern]) => pattern.test(text)).map(([category]) => category);
}
