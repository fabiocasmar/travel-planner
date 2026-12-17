import { collectionCache } from './cloud-cache.mjs';
import { request } from './cloud.mjs';

// Keep the synchronous form readers in memory for the current owner page.
// Every mutation waits for the server to compare the previous revision.
const cache = collectionCache('private', 'entries');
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
  // The server will include this change in the next delta from the last
  // complete snapshot. A superseded read cannot replace a confirmed save.
  cache.cancelRead();
  entries.set(key, entry);
}
