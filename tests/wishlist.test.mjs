import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTrip, toBackup } from '../src/domain/trips.mjs';
import { confirmVisit } from '../src/domain/visits.mjs';
import {
  createPlace, duplicateOf, savePlace, publicPlace, addPlaceToTrip,
} from '../src/domain/wishlist.mjs';
import { createWishlistStorage } from '../src/storage/wishlist.mjs';

const draft = () => createPlace({
  name: 'Pier', city: 'Old Harbor', tags: ['Water', 'Fun'], privateNote: 'Keep this private',
  link: 'https://pier.example/confirm/hidden?utm_source=email#receipt',
});

test('a title-only place can be saved without a trip and requires a real name', () => {
  const item = createPlace({ name: '  Lighthouse  ' });
  assert.equal(item.name, 'Lighthouse');
  assert.ok(item.placeId);
  assert.deepEqual(publicPlace(item), { name: 'Lighthouse', city: '' });
  assert.deepEqual(savePlace([], item), [item]);
  for (const name of [' ', null, 'x'.repeat(201)]) assert.throws(() => createPlace({ name }));
});

test('links remain local data and private fields never reach a share preview or trip', () => {
  const item = draft();
  assert.equal(item.link, 'https://pier.example/confirm/hidden');
  assert.deepEqual(publicPlace(item), { name: 'Pier', city: 'Old Harbor' });
  const copied = addPlaceToTrip(createTrip({ title: 'Later' }), null, item);
  assert.doesNotMatch(JSON.stringify(toBackup(copied)), /private|pier\.example|hidden|utm_source|receipt|Water|Fun/i);
  assert.equal(copied.days[0].visits[0].note, '');
  for (const url of ['javascript:alert(1)', 'data:text/html,x', 'https:relative', 'http://unsafe.example',
    ['https://user', 'site.example'].join('@'), 'https://bad.example/line\nbreak']) {
    assert.throws(() => createPlace({ name: 'Pier', link: url }));
  }
  assert.throws(() => publicPlace({ ...item, name: item.link }));
  assert.throws(() => publicPlace({ ...item, city: 'site.example/confirm/token' }));
});

test('duplicates need an explicit choice and merging keeps distinct notes and tags', () => {
  const old = draft();
  const list = [old];
  const candidate = createPlace({
    name: 'PIER', city: 'old   harbor', tags: ['fun', 'Outer'], privateNote: 'Another note',
  });
  assert.equal(duplicateOf(list, candidate), old);
  assert.throws(() => savePlace(list, candidate));
  assert.deepEqual(list, [old]);
  const merged = savePlace(list, candidate, { decision: 'merge' });
  assert.equal(merged.length, 1);
  assert.equal(merged[0].placeId, old.placeId);
  assert.equal(merged[0].privateNote, 'Keep this private\nAnother note');
  assert.deepEqual(merged[0].tags, ['Water', 'Fun', 'Outer']);
  const two = savePlace(list, candidate, { decision: 'separate' });
  assert.equal(two.length, 2);
  assert.notEqual(two[0].placeId, two[1].placeId);
  const sameId = savePlace(list, old, { decision: 'separate' });
  assert.notEqual(sameId[0].placeId, sameId[1].placeId);
  assert.equal(duplicateOf(list, { ...candidate, city: 'Another town' }), undefined);
  const edited = savePlace(list, { ...old, name: 'New name' }, { editing: true });
  assert.equal(edited.length, 1);
  assert.equal(edited[0].name, 'New name');
  assert.equal(old.name, 'Pier');
});

test('the same place creates independent visits on relative and dated days, preserving past facts', () => {
  const place = draft();
  const idea = createTrip({ title: 'Possible journey' });
  const relative = addPlaceToTrip(idea, null, place);
  assert.equal(relative.days.length, 1);
  assert.equal(relative.days[0].date, '');
  assert.equal(relative.routeRevision, idea.routeRevision + 1);
  assert.equal(idea.days.length, 0);
  const source = createTrip({ title: 'A trip', startDate: '2032-01-20', endDate: '2032-01-21' });
  assert.throws(() => addPlaceToTrip(source, relative.days[0].dayId, place));
  const route = addPlaceToTrip(source, source.days[1].dayId, place);
  assert.equal(route.days[0].visits.length, 0);
  const stop = route.days[1].visits[0];
  assert.equal(stop.placeId, place.placeId);
  assert.equal(relative.days[0].visits[0].placeId, place.placeId);
  assert.notEqual(stop.visitId, relative.days[0].visits[0].visitId);
  const done = confirmVisit(route, stop.visitId, { actualDate: '2032-01-21' });
  const storage = createWishlistStorage(memory(), 'scope');
  storage.replace([], [place]);
  storage.replace([place], []);
  assert.deepEqual(storage.list(), []);
  assert.equal(done.visitFacts[0].visitId, stop.visitId);
  assert.equal(done.days[1].visits[0].name, 'Pier');
  assert.equal(relative.days[0].visits[0].name, 'Pier');
});

function memory() {
  const data = new Map();
  return {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
    removeItem: key => data.delete(key),
  };
}

test('storage isolates scopes, detects stale edits and rejects unreviewed data without overwriting notes', () => {
  const disk = memory();
  const store = createWishlistStorage(disk, 'first');
  const other = createWishlistStorage(disk, 'second');
  const item = draft();
  store.replace([], [item]);
  assert.deepEqual(other.list(), []);
  const loaded = createWishlistStorage(disk, 'first').list();
  loaded[0].tags.push('Changed');
  assert.deepEqual(store.list(), [item]);
  assert.throws(() => store.replace([], []));
  assert.throws(() => store.replace([item], [{ ...item, unexpected: true }]));
  assert.throws(() => store.replace([item], [item, item]));
  assert.deepEqual(store.list(), [item]);
  other.replace([], [item]);
  store.clear();
  assert.deepEqual(store.list(), []);
  assert.deepEqual(other.list(), [item]);
});
