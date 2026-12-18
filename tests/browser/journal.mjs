import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { chromium, webkit } from 'playwright-core';
import { buildClient } from '../../scripts/build.mjs';
import { setPlanning } from '../../src/domain/ideas.mjs';
import { toBackup } from '../../src/domain/trips.mjs';
import { journalTrip, largeJournalTrip, reflection } from '../journal-fixture.mjs';
import { changeJournal, emptyJournal } from '../../src/domain/journal.mjs';
import { domain } from '../../src/i18n/domain.mjs';
import { planner } from '../../src/i18n/planner.mjs';
import { workspace } from '../client-fixture.mjs';

test('a dated journal stays private through completion, recap review, export and permanent local deletion', async t => {
  const { root, dist } = workspace(t);
  await buildClient(root);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ offline: true, viewport: { width: 360, height: 740 } });
  page.setDefaultTimeout(5000);
  const errors = [], downloads = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => { if (!request.url().startsWith('file:')) errors.push('Outside request'); });
  page.on('download', file => downloads.push(file));
  await page.goto(pathToFileURL(join(dist, 'index.html')).href);
  const trip = setPlanning(journalTrip(), { stage: 'Traveling' });
  const restore = async () => {
    await page.locator('#library').waitFor();
    await page.locator('#restore-file').setInputFiles({ name: 'trip.json', mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(toBackup(trip))) });
    await page.getByRole('heading', { name: trip.title, exact: true }).waitFor();
  };
  const click = name => page.getByRole('button', { name, exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Travel journal' });
  const memory = 'Hidden memory · Café';
  await restore();
  await click('Travel journal');
  await click('Add entry');
  await dialog.getByLabel('Confirmed visit').selectOption(trip.visitFacts[0].visitId);
  await dialog.getByLabel('Reflection', { exact: true }).fill(memory);
  await dialog.getByLabel('Country or region code').fill('pt');
  await dialog.getByLabel('Favorite').check();
  await click('Save entry');
  await dialog.getByRole('button', { name: 'Show reflection' }).waitFor();
  assert.doesNotMatch(await dialog.innerHTML(), /Hidden memory|Unconfirmed park/);
  await click('Close journal');
  await click('Change stage');
  await page.locator('dialog select[name=stage]').selectOption('Completed');
  await click('Save stage');
  await page.getByRole('button', { name: 'Trip summary' }).waitFor();
  const file = page.waitForEvent('download');
  await click('Download backup');
  assert.doesNotMatch(readFileSync(await (await file).path(), 'utf8'), /Hidden memory/);
  await click('Travel journal');
  await click('Show reflection');
  await dialog.getByText(memory).waitFor();
  await click('Hide reflection');
  assert.doesNotMatch(await dialog.innerHTML(), /Hidden memory/);
  await click('Edit entry');
  await dialog.getByLabel('Reflection', { exact: true }).fill('Revised memory');
  await click('Save entry');
  await click('Trip recap');
  await dialog.locator('.journal-report').waitFor();
  assert.doesNotMatch(await dialog.innerHTML(), /Private|Revised memory|Unconfirmed park/);
  assert.match(await dialog.innerText(), /EUR\s*10\.00/);
  assert.match(await dialog.innerText(), /Portugal/);
  await click('Personal statistics');
  await dialog.getByLabel('City break').check();
  await click('Compare selected trips');
  assert.match(await dialog.locator('.journal-report').innerText(), /EUR\s*10\.00/);
  await click('Trip recap');
  await click('Review redacted export');
  const expected = await dialog.locator('pre').textContent();
  assert.deepEqual(JSON.parse(expected), { confirmedVisits: 2, distinctPlaces: 1, visitDays: 2 });
  const save = dialog.getByRole('button', { name: 'Download redacted recap' });
  assert.ok(await save.isDisabled());
  assert.equal(downloads.length, 1);
  await dialog.getByRole('checkbox').check();
  const exported = page.waitForEvent('download');
  await save.click();
  assert.equal(readFileSync(await (await exported).path(), 'utf8'), expected);
  await click('Entries');
  await click('Delete entry');
  await click('Confirm removal');
  await dialog.getByText('No journal entries yet.').waitFor();
  await click('Add entry');
  await dialog.getByLabel('Reflection', { exact: true }).fill('Only on this trip');
  await click('Save entry');
  await dialog.getByRole('button', { name: 'Show reflection' }).waitFor();
  await click('Close journal');
  await click('Delete trip');
  await click('Confirm deletion');
  await restore();
  await click('Travel journal');
  await dialog.getByText('No journal entries yet.').waitFor();
  assert.deepEqual(errors, []);
});

