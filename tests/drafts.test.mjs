import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { openDrafts } from '../src/storage/cloud-drafts.mjs';

const owner = randomBytes(32).toString('base64');
const draft = { kind: 'trip', tripId: 'trip-private', revision: 3,
  fields: [{ name: 'title', label: 'Trip name', value: 'Private title' }] };

function tab() {
  const data = new Map();
  return { data, getItem: key => data.get(key), setItem: (key, value) => data.set(key, value),
    removeItem: key => data.delete(key) };
}

test('one bounded, encrypted tab record survives a new session only for this owner', async () => {
  const storage = tab();
  const store = await openDrafts(owner, storage);
  await store.put(draft);
  const first = [...storage.data.values()][0];
  await store.put(draft);
  assert.equal(storage.data.size, 1);
  assert.ok([...storage.data.values()][0] !== first);
  for (const text of [owner, 'trip-private', 'Private title']) assert.ok(!JSON.stringify([...storage.data]).includes(text));
  const other = await openDrafts(randomBytes(32).toString('base64'), storage);
  assert.equal(await other.read(), null);
  other.clear();
  assert.deepEqual(await (await openDrafts(owner, storage)).read(), draft);
  await assert.rejects(store.put({ ...draft, fields: [{ name: 'title', label: 'Trip name', value: 'a'.repeat(40000) }] }));
  assert.deepEqual(await store.read(), draft);
});

test('a rotated owner key discards its old slot without touching another owner', async () => {
  const storage = tab();
  const scope = randomBytes(32).toString('base64');
  const other = await openDrafts(randomBytes(32).toString('base64'), storage);
  const first = await openDrafts(owner, storage, Date.now, scope);
  await other.put(draft);
  await first.put(draft);
  const afterSignOut = await openDrafts(randomBytes(32).toString('base64'), storage, Date.now, scope);
  assert.equal(await afterSignOut.read(), null);
  assert.equal(await first.read(), null);
  assert.deepEqual(await other.read(), draft);
  assert.equal(storage.data.size, 1);
});

test('latest input wins over slower encryption and cancellation invalidates in-flight writes', async () => {
  const storage = tab();
  const store = await openDrafts(owner, storage);
  const initial = store.put(draft);
  const final = { ...draft, revision: 4 };
  await store.put(final);
  await initial;
  assert.deepEqual(await store.read(), final);
  const pending = store.put(draft);
  store.clear();
  await pending;
  assert.equal(storage.data.size, 0);
});

test('reading never extends the lifetime and expired or tampered data is removed', async () => {
  const storage = tab();
  let time = 100;
  const store = await openDrafts(owner, storage, () => time);
  await store.put(draft);
  time += 30 * 60000 - 1;
  assert.deepEqual(await store.read(), draft);
  time++;
  assert.equal(await store.read(), null);
  assert.equal(storage.data.size, 0);
  await store.put(draft);
  const [key, value] = [...storage.data][0];
  const tampered = value.slice(0, 20) + (value[20] === 'a' ? 'b' : 'a') + value.slice(21);
  for (const damaged of [tampered, value.slice(0, 16), 'x'.repeat(60000)]) {
    storage.setItem(key, damaged);
    assert.equal(await store.read(), null);
    assert.equal(storage.data.size, 0);
  }
});
