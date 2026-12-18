import assert from 'node:assert/strict';
import test from 'node:test';
import { webkit } from 'playwright-core';
import { updateTrip } from '../../src/domain/trips.mjs';
import { planner } from '../../src/i18n/planner.mjs';
import { openDrafts } from '../../src/storage/cloud-drafts.mjs';
import { setup } from './helpers/owner-page.mjs';

const label = 'Destinations · one per line';
const destinations = ['Portland, Oregon', 'Paris, France'];

async function recoverOlderDraft(t, value, changes) {
  const { page, trip, db, url, click, control, saved, writes } = await setup(t);
  const current = await db.saveTrip(updateTrip(trip, { destinations }), trip.revision);
  const latest = changes ? await db.saveTrip(updateTrip(current, changes), current.revision) : current;
  const entries = new Map();
  const drafts = await openDrafts(control.draftKey, { setItem: (key, value) => entries.set(key, value) },
    Date.now, control.draftScope);
  const base = [{ name: 'title', label: 'Trip name', value: trip.title },
    { name: 'destinations', label: 'Destinations', value: destinations.join(', ') }];
  await drafts.put({ kind: 'trip', tripId: trip.tripId, revision: current.revision, idea: false,
    base, fields: [{ ...base[0], value: 'Terraces' }, { ...base[1], value }] });
  await page.addInitScript(([key, value]) => {
    if (!sessionStorage.getItem(key)) sessionStorage.setItem(key, value);
  }, [...entries][0]);
  await page.goto(url);
  await click(changes ? 'Compare changes' : 'Recover draft');
  if (changes) await page.getByRole('table', { name: 'Review changes' }).waitFor();
  return { page, click, saved, writes, latest, load: () => db.loadTrip(trip.tripId) };
}

for (const [change, expected] of [
  ['unchanged', destinations], ['appended', [...destinations, 'Rome']],
  ['inserted', ['Bay', destinations[0], 'Rome', destinations[1]]],
]) test('an older draft preserves ' + change + ' destinations joined with commas', async t => {
  const { page, click, load } = await recoverOlderDraft(t, expected.join(', '));
  assert.equal(await page.getByLabel(label, { exact: true }).inputValue(), expected.join('\n'));
  await click('Save changes');
  await page.getByRole('heading', { level: 1, name: 'Terraces' }).waitFor();
  assert.deepEqual((await load()).destinations, expected);
});

test('an ambiguous older destination list needs explicit review even after another draft save', async t => {
  const { page, click, load } = await recoverOlderDraft(t, 'Portland, Maine, Paris, France');
  const check = page.getByLabel('I checked the recovered destinations, one per line.');
  const field = page.getByLabel(label, { exact: true });
  assert.equal(await field.inputValue(), 'Portland\nMaine\nParis, France');
  assert.ok(await check.isVisible());
  await click('Save changes');
  assert.deepEqual((await load()).destinations, destinations);
  await field.fill('Portland, Maine\nParis, France');
  await page.getByText(/Draft saved in this tab/).waitFor();
  await page.reload();
  await click('Recover draft');
  assert.equal(await field.inputValue(), 'Portland, Maine\nParis, France');
  await check.check();
  await click('Save changes');
  await page.getByRole('heading', { level: 1, name: 'Terraces' }).waitFor();
  assert.deepEqual((await load()).destinations, ['Portland, Maine', 'Paris, France']);
});

test('an older destination edit preserves known names across an unrelated revision', async t => {
  const expected = [...destinations, 'Rome'];
  const { page, click, load, writes, latest } = await recoverOlderDraft(t, expected.join(', '), { budgetMinor: 3500 });
  assert.equal(await page.getByLabel(/Use mine for Destinations/).count(), 0);
  await click('Reapply reviewed changes');
  assert.equal(await page.getByLabel(label, { exact: true }).inputValue(), expected.join('\n'));
  assert.equal(await page.getByLabel(/I checked the recovered destinations/).count(), 0);
  await click('Save changes');
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  const result = await load();
  assert.deepEqual(result.destinations, expected);
  assert.equal(result.budgetMinor, 3500);
  assert.deepEqual(writes().map(write => write.expectedRevision), [latest.revision]);
});