async function journalPage(t, engine) {
  const { root, dist } = workspace(t);
  await buildClient(root);
  const browser = await engine.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 740 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.name));
  await page.route('**/*', route => {
    if (route.request().url().startsWith('file:')) return route.continue();
    errors.push('Outside request');
    return route.abort();
  });
  await page.goto(pathToFileURL(join(dist, 'index.html')).href);
  return { page, errors };
}

for (const [engine, language] of [[chromium, 'en'], [webkit, 'es']]) {
  test('journal statistics recover from combined spending overflow without losing the selected trips · ' + language, async t => {
    const { page, errors } = await journalPage(t, engine);
    const large = largeJournalTrip(), small = journalTrip();
    for (const trip of [large, small]) {
      await page.locator('#restore-file').setInputFiles({ name: 'trip.json', mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(toBackup(trip))) });
      await page.getByRole('heading', { name: trip.title, exact: true }).waitFor();
      if (trip === large) await page.getByRole('button', { name: 'My trips', exact: true }).click();
    }
    await page.locator('#language').selectOption(language);
    const label = key => language === 'en' ? key : planner[key] ?? domain[key];
    const action = key => page.getByRole('button', { name: label(key), exact: true });
    const dialog = page.getByRole('dialog', { name: label('Travel journal') });
    await action('Travel journal').click();
    await action('Personal statistics').click();
    const first = dialog.getByLabel(large.title), second = dialog.getByLabel(small.title);
    await first.check();
    await second.check();
    const compare = action('Compare selected trips');
    await compare.click();
    const warning = dialog.getByRole('alert');
    assert.equal(await warning.innerText(), label('Combined spending is too large. Choose fewer trips.'));
    assert.ok(await warning.evaluate(node => node === document.activeElement));
    assert.equal(await action('Personal statistics').getAttribute('aria-pressed'), 'true');
    assert.ok(await first.isChecked() && await second.isChecked());
    assert.equal(await dialog.locator('.journal-report').count(), 0);
    assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth));
    await first.uncheck();
    assert.equal(await warning.isVisible(), false);
    assert.ok(await second.isChecked());
    await compare.click();
    assert.match(await dialog.locator('.journal-report').innerText(), /10[.,]00/);
    await action('Entries').click();
    await action('Add entry').waitFor();
    assert.deepEqual(errors, []);
  });

  test('editing an unmatched journal favorite keeps its link until explicit removal · ' + language, async t => {
    const { page, errors } = await journalPage(t, engine);
    const trip = journalTrip();
    const entry = reflection(trip);
    const changed = structuredClone(trip);
    if (language === 'en') {
      changed.visitFacts[0].actualDate = trip.days[1].date;
      entry.reflection = '  Hidden memory\r\nFavorite · Café  ';
    } else {
      changed.visitFacts.shift();
      entry.reflection = '';
    }
    const book = changeJournal(trip, emptyJournal(trip.tripId), { type: 'add', entry });
    // Simulate an itinerary change outside the journal. Read the same
    // IndexedDB entry after each save, including after a full reload.
    const persisted = (itinerary, journal) => page.evaluate(({ itinerary, journal, id }) => new Promise((resolve, reject) => {
      const open = indexedDB.open('travel-planner:trips:' + location.pathname, 1);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction(['trips', 'metadata'], itinerary ? 'readwrite' : 'readonly');
        const metadata = tx.objectStore('metadata');
        if (itinerary) {
          tx.objectStore('trips').put(itinerary);
          metadata.put(itinerary.revision, 'revision');
        }
        if (journal) metadata.put(journal, 'journal:v1:' + id);
        const result = metadata.get('journal:v1:' + id);
        tx.onabort = () => reject(tx.error);
        tx.oncomplete = () => { db.close(); resolve(result.result); };
      };
    }), { itinerary, journal, id: trip.tripId });
    const label = key => language === 'en' ? key : planner[key];
    const click = key => page.getByRole('button', { name: label(key), exact: true }).click();
    const dialog = page.getByRole('dialog', { name: label('Travel journal') });
    const input = name => dialog.locator('[name=' + name + ']');
    const reopen = async () => {
      await page.reload();
      await page.locator('#language').selectOption(language);
      await page.getByRole('button', { name: trip.title, exact: true }).click();
      await click('Travel journal');
    };
    await persisted({ ...changed, revision: 1 }, book);
    await reopen();
    const warning = dialog.getByText(label('Visit no longer confirmed on this date.'), { exact: true });
    await warning.waitFor();
    await click('Edit entry');
    const note = input('reflection');
    assert.equal(await note.inputValue(), entry.reflection.replaceAll('\r\n', '\n'));
    assert.ok(await input('favorite').isChecked());
    assert.equal(await input('country').inputValue(), 'PT');
    assert.equal(await input('date').inputValue(), entry.date);
    assert.ok(await input('date').evaluate(node => node.readOnly));
    assert.ok(await warning.isVisible());
    const kept = await input('visit').inputValue();
    assert.ok(kept && kept !== entry.visitId);
    assert.equal(await input('visit').locator('option:checked').textContent(), label('Keep original visit link'));
    assert.ok(await note.evaluate(node => !node.required));
    if (language === 'en') {
      // The same visit now appears under its new date. Choose it and
      // then restore the original date before saving without a text edit.
      await input('visit').selectOption(entry.visitId);
      assert.equal(await input('date').inputValue(), trip.days[1].date);
      assert.equal(await warning.isVisible(), false);
      await input('visit').selectOption(kept);
    }
    await click('Save entry');
    await dialog.locator('article').waitFor();
    assert.deepEqual((await persisted()).entries, [entry]);
    await click('Edit entry');
    const text = '  My notes · Café\n<Favorite> & PT  ';
    await note.fill(text);
    await click('Save entry');
    await dialog.locator('article').waitFor();
    assert.deepEqual((await persisted()).entries, [{ ...entry, reflection: text }]);
    await click('Trip recap');
    await dialog.locator('.journal-report').waitFor();
    assert.doesNotMatch(await dialog.innerText(), /Portugal|My notes/);
    await click('Entries');
    await click('Edit entry');
    await input('visit').selectOption('');
    const confirm = dialog.getByRole('checkbox', {
      name: label('Remove the link, favorite mark and country or region when I save.'), exact: true,
    });
    await confirm.waitFor();
    assert.ok(await note.evaluate(node => node.required));
    assert.ok(await confirm.evaluate(node => node.required && !node.checked));
    await click('Save entry');
    assert.equal(await note.inputValue(), text);
    await confirm.check();
    await input('visit').selectOption(kept);
    assert.ok(await input('favorite').isChecked());
    assert.equal(await input('country').inputValue(), 'PT');
    await input('visit').selectOption('');
    assert.ok(!await confirm.isChecked());
    await click('Cancel');
    assert.deepEqual((await persisted()).entries, [{ ...entry, reflection: text }]);
    await click('Close journal');
    await persisted({ ...trip, revision: 2 });
    await reopen();
    await click('Trip recap');
    await dialog.getByText('Portugal', { exact: true }).first().waitFor();
    assert.doesNotMatch(await dialog.innerText(), /My notes/);
    await click('Entries');
    await click('Edit entry');
    assert.equal(await input('visit').inputValue(), entry.visitId);
    await input('visit').selectOption('');
    await confirm.check();
    assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth));
    await click('Save entry');
    await dialog.locator('article').waitFor();
    assert.deepEqual((await persisted()).entries, [
      { ...entry, visitId: null, country: '', favorite: false, reflection: text },
    ]);
    assert.deepEqual(errors, []);
  });
}

