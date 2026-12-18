import assert from 'node:assert/strict';
import test from 'node:test';
import { webkit } from 'playwright-core';
import { updateTrip } from '../../src/domain/trips.mjs';
import { planner } from '../../src/i18n/planner.mjs';
import { openDrafts } from '../../src/storage/cloud-drafts.mjs';
import { setup } from './helpers/owner-page.mjs';

const label = 'Destinations · one per line';
const destinations = ['Portland, Oregon', 'Paris, France'];

test('an older title draft preserves unchanged destinations joined with commas', async t => {
  const { page, trip, db, url, click, control } = await setup(t);
  const current = await db.saveTrip(updateTrip(trip, { destinations }), trip.revision);
  const entries = new Map();
  const drafts = await openDrafts(control.draftKey, { setItem: (key, value) => entries.set(key, value) },
    Date.now, control.draftScope);
  const base = [{ name: 'title', label: 'Trip name', value: trip.title },
    { name: 'destinations', label: 'Destinations', value: destinations.join(', ') }];
  await drafts.put({ kind: 'trip', tripId: trip.tripId, revision: current.revision, idea: false,
    base, fields: [{ ...base[0], value: 'Terraces' }, base[1]] });
  await page.addInitScript(([key, value]) => sessionStorage.setItem(key, value), [...entries][0]);
  await page.goto(url);
  await click('Recover draft');
  assert.equal(await page.getByLabel(label, { exact: true }).inputValue(), destinations.join('\n'));
  await click('Save changes');
  await page.getByRole('heading', { level: 1, name: 'Terraces' }).waitFor();
  assert.deepEqual((await db.loadTrip(trip.tripId)).destinations, destinations);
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
  const base = await db.saveTrip(updateTrip(trip, { destinations: lines ? destinations : ['Bay'] }), trip.revision);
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