test('Use mine preserves older compound names when the server reordered the same destinations', async t => {
  const expected = [...destinations, 'Rome'];
  const { page, click, load } = await recoverOlderDraft(t, expected.join(', '), { destinations: [...destinations].reverse() });
  await page.getByLabel(/Use mine for Destinations/).check();
  await click('Reapply reviewed changes');
  await click('Save changes');
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  assert.deepEqual((await load()).destinations, expected);
});

test('keeping a newer destination list does not ask for confirmation of rejected draft names', async t => {
  const { page, click, load } = await recoverOlderDraft(t, 'Portland, Maine, Paris, France', { destinations: ['Pier'] });
  assert.ok(await page.getByLabel(/Use mine for Destinations/).isVisible());
  await click('Reapply reviewed changes');
  await click('Save changes');
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  const result = await load();
  assert.equal(result.title, 'Terraces');
  assert.deepEqual(result.destinations, ['Pier']);
});

for (const [source, remote, recovered] of [
  ['one known compound name', [destinations[0], 'Rome, Italy'], 'Portland, Oregon\nParis\nFrance\nBay'],
  ['only simple names', ['Harbor'], 'Portland\nOregon\nParis\nFrance\nBay'],
]) test('an older destination conflict with ' + source + ' requires review through another recovery', async t => {
  const expected = [...destinations, 'Bay'];
  const { page, click, saved, writes, load, latest } = await recoverOlderDraft(t, expected.join(', '), { destinations: remote });
  await page.getByLabel(/Use mine for Destinations/).check();
  await click('Reapply reviewed changes');
  const field = page.getByLabel(label, { exact: true });
  const check = page.getByLabel('I checked the recovered destinations, one per line.');
  await saved();
  assert.ok(await check.isVisible());
  assert.equal(await field.inputValue(), recovered);
  await click('Save changes');
  assert.deepEqual(writes(), []);
  await field.fill(expected.join('\n'));
  await saved();
  await page.reload();
  await click('Recover draft');
  assert.equal(await field.inputValue(), expected.join('\n'));
  assert.equal(await check.isChecked(), false);
  await click('Save changes');
  assert.deepEqual(await load(), latest);
  await check.check();
  await click('Save changes');
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  assert.deepEqual((await load()).destinations, expected);
  assert.deepEqual(writes().map(write => write.expectedRevision), [latest.revision]);
});

test('a destination poll winner remains one editable line through encrypted draft recovery', async t => {
  const { page, trip, db, url, click, saved, errors } = await setup(t, { engine: webkit });
  await db.saveTrip(updateTrip(trip, { destinations }), trip.revision);
  await page.goto(url);
  await click('Edit trip');
  const field = page.getByLabel(label, { exact: true });
  assert.equal(await field.inputValue(), destinations.join('\n'));
  const edited = [destinations[0], 'Paris, Texas', 'Bay'];
  await field.fill(edited.join('\n'));
  await saved();
  await page.reload();
  await click('Recover draft');
  assert.equal(await field.inputValue(), edited.join('\n'));
  await click('Save changes');
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  assert.deepEqual((await db.loadTrip(trip.tripId)).destinations, edited);
  await page.locator('#language').selectOption('es');
  await click(planner['Edit trip']);
  assert.equal(await page.getByLabel(planner[label], { exact: true }).inputValue(), edited.join('\n'));
  assert.deepEqual(errors, []);
});

for (const lines of [true, false]) test('a reviewed destination edit survives a switch from ' +
  (lines ? 'one per line' : 'a simple comma list'), async t => {
  const { page, trip, db, url, click, saved, errors } = await setup(t);
  const base = await db.saveTrip(updateTrip(trip, { destinations: lines ? destinations : ['Bay', 'East'] }), trip.revision);
  await page.goto(url);
  await click('Edit trip');
  const edited = lines ? ['Paris, Texas', 'Pier'] : ['Harbor', 'Hill'];
  await page.getByLabel(lines ? label : 'Destinations', { exact: true }).fill(edited.join(lines ? '\n' : ', '));
  await saved();
  await db.saveTrip(updateTrip(base, { destinations: lines ? ['Harbor'] : destinations }), base.revision);
  await click('Save changes');
  await page.getByLabel(/Use mine for Destinations/).check();
  await click('Reapply reviewed changes');
  assert.equal(await page.getByLabel(label, { exact: true }).inputValue(), edited.join('\n'));
  await click('Save changes');
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  assert.deepEqual((await db.loadTrip(trip.tripId)).destinations, edited);
  assert.deepEqual(errors, []);
});
