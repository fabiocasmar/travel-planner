import { preferences as cache, privateValues as entries, pageSession } from './cloud-cache.mjs';
import { request } from './cloud.mjs';

// Keep the synchronous form readers in memory for the current owner page.
// Every mutation waits for the server to compare the previous revision.

export async function loadPrivate() {
  const current = pageSession();
  const result = await cache.read(request);
  if (current !== pageSession()) throw new Error('Session changed.');
  entries.clear();
  for (const row of result.entries) entries.set(row.key, row);
  return { key: result.draftKey, scope: result.draftScope };
}

export function readPrivate(key, fallback) {
  return structuredClone(entries.get(key)?.value ?? fallback);
}

export async function savePrivate(key, value) {
  const current = pageSession();
  const revision = entries.get(key)?.revision ?? null;
  const entry = await request({ action: 'putPrivate', key, revision, value });
  if (current !== pageSession()) throw new Error('Session changed.');
  entries.set(key, entry);
}
