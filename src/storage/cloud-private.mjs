import { request } from './cloud.mjs';

// Keep the synchronous form readers in memory for the current owner page.
// Every mutation waits for the server to compare the previous revision.
let entries = new Map();

export async function loadPrivate() {
  const result = await request({ action: 'private' });
  entries = new Map(result.entries.map(row => [row.key, row]));
  return { key: result.draftKey, scope: result.draftScope };
}

export function readPrivate(key, fallback) {
  return structuredClone(entries.get(key)?.value ?? fallback);
}

export async function savePrivate(key, value) {
  const revision = entries.get(key)?.revision ?? null;
  const entry = await request({ action: 'putPrivate', key, revision, value });
  entries.set(key, entry);
}
