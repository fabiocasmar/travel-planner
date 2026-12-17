import { preferences as cache } from './cloud-cache.mjs';
import { request } from './cloud.mjs';

// Keep the synchronous form readers in memory for the current owner page.
// Every mutation waits for the server to compare the previous revision.
let entries = new Map();

export async function loadPrivate() {
  const result = await cache.read(request);
  entries = new Map(result.entries.map(row => [row.key, row]));
}

export function readPrivate(key, fallback) {
  return structuredClone(entries.get(key)?.value ?? fallback);
}

export async function savePrivate(key, value) {
  const revision = entries.get(key)?.revision ?? null;
  const entry = await request({ action: 'putPrivate', key, revision, value });
  entries.set(key, entry);
}