for (const [engine, language] of [[chromium, 'en'], [webkit, 'es']]) {
  const label = key => language === 'en' ? key : planner[key];
  async function openBook(t) {
    const { page, errors } = await journalPage(t, engine);
    const trip = journalTrip();
    await page.locator('#restore-file').setInputFiles({ name: 'trip.json', mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(toBackup(trip))) });
    await page.getByRole('heading', { name: trip.title, exact: true }).waitFor();
    await page.locator('#language').selectOption(language);
    const click = key => page.getByRole('button', { name: label(key), exact: true }).click();
    const dialog = page.getByRole('dialog', { name: label('Travel journal') });
    await click('Travel journal');
    return { trip, page, errors, click, dialog };
  }

  test('entry removal only mentions a favorite if marked and trip removal stays permanent locally · ' + language, async t => {
    const { trip, page, errors, click, dialog } = await openBook(t);
    const date = trip.visitFacts[0].actualDate;
    const display = language === 'en' ? date : '07/06/2032';
    for (const kind of ['reflection', 'linked', 'favorite']) {
      await click('Add entry');
      if (kind === 'reflection') await dialog.locator('input[name=date]').fill(date);
      else await dialog.locator('select[name=visit]').selectOption(trip.visitFacts[0].visitId);
      if (kind === 'favorite') await dialog.locator('input[name=favorite]').check();
      await dialog.locator('textarea').fill('Keep until confirmed');
      await click('Save entry');
      const question = 'Remove this entry dated {0} and its favorite mark?';
      await click('Delete entry');
      const actual = await dialog.locator('p:visible').innerText();
      assert.equal(actual === label(question).replace('{0}', display), kind === 'favorite');
      if (kind !== 'favorite') assert.equal(actual, label('Remove this entry dated {0}?').replace('{0}', display));
      await click('Cancel');
      await click('Show reflection');
      await dialog.getByText('Keep until confirmed').waitFor();
      await click('Delete entry');
      await click('Confirm removal');
      await dialog.getByText(label('No journal entries yet.')).waitFor();
    }
    await click('Close journal');
    await click('Delete trip');
    const confirm = page.getByRole('dialog', { name: label('Delete trip?') });
    const permanent = 'Deleting this trip also removes its journal. Trip backups exclude journal entries.';
    assert.ok((await confirm.innerText()).includes(label(permanent)));
    await click('Cancel');
    assert.deepEqual(errors, []);
  });

  test('country checks preserve the reflection without relying on runtime display names · ' + language, async t => {
    const { trip, page, errors, click, dialog } = await openBook(t);
    await click('Add entry');
    await dialog.locator('select[name=visit]').selectOption(trip.visitFacts[0].visitId);
    const note = dialog.locator('textarea');
    const code = dialog.locator('input[name=country]');
    await note.fill('  Café\nSecond line  ');
    for (const invalid of ['EU', 'XA', 'ß']) {
      await code.fill(invalid);
      await click('Save entry');
      assert.equal(await dialog.locator('p[role=alert]').textContent(),
        label('Use a recognized two-letter country or region code, or leave it blank.'));
      assert.equal(await note.inputValue(), '  Café\nSecond line  ');
    }
    await page.evaluate(() => { Intl.DisplayNames.prototype.of = () => undefined; });
    await code.fill('tw');
    await click('Save entry');
    await dialog.locator('article').getByText(/TW/).waitFor();
    await click('Trip recap');
    await dialog.locator('.journal-report li').getByText('TW', { exact: true }).waitFor();
    await click('Entries');
    await click('Edit entry');
    assert.equal(await note.inputValue(), '  Café\nSecond line  ');
    assert.equal(await code.inputValue(), 'TW');
    assert.deepEqual(errors, []);
  });
}
