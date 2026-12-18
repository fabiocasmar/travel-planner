import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { chromium } from 'playwright-core';
import { createEmulatorAccess } from '../access.mjs';
import { createCloudTrips } from '../plans.mjs';
import { buildClient } from '../../scripts/build.mjs';
import { createWorkspace } from '../workspace.mjs';
import { owner } from '../../src/i18n/owner.mjs';
import { shared } from '../../src/i18n/shared.mjs';
import { planner } from '../../src/i18n/planner.mjs';
import { setPlanning } from '../../src/domain/ideas.mjs';
import { journalTrip, largeJournalTrip, reflection } from '../../tests/journal-fixture.mjs';

const projectId = process.env.GCLOUD_PROJECT;
assert.equal(projectId, 'demo-planner-test');
assert.match(process.env.FIRESTORE_EMULATOR_HOST, /^127\.0\.0\.1:\d+$/);
const app = initializeApp({ projectId }, 'journal-test');
const db = getFirestore(app);
after(() => deleteApp(app));
const access = createEmulatorAccess({ app, verifyIdToken: async uid =>
  ({ uid, email_verified: true, firebase: { sign_in_provider: 'google.com' } }) });

async function hostedJournal(t, initial, others) {
  const uid = crypto.randomUUID();
  const plans = createCloudTrips(access);
  const { trip } = await plans.migrate(uid, initial);
  const assets = await buildClient(fileURLToPath(new URL('../../', import.meta.url)), { hosted: true });
  const workspace = createWorkspace({ db, access, ownerUid: uid, tripId: trip.tripId, assets });
  const dispatch = input => workspace.dispatch({ uid, token: uid }, input);
  const insert = async trip => (await dispatch({ action: 'save', trip, expectedRevision: null })).trip;
  const added = [];
  for (const item of others) added.push(await insert(item));
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 375, height: 800 } });
  page.setDefaultTimeout(6000);
  const calls = [], errors = [], downloads = [];
  page.on('pageerror', error => errors.push(error.name));
  page.on('download', file => downloads.push(file));
  const origin = 'https://planner.example.test';
  const faults = {};
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    assert.equal(url.origin, origin);
    if (request.method() === 'POST') {
      const body = request.postDataJSON();
      calls.push(body);
      if (faults.reject && body.action === 'journal' && body.change) {
        return route.fulfill({ status: faults.reject, body: 'Private response detail' });
      }
      if (faults.oversized && body.action === 'delete') {
        return route.fulfill({ status: 413, json: { code: 'TRASH_SIZE' } });
      }
      if (faults.invalid && body.action === 'journal') return route.fulfill({ json: { entries: 'invalid' } });
      if (faults.denied && body.action === 'journal') return route.fulfill({ status: 403 });
      try {
        const json = await dispatch(body);
        if (faults.lose && body.action === 'journal' && body.change) return route.abort();
        return route.fulfill({ json });
      } catch (error) {
        assert.match(error.message, /changed/i);
        return route.fulfill({ status: 409 });
      }
    }
    const name = url.pathname.slice('/planner/'.length) || 'index.html';
    const types = { js: 'text/javascript', html: 'text/html', css: 'text/css', svg: 'image/svg+xml' };
    return route.fulfill({ contentType: types[name.split('.').at(-1)], body: assets.get(name) });
  });
  const click = name => page.getByRole('button', { name, exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Travel journal' });
  const open = () => click('Travel journal');
  const close = () => click('Close journal');
  await page.goto(origin + '/planner/#trip=' + trip.tripId);
  await page.getByRole('heading', { name: trip.title, exact: true }).waitFor();
  return { trip, added, page, dispatch, faults, calls, errors, downloads, click, dialog, open, close };
}

test('hosted journal verifies selected trips, interrupted writes, deletions and access at download', async t => {
  const { trip, added: [other, excluded], page, dispatch, faults, calls, errors, downloads, click, dialog, open, close } =
    await hostedJournal(t, setPlanning(journalTrip(), { stage: 'Traveling' }), [
      journalTrip('Hills', 'JPY'), setPlanning(journalTrip('Planning only'), { stage: 'Planning' }),
    ]);
  faults.lose = true;
  assert.ok(!calls.some(body => body.action === 'journal'));
  await open();
  await click('Add entry');
  await dialog.getByLabel('Confirmed visit').selectOption(trip.visitFacts[0].visitId);
  await dialog.getByLabel('Reflection', { exact: true }).fill('Only the owner');
  await dialog.getByLabel('Favorite').check();
  await click('Save entry');
  await dialog.getByRole('alert').filter({ hasText: /could not confirm/i }).waitFor();
  assert.equal(calls.filter(body => body.action === 'journal' && body.change).length, 1);
  await close();
  faults.lose = false;
  await click('Change stage');
  await page.locator('dialog select[name=stage]').selectOption('Completed');
  await click('Save stage');
  await page.getByRole('button', { name: 'Trip summary' }).waitFor();
  await open();
  await click('Show reflection');
  await dialog.getByText('Only the owner').waitFor();
  await click('Trip recap');
  await dialog.getByText(/EUR\s*10\.00/).waitFor();
  assert.doesNotMatch(await dialog.innerHTML(), /Only the owner|Private|Unconfirmed/);
  await click('Personal statistics');
  await dialog.getByLabel(trip.title).check();
  assert.doesNotMatch(await dialog.innerText(), /Planning only/);
  await click('Compare selected trips');
  const report = dialog.locator('.journal-report');
  assert.match(await report.innerText(), /EUR\s*10\.00/);
  assert.ok(!calls.some(body => body.tripId === other.tripId || body.tripId === excluded.tripId));
  await dialog.getByLabel(other.title).check();
  assert.equal(await report.count(), 0);
  await click('Compare selected trips');
  assert.match(await report.innerText(), /JPY\s*1,000/);
  assert.match(await report.innerText(), /EUR\s*10\.00/);
  const review = async () => {
    await click('Trip recap');
    await click('Review redacted export');
    await dialog.getByRole('checkbox').check();
  };
  await review();
  const expected = await dialog.locator('pre').textContent();
  const download = page.waitForEvent('download');
  await click('Download redacted recap');
  assert.equal(readFileSync(await (await download).path(), 'utf8'), expected);
  assert.deepEqual(JSON.parse(expected), { confirmedVisits: 2, visitDays: 2, distinctPlaces: 1 });
  await click('Entries');
  await click('Edit entry');
  const active = (await dispatch({ action: 'load', tripId: trip.tripId })).trip;
  const read = { action: 'journal', tripId: trip.tripId, tripRevision: active.revision };
  const saved = await dispatch(read);
  await dispatch({ ...read, revision: saved.revision, change: { type: 'delete', entryId: saved.entries[0].entryId } });
  await dialog.getByLabel('Reflection', { exact: true }).fill('Stale editor');
  await click('Save entry');
  await dialog.getByRole('alert').waitFor();
  assert.deepEqual((await dispatch(read)).entries, []);
  await close();
  await open();
  await dialog.getByText('No journal entries yet.').waitFor();
  await review();
  faults.denied = true;
  await click('Download redacted recap');
  await dialog.getByRole('alert').waitFor();
  assert.equal(downloads.length, 1);
  assert.doesNotMatch(await dialog.innerHTML(), /Only the owner|Stale editor|Gallery|confirmedVisits/);
  assert.doesNotMatch(JSON.stringify(calls.filter(body => body.action !== 'journal')), /Only the owner|Stale editor/);
  assert.deepEqual(errors, []);
});

test('hosted journal retries a corrected selection with fresh data and clears stale, denied or invalid views', async t => {
  const { trip, added: [large, other], dispatch, faults, calls, errors, click, dialog, open, close } =
    await hostedJournal(t, journalTrip(), [largeJournalTrip(), journalTrip('Hills')]);
  const compare = () => click('Compare selected trips');
  const warning = dialog.getByRole('alert');
  const cleared = async message => {
    assert.equal(await warning.innerText(), message);
    assert.equal(await dialog.getByRole('button').count(), 1);
    assert.doesNotMatch(await dialog.innerHTML(), /City break|Large total|Hills|journal-report|Private/);
    await close();
  };
  await open();
  await click('Personal statistics');
  await dialog.getByLabel(large.title).check();
  await dialog.getByLabel(other.title).check();
  await compare();
  assert.equal(await warning.innerText(), 'Combined spending is too large. Choose fewer trips.');
  await dispatch({ action: 'save', trip: setPlanning(other, { stage: 'Traveling' }), expectedRevision: other.revision });
  await dialog.getByLabel(large.title).uncheck();
  await compare();
  await cleared('The trip or journal changed. Reopen the trip to see the latest version.');
  assert.equal(calls.filter(input => input.action === 'load' && input.tripId === other.tripId).length, 2);
  for (const [fault, message] of [
    ['invalid', 'Could not open the latest journal data. Reopen the trip and try again.'],
    ['denied', 'Journal access is no longer available. Reopen My trips.'],
  ]) {
    await open();
    await click('Personal statistics');
    await dialog.getByLabel(trip.title).check();
    await compare();
    await dialog.locator('.journal-report').waitFor();
    faults[fault] = true;
    await compare();
    await cleared(message);
    faults[fault] = false;
  }
  assert.ok(!calls.some(input => input.action === 'journal' && input.change));
  assert.deepEqual(errors, []);
});

test('hosted journal protects an unmatched visit during edits and verifies explicit unlink requests', async () => {
  const uid = crypto.randomUUID();
  const { trip } = await createCloudTrips(access).migrate(uid, journalTrip());
  const { tripId } = trip;
  const workspace = createWorkspace({ db, access, ownerUid: uid, tripId });
  const dispatch = input => workspace.dispatch({ uid, token: uid }, input);
  const entry = reflection(trip);
  const added = await dispatch({ action: 'journal', tripId, tripRevision: trip.revision,
    revision: null, change: { type: 'add', entry } });
  const changed = structuredClone(trip);
  changed.visitFacts[0].actualDate = trip.days[1].date;
  changed.factsRevision++;
  const { trip: latest } = await dispatch({ action: 'save', trip: changed, expectedRevision: trip.revision });
  const read = { action: 'journal', tripId, tripRevision: latest.revision };
  const update = { ...entry, reflection: 'Only the owner · Revised' };
  const edited = await dispatch({ ...read, revision: added.revision, change: { type: 'edit', entry: update } });
  assert.deepEqual(edited.entries, [update]);
  const detached = { ...update, visitId: null, favorite: false, country: '' };
  await assert.rejects(dispatch({ ...read, revision: edited.revision, change: { type: 'edit', entry: detached } }));
  await assert.rejects(dispatch({ ...read, revision: added.revision, change: { type: 'unlink', entry: detached } }), /changed/);
  assert.deepEqual(await dispatch(read), edited);
  const unlinked = await dispatch({ ...read, revision: edited.revision, change: { type: 'unlink', entry: detached } });
  assert.deepEqual(unlinked.entries, [detached]);
  assert.deepEqual((await dispatch({ action: 'load', tripId })).trip, latest);
});

for (const language of ['en', 'es']) {
  const catalog = { ...planner, ...shared, ...owner };
  const label = key => language === 'en' ? key : catalog[key];
  test('rejected journal writes retain a correctable draft and submit only on explicit retry · ' + language, async t => {
    const { trip, page, dispatch, faults, calls, errors, click } = await hostedJournal(t, journalTrip(), []);
    const read = { action: 'journal', tripId: trip.tripId, tripRevision: trip.revision };
    const entry = reflection(trip);
    const initial = await dispatch({ ...read, revision: null, change: { type: 'add', entry } });
    await page.locator('#language').selectOption(language);
    await click(label('Travel journal'));
    await click(label('Edit entry'));
    const dialog = page.getByRole('dialog', { name: label('Travel journal') });
    const note = dialog.locator('textarea');
    const text = '  Revised Café\nVisit  ';
    const writes = () => calls.filter(call => call.action === 'journal' && call.change);
    await note.fill(text);
    await dialog.locator('input[name=country]').fill('fr');
    let attempts = 0;
    const rejections = [
      [413, 'This change is too large. Try a smaller trip or update.'],
      [422, 'The planner could not accept this change. Check the details and try again.'],
    ];
    if (language === 'es') rejections.reverse();
    for (const [code, message] of rejections) {
      faults.reject = code;
      await click(label('Save entry'));
      const warning = dialog.getByRole('alert');
      assert.equal(await warning.innerText(), label(message));
      assert.ok(await warning.evaluate(node => node === document.activeElement));
      assert.equal(await note.inputValue(), text);
      assert.equal(await dialog.locator('input[name=country]').inputValue(), 'fr');
      assert.equal(await dialog.locator('select[name=visit]').inputValue(), entry.visitId);
      assert.ok(await dialog.locator('input[name=favorite]').isChecked());
      assert.ok(await dialog.getByRole('button', { name: label('Save entry') }).isEnabled());
      assert.deepEqual(await dispatch(read), initial);
      assert.equal(writes().length, ++attempts);
    }
    faults.reject = null;
    await note.fill('Updated');
    await click(label('Save entry'));
    await dialog.locator('article').waitFor();
    assert.deepEqual((await dispatch(read)).entries, [{ ...entry, reflection: 'Updated', country: 'FR' }]);
    assert.equal(writes().length, 3);
    assert.deepEqual(errors, []);
  });

  test('hosted journal deletion distinguishes Trash recovery and permanent removal · ' + language, async t => {
    const { added: [trip], page, faults, calls, errors, click } = await hostedJournal(t, journalTrip(), [journalTrip('Extra')]);
    await click('My trips');
    await click(trip.title);
    await page.locator('#language').selectOption(language);
    await click(label('Delete trip'));
    const prompt = page.getByRole('dialog', { name: label('Delete trip?') });
    const recovery = 'The journal moves to Trash with this trip. Restore both within 30 days. Trip backups exclude journal entries.';
    const permanent = 'Deleting this trip also removes its journal. Trip backups exclude journal entries.';
    assert.ok(!(await prompt.innerText()).includes(label(permanent)));
    assert.ok((await prompt.innerText()).includes(label(recovery)));
    faults.oversized = true;
    await click(label('Confirm deletion'));
    const second = page.getByRole('dialog', { name: label('Delete without recovery?') });
    assert.ok((await second.innerText()).includes(label(permanent)));
    assert.ok(!(await second.innerText()).includes(label(recovery)));
    await click(label('Cancel'));
    assert.equal(calls.filter(call => call.action === 'delete').length, 1);
    assert.ok(!calls.some(call => call.confirmedPermanent));
    assert.deepEqual(errors, []);
  });
}

test('the journal service rejects a group code before writing', async () => {
  const uid = crypto.randomUUID();
  const { trip } = await createCloudTrips(access).migrate(uid, journalTrip());
  const { tripId } = trip;
  const workspace = createWorkspace({ db, access, ownerUid: uid, tripId });
  const dispatch = input => workspace.dispatch({ uid, token: uid }, input);
  const read = { action: 'journal', tripId, tripRevision: trip.revision };
  await assert.rejects(dispatch({ ...read, revision: null, change: {
    type: 'add', entry: { ...reflection(trip), country: 'EU' },
  } }), /country or region/);
  assert.deepEqual((await dispatch(read)).entries, []);
});
