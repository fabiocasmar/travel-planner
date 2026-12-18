import assert from 'node:assert/strict';
import test from 'node:test';
import { shared } from '../../src/i18n/shared.mjs';
import { owner } from '../../src/i18n/owner.mjs';
import { planner as offline } from '../../src/i18n/planner.mjs';
import { addExpense, addVisit, createTrip, updateTrip } from '../../src/domain/trips.mjs';
import { editVisit, moveVisit } from '../../src/domain/visits.mjs';
import { setup } from './helpers/owner-page.mjs';

const planner = { ...offline, ...shared, ...owner };

test('an English draft can be recovered in Spanish with exact decimal shares and a single submission', async t => {
  const { page, url, click, field, saved, writes, db, trip } = await setup(t);
  await page.goto(url);
  await click('Add expense');
  await field('Description').fill('Save expense');
  await field('Amount').fill('12.34');
  await field('Split').selectOption('exact');
  await field('Share for One').fill('5.60');
  await field('Share for Two').fill('6.74');
  await saved();
  await page.reload();
  await page.getByRole('button', { name: 'Recover draft' }).waitFor();
  await page.locator('#language').selectOption('es');
  await click(planner['Recover draft']);
  assert.equal(await page.locator('[name=amount]').inputValue(), '12,34');
  assert.deepEqual(await page.locator('input[name^=exact-]').evaluateAll(rows => rows.map(row => row.value)), ['5,60', '6,74']);
  await click(planner['Save expense']);
  await page.locator('dialog').filter({ has: page.locator('[name=amount]') }).waitFor({ state: 'detached' });
  assert.equal(writes().length, 1);
  const [charge] = (await db.loadTrip(trip.tripId)).expenses;
  assert.equal(charge.description, 'Save expense');
  assert.equal(charge.amountMinor, 1234);
  assert.deepEqual(charge.allocations.map(row => row.amountMinor), [560, 674]);
});

test('a rejected Spanish decimal cannot become a valid amount by recovering in English', async t => {
  const { page, url, click, db, trip, writes } = await setup(t);
  await db.saveTrip(updateTrip(trip, { currency: 'KWD' }), trip.revision);
  await page.goto(url);
  await page.locator('#language').selectOption('es');
  await click(planner['Add expense']);
  await page.locator('[name=description]').fill('Coffee');
  await page.locator('[name=amount]').fill('1.234');
  await click(planner['Save expense']);
  await page.locator('dialog [role=alert]').waitFor();
  await page.reload();
  await page.locator('#language').selectOption('en');
  await click('Recover draft');
  await click('Save expense');
  await page.locator('dialog [role=alert]').waitFor();
  assert.equal(writes().length, 0);
  await page.locator('[name=amount]').fill('1.234');
  await click('Save expense');
  await page.getByText('Saved to cloud').waitFor();
  assert.equal((await db.loadTrip(trip.tripId)).expenses[0].amountMinor, 1234);
});

test('a stale recovered draft switches languages during comparison without losing the owner choice', async t => {
  const { page, url, click, db, trip, writes, field, saved } = await setup(t);
  await page.goto(url);
  await click('Edit trip');
  await field('Trip name').fill('Next stop');
  await field('Budget').fill('24.90');
  await saved();
  await db.saveTrip(updateTrip(trip, { title: 'Saved trip' }), trip.revision);
  await page.reload();
  await click('Compare changes');
  await field('Use mine for Trip name').check();
  await page.locator('#language').selectOption('es');
  const table = page.getByRole('table', { name: planner['Review changes'] });
  await table.getByText('Next stop', { exact: true }).waitFor();
  assert.ok((await table.innerText()).includes('24,90'));
  assert.ok((await table.innerText()).includes(planner.Budget));
  assert.ok(await page.getByRole('checkbox', { name: planner['Use mine for '] + planner['Trip name'] }).isChecked());
  await click(planner['Reapply reviewed changes']);
  assert.equal(await page.locator('dialog [name=budget]').inputValue(), '24,90');
  await click(planner['Save changes']);
  await page.getByRole('heading', { name: 'Next stop', level: 1 }).waitFor();
  assert.equal(writes().length, 1);
  assert.equal((await db.loadTrip(trip.tripId)).budgetMinor, 2490);
});

test('the hosted Trash dialog localizes restore dates, actions and provider-independent warnings', async t => {
  const { page, url, click, writes } = await setup(t);
  const now = Date.UTC(2030, 1, 14, 12);
  await page.route('**/planner/api', route => route.request().postDataJSON().action === 'trash'
    ? route.fulfill({ json: { entries: [{ trashId: 'sample', title: 'Trash', deletedAt: now, expiresAt: now + 30 * 86400000 }],
      limit: 10, retentionDays: 30 } }) : route.fallback());
  await page.goto(url);
  await click('My trips');
  await page.locator('#library').waitFor();
  await page.locator('#language').selectOption('es');
  await click(planner.Trash);
  const bin = page.getByRole('dialog', { name: planner.Trash });
  await bin.getByRole('button', { name: planner['Restore trip'] }).waitFor();
  assert.equal(await bin.locator('article h3').innerText(), 'Trash');
  const stamp = await page.evaluate(value => new Intl.DateTimeFormat('es-ES', { dateStyle: 'medium', timeStyle: 'medium' }).format(value), now);
  assert.ok((await bin.innerText()).includes(stamp));
  await click(planner['Delete forever']);
  const question = page.getByRole('dialog', { name: planner['Delete forever?'] });
  await question.waitFor();
  assert.match(await question.innerText(), /¿.*Trash.*\?/);
  await click(planner.Cancel);
  assert.equal(writes().length, 0);
});

test('stored linked labels use the selected language without translating personal text or changing stored links', async t => {
  const { page, db, trip, url, click, saved, field, writes } = await setup(t);
  const day = trip.days[1];
  const plan = addVisit(trip, day.dayId, { name: 'Next stop' });
  const base = await db.saveTrip(addExpense(plan, day.dayId, {
    description: 'Save expense', amountMinor: 1234, isDeposit: true,
  }), trip.revision);
  await page.goto(url);
  await click('Add expense');
  await field('Description').fill('Calendar');
  await field('Amount').fill('4.56');
  await page.locator('[name=plannedItemId]').selectOption(base.days[1].visits[0].visitId);
  await page.locator('[name=depositId]').selectOption(base.expenses[0].expenseId);
  await saved();
  await db.saveTrip(updateTrip(base, { budgetMinor: 50000 }), base.revision);
  await page.reload();
  await page.getByText('Review draft', { exact: true }).click();
  await page.locator('#language').selectOption('es');
  const review = page.locator('main > section.panel details[open]');
  const text = await review.innerText();
  assert.ok(text.includes(planner['Day '] + '2 · Next stop'));
  assert.match(text, /Save expense.*12,34.*10\/09\/2030/);
  await click(planner['Compare changes']);
  await click(planner['Reapply reviewed changes']);
  assert.equal(await page.locator('[name=depositId]').inputValue(), base.expenses[0].expenseId);
  assert.equal(await page.locator('[name=plannedItemId]').inputValue(), base.days[1].visits[0].visitId);
  assert.equal(writes().length, 0);
});

test('a denied Spanish review hides original names, preserves changed input and switches back safely', async t => {
  const { page, db, trip, url, click, saved, field, control, writes } = await setup(t);
  await page.goto(url);
  await click('Edit trip');
  await field('Notes').fill('My text');
  await field('Budget').fill('1.23');
  await saved();
  await db.saveTrip(updateTrip(trip, { title: 'Private replacement' }), trip.revision);
  await page.reload();
  await page.getByRole('button', { name: 'Compare changes' }).waitFor();
  await page.locator('#language').selectOption('es');
  control.denied = true;
  await click(planner['Compare changes']);
  const area = page.getByLabel(planner['Your unsaved input'], { exact: true });
  await area.waitFor();
  assert.match(await area.inputValue(), /My text/);
  assert.match(await area.inputValue(), /1,23/);
  await page.locator('#language').selectOption('en');
  assert.match(await field('Your unsaved input').inputValue(), /1\.23/);
  assert.doesNotMatch(await page.locator('body').innerText(), /Harbor|Private replacement|One, Two/);
  assert.equal(writes().length, 0);
});

test('Spanish private copy retries use one attempt and distinguish a stale original from a missing response', async t => {
  const { page, url, click } = await setup(t);
  const attempts = [];
  await page.route('**/planner/api', async route => {
    const body = route.request().postDataJSON();
    if (body.action !== 'duplicate') return route.fallback();
    attempts.push(body);
    if (attempts.length === 1) return route.abort();
    if (attempts.length === 2) return route.fulfill({ status: 409, json: { code: 'COPY_STALE' } });
    if (attempts.length === 3) return route.fulfill({ status: 409 });
    if (attempts.length === 4) return route.fulfill({ status: 410 });
    return route.fulfill({ status: 503 });
  });
  await page.goto(url);
  await page.locator('#language').selectOption('es');
  await click(planner['Duplicate trip']);
  const status = page.locator('dialog[open] .error');
  for (const key of [
    'No response confirming your copy. Retry here with the same choices, or check My trips and Trash.',
    'The original changed. Cancel, check My trips for a previous copy and reopen the original trip to review the latest version.',
    'This copy may already exist. Check My trips and Trash before starting another copy. If necessary, reopen the original trip.',
    'The original trip was deleted. Cancel and check Trash in My trips for a recovery copy.',
    'Copy not confirmed. Retry here with the same choices, or check My trips and Trash.',
  ]) {
    await click(planner['Create private copy']);
    await status.filter({ hasText: planner[key] }).waitFor();
    assert.equal(await status.innerText(), planner[key]);
  }
  assert.equal(attempts.length, 5);
  assert.ok(attempts[0].options.attemptId);
  for (const input of attempts) assert.deepEqual(input, attempts[0]);
});

test('blocked draft guidance and discard status follow the language without replacing the waiting edit', async t => {
  const { page, url, click, field, saved, writes } = await setup(t);
  await page.goto(url);
  await click('Add activity');
  await field('Activity name').fill('Keep this draft');
  await saved();
  await page.reload();
  await page.getByText('Unfinished activity').waitFor();
  const menu = page.locator('#language');
  await menu.selectOption('es');
  await click(planner['Edit trip']);
  const warning = await page.getByRole('dialog').getByRole('status').innerText();
  assert.equal(warning, planner['Draft saving is off for this form. Save your edits before leaving. ']
    + planner['The unfinished draft for this trip is above. '] + planner['Recover or discard it first.']);
  await click(planner.Cancel);
  // WebKit and assistive activation can trigger a click without moving
  // focus to the button first. The removed panel still needs a fallback.
  await page.getByRole('button', { name: planner['Discard draft'] }).dispatchEvent('click');
  assert.ok(await page.locator('#page-heading h1').evaluate(node => node === document.activeElement));
  assert.equal(await page.locator('#storage-status').innerText(), planner['Draft discarded.']);
  await menu.selectOption('en');
  assert.equal(await page.locator('#storage-status').innerText(), 'Draft discarded.');
  assert.equal(writes().length, 0);
});

test('switching languages during a split review preserves new travelers and leaves them unbilled', async t => {
  const { page, db, trip, url, click, field, saved, writes } = await setup(t);
  const base = await db.saveTrip(addExpense(trip, trip.days[0].dayId,
    { description: 'Taxi', amountMinor: 1200 }), trip.revision);
  await page.goto(url);
  await click('Edit expense');
  await field('Split').selectOption('equal');
  await saved();
  await db.saveTrip(updateTrip(base, { participants: ['One', 'Two', 'Trip name'] }), base.revision);
  await page.reload();
  await click('Compare changes');
  const notice = 'New travelers have no share in your draft. Review their shares before saving.';
  await page.getByText(notice).waitFor();
  await page.locator('#language').selectOption('es');
  assert.equal(await page.locator('.owner-conflict .notice').innerText(), planner[notice]);
  const share = planner['Share with '] + 'Trip name';
  await page.getByRole('table', { name: planner['Review changes'] }).getByText(share).waitFor();
  await click(planner['Reapply reviewed changes']);
  assert.equal(await field(share).isChecked(), false);
  assert.equal(writes().length, 0);
  await click(planner['Save expense']);
  await page.getByText(planner['Saved to cloud']).waitFor();
  assert.deepEqual((await db.loadTrip(trip.tripId)).expenses[0].allocations,
    trip.participants.map(({ id }) => ({ budgetOwnerId: id, amountMinor: 600 })));
});

test('an interrupted return offers an in-page retry in both languages without reviving a departing trip', async t => {
  const { page, url, click, button } = await setup(t);
  await page.goto(url);
  await button('My trips').waitFor();
  let failList = true;
  await page.route('**/planner/api', route => failList && route.request().postDataJSON().action === 'list'
    ? route.fulfill({ status: 503 }) : route.fallback());
  await click('My trips');
  await page.locator('#error').waitFor();
  await button('Retry').waitFor();
  assert.equal(await page.locator('#workspace').isVisible(), false);
  await page.locator('#language').selectOption('es');
  assert.equal(await page.title(), planner['My trips · Travel Planner']);
  assert.equal(await page.locator('#workspace').isVisible(), false);
  failList = false;
  await click(planner.Retry);
  await button('Harbor').waitFor();
  assert.equal(await page.locator('#error').isVisible(), false);
  assert.equal(await page.locator('#retry-library').count(), 0);
});

test('changing the library language updates the browser title even after a trip was opened', async t => {
  const { page, url, click, button } = await setup(t);
  await page.goto(url);
  await click('My trips');
  await button('Harbor').waitFor();
  for (const language of ['es', 'en']) {
    await page.locator('#language').selectOption(language);
    assert.equal(await page.title(), language === 'es' ? planner['My trips · Travel Planner'] : 'My trips · Travel Planner');
  }
});

for (const destination of ['loading library', 'filtered library', 'newly opened trip']) {
  test('an archive reply cannot replace the ' + destination + ' across language switches', async t => {
    const { page, url, click, button, db, trip, writes, errors } = await setup(t);
    const neighbor = await db.saveTrip(createTrip({ title: 'Other trip', relativeDays: 1 }));
    await page.goto(url);
    await button('Archive').waitFor();
    const releaseSave = Promise.withResolvers(), releaseList = Promise.withResolvers();
    const action = req => req.url().endsWith('/planner/api') ? req.postDataJSON().action : null;
    await page.route('**/planner/api', async route => {
      const type = action(route.request());
      if (type === 'save') await releaseSave.promise;
      if (type === 'list' && destination === 'loading library') await releaseList.promise;
      return route.fallback();
    });
    const language = page.locator('#language');
    const workspace = page.locator('#workspace');
    try {
      const saving = page.waitForRequest(req => action(req) === 'save');
      await click('Archive');
      await saving;
      const listing = page.waitForRequest(req => action(req) === 'list');
      await click('My trips');
      await listing;
      if (destination === 'filtered library') {
        await button('Harbor').waitFor();
        await page.getByRole('searchbox').fill('Harbor');
      } else if (destination === 'newly opened trip') {
        await click(neighbor.title);
        await page.getByRole('heading', { name: neighbor.title, level: 1 }).waitFor();
      }
      await workspace.evaluate((node, id) => {
        window.revived = false;
        new MutationObserver(() => {
          if (node.querySelector('button') && node.dataset.active === id) window.revived = true;
        }).observe(node, { childList: true });
      }, trip.tripId);
      const saved = page.waitForEvent('requestfinished', req => action(req) === 'save');
      releaseSave.resolve();
      await saved;
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.equal(await page.evaluate(() => window.revived), false);
      assert.equal(writes().length, 1);
      assert.ok((await db.loadTrip(trip.tripId)).planning.archived);
      if (destination === 'newly opened trip') {
        await language.selectOption('es');
        assert.equal(await workspace.getAttribute('data-active'), neighbor.tripId);
        assert.equal(await page.locator('h1').innerText(), neighbor.title);
        assert.equal(new URL(page.url()).hash, '#trip=' + neighbor.tripId);
        return;
      }
      if (destination === 'loading library') {
        assert.equal(await page.locator('#storage-status').innerText(), 'Loading your planner…');
        releaseList.resolve();
      }
      await button('Harbor').waitFor();
      for (const locale of ['es', 'en']) {
        await language.selectOption(locale);
        const label = key => locale === 'es' ? planner[key] : key;
        assert.equal(await page.locator('h1').innerText(), label('My trips'));
        const count = destination === 'filtered library' ? label('1 trip') : '2' + label(' trips');
        assert.equal(await page.locator('#trip-count').textContent(), count);
        const card = page.locator('#trips li').filter({ hasText: trip.title });
        await card.getByText(label('Review trip'), { exact: true }).waitFor();
        assert.equal(await workspace.locator('*').count(), 0);
        assert.equal(await workspace.getAttribute('data-active'), null);
        assert.ok(await workspace.isHidden());
        assert.equal(new URL(page.url()).hash, '');
      }
      assert.deepEqual(errors, []);
    } finally {
      releaseSave.resolve();
      releaseList.resolve();
    }
  });
}

test('a localized foreground notice keeps the same control through a failure and retry', async t => {
  const { page, url, db, trip, button, click, control, writes } = await setup(t);
  await page.setViewportSize({ width: 320, height: 680 });
  await page.goto(url);
  await button('Edit trip').waitFor();
  await db.saveTrip(updateTrip(trip, { title: 'Trip name' }), trip.revision);
  const refresh = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await refresh();
  const original = await button('Reload trip').elementHandle();
  const menu = page.locator('#language');
  const status = page.locator('.owner-conflict [role=status]');
  const changed = 'Trip changed. Reload to see the latest edits.';
  const offline = 'Could not check the latest trip. Check your connection.';
  await menu.selectOption('es');
  assert.equal(await status.innerText(), planner[changed]);
  assert.ok(await button(planner['Reload trip']).isVisible());
  await original.focus();
  control.interrupt = true;
  await refresh();
  await button(planner['Check again']).waitFor();
  assert.equal(await status.innerText(), planner[offline]);
  assert.ok(await original.evaluate(node => node === document.activeElement));
  await menu.selectOption('en');
  assert.equal(await status.innerText(), offline);
  assert.ok(await button('Check again').isVisible());
  control.interrupt = false;
  await click('Check again');
  await button('Reload trip').waitFor();
  await menu.selectOption('es');
  assert.equal(await status.innerText(), planner[changed]);
  assert.ok(await original.evaluate(node => node.isConnected));
  await click(planner['Reload trip']);
  await page.getByRole('heading', { level: 1, name: 'Trip name', exact: true }).waitFor();
  assert.equal(writes().length, 0);
});

const expired = 'Session expired. Copy your edits before signing in again.';
const expireLoads = page => page.route('**/planner/api', route => route.request().postDataJSON().action === 'load'
  ? route.fulfill({ status: 401, body: 'Private response' }) : route.fallback());

test('an expired comparison switches languages without disclosing saved fields or losing edits', async t => {
  const { page, url, db, trip, button, click, field, saved, writes } = await setup(t);
  await page.goto(url);
  await click('Edit trip');
  await field('Notes').fill('Café · Reload trip');
  await field('Budget').fill('24.90');
  await saved();
  await db.saveTrip(updateTrip(trip, { title: 'Private update' }), trip.revision);
  await page.reload();
  await click('Compare changes');
  await button('Reapply reviewed changes').waitFor();
  await expireLoads(page);
  await click('Reapply reviewed changes');
  await button('Sign in again').waitFor();
  const extraRequests = [];
  page.on('request', request => {
    if (request.url().endsWith('/planner/api')) extraRequests.push(request.postDataJSON().action);
  });
  const menu = page.locator('#language');
  for (const language of ['es', 'en', 'es']) {
    await menu.selectOption(language);
    const label = key => language === 'en' ? key : planner[key];
    assert.equal(await page.locator('.owner-conflict [role=alert]').innerText(), label(expired));
    const copy = await field(label('Your unsaved input')).inputValue();
    assert.ok(copy.includes('Café · Reload trip'));
    assert.ok(copy.includes(label('Budget') + ' · ' + (language === 'es' ? '24,90' : '24.90')));
    assert.doesNotMatch(await page.locator('body').innerText(), /Harbor|Private update|Private response|One, Two/);
    assert.ok(await button(label('Sign in again')).isVisible());
    assert.deepEqual(extraRequests, []);
    assert.equal(page.url(), url);
  }
  await click(planner['Sign in again']);
  await page.getByText('Sign in', { exact: true }).waitFor();
  assert.equal(new URL(page.url()).hash, '#trip=' + trip.tripId);
  assert.equal(writes().length, 0);
});

test('a Spanish payment confirmation with an expired session preserves one manual copy and one charge', async t => {
  const { page, url, control, db, trip, field, click, button, writes } = await setup(t);
  control.draftKey = null;
  await page.setViewportSize({ width: 320, height: 680 });
  await page.goto(url);
  await button('Add expense').waitFor();
  await page.locator('#language').selectOption('es');
  await click(planner['Add expense']);
  await page.locator('[name=description]').fill('Café · Save expense');
  await page.locator('[name=amount]').fill('7,25');
  await expireLoads(page);
  control.lostAck = true;
  await click(planner['Save expense']);
  const copy = await field(planner['Your unsaved input']).inputValue();
  assert.ok(copy.includes('Café · Save expense'));
  assert.ok(copy.includes(planner.Amount + ' · 7,25'));
  const dialog = page.getByRole('dialog', { name: planner['Unsaved changes'] });
  assert.equal(await dialog.locator('.owner-conflict [role=alert]').innerText(), planner[expired]);
  const warning = 'The save may have completed. Check the trip before entering it again. Reopening may lose unsaved changes.';
  assert.ok(await dialog.getByText(planner[warning]).isVisible());
  assert.ok(await button(planner.Cancel).isDisabled());
  assert.ok(await button(planner['Sign in again']).isVisible());
  assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth));
  assert.equal(writes().length, 1);
  assert.deepEqual((await db.loadTrip(trip.tripId)).expenses.map(item => item.amountMinor), [725]);
});

test('partial edits translate the masking notice while identical user text stays literal', async t => {
  const { page, url, trip, db, control, click, field, saved, writes } = await setup(t);
  const hidden = 'Edited (saved text hidden)';
  await page.goto(url);
  await click('Edit trip');
  await field('Trip name').fill('Harbór');
  await field('Notes').fill(hidden);
  await saved();
  await db.saveTrip(updateTrip(trip, { title: 'Private replacement' }), trip.revision);
  await page.reload();
  await page.getByRole('button', { name: 'Compare changes' }).waitFor();
  control.denied = true;
  await click('Compare changes');
  await field('Your unsaved input').waitFor();
  await page.locator('#language').selectOption('es');
  const copy = field(planner['Your unsaved input']);
  const text = await copy.inputValue();
  assert.ok(text.includes(planner['Trip name'] + ' · ' + planner[hidden]));
  assert.ok(text.includes(planner.Notes + ' · ' + hidden));
  assert.doesNotMatch(text, /Harb|Private replacement/);
  await copy.focus();
  await copy.evaluate(node => node.setSelectionRange(2, 7));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  assert.deepEqual(await copy.evaluate(node => [node.selectionStart, node.selectionEnd]), [2, 7]);
  await page.locator('#language').selectOption('en');
  assert.ok((await field('Your unsaved input').inputValue()).includes('Trip name · ' + hidden));
  control.denied = false;
  await click('Check again');
  await page.getByRole('table', { name: 'Review changes' }).getByText('Harbór', { exact: true }).waitFor();
  assert.equal(writes().length, 0);
});

test('an offline conflict warning switches languages without clearing reviewed choices', async t => {
  const { page, url, db, trip, field, click, saved, control, writes } = await setup(t);
  await page.goto(url);
  await click('Edit trip');
  await field('Trip name').fill('Café');
  await saved();
  await db.saveTrip(updateTrip(trip, { title: 'Saved title' }), trip.revision);
  await page.reload();
  await click('Compare changes');
  await field('Use mine for Trip name').check();
  control.interrupt = true;
  const refresh = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await refresh();
  const warning = page.locator('.owner-conflict [role=status]');
  const message = 'Could not check the latest trip. Check your connection.';
  assert.equal(await warning.innerText(), message);
  await page.locator('#language').selectOption('es');
  assert.equal(await warning.innerText(), planner[message]);
  const choice = page.getByRole('checkbox', { name: planner['Use mine for '] + planner['Trip name'] });
  assert.ok(await choice.isChecked());
  control.interrupt = false;
  await refresh();
  await warning.waitFor({ state: 'hidden' });
  assert.ok(await choice.isChecked());
  await click(planner['Reapply reviewed changes']);
  assert.equal(await field(planner['Trip name']).inputValue(), 'Café');
  assert.equal(writes().length, 0);
});

test('the hosted all-clear note uses the selected language with no open tasks', async t => {
  const { page, url, button } = await setup(t);
  await page.goto(url);
  await button('Edit trip').waitFor();
  await page.locator('#language').selectOption('es');
  const note = page.locator('#overview-tasks-note');
  assert.equal(await note.innerText(), planner['All clear']);
  await page.locator('#language').selectOption('en');
  assert.equal(await note.innerText(), 'All clear');
});

for (const [destination, status] of [['pending library', 409], ['filtered library', 503], ['another trip', 0], ['failed library', 409]]) {
  test('an earlier archive failure stays visible across language changes · ' + destination, async t => {
    const { page, url, button, click, db, trip, errors } = await setup(t);
    const neighbor = await db.saveTrip(createTrip({ title: 'Next trip', relativeDays: 1 }));
    await page.setViewportSize({ width: 320, height: 700 });
    await page.goto(url);
    await button('Archive').waitFor();
    const saveStarted = Promise.withResolvers(), finishSave = Promise.withResolvers();
    const listStarted = Promise.withResolvers(), finishList = Promise.withResolvers();
    let attempts = 0;
    await page.route('**/planner/api', async route => {
      const { action } = route.request().postDataJSON();
      if (action === 'save') {
        attempts++;
        saveStarted.resolve();
        await finishSave.promise;
        return status ? route.fulfill({ status, body: 'Private response' }) : route.abort();
      }
      if (action === 'list') {
        listStarted.resolve();
        if (destination === 'pending library') await finishList.promise;
        if (destination === 'failed library') return route.fulfill({ status: 503 });
      }
      return route.fallback();
    });
    const menu = page.locator('#language');
    const workspace = page.locator('#workspace');
    const message = 'Could not confirm an earlier change. Check the original trip before trying again.';
    const warning = page.getByRole('alert').filter({ hasText: message });
    try {
      await click('Archive');
      await saveStarted.promise;
      await click('My trips');
      await listStarted.promise;
      if (destination === 'filtered library') {
        await button('Harbor').waitFor();
        await page.getByRole('searchbox').fill('Harbor');
      } else if (destination === 'another trip') {
        await click(neighbor.title);
        await button('Edit trip').waitFor();
        await button('Edit trip').focus();
      } else if (destination === 'failed library') await button('Retry').waitFor();
      const focus = await page.evaluateHandle(() => document.activeElement);
      const finished = page.waitForEvent(status ? 'requestfinished' : 'requestfailed', req =>
        req.url().endsWith('/planner/api') && req.postDataJSON().action === 'save');
      finishSave.resolve();
      await finished;
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.ok(await warning.isVisible());
      assert.ok(await focus.evaluate(node => node === document.activeElement));
      if (destination === 'pending library') {
        assert.equal(await page.locator('#storage-status').innerText(), 'Loading your planner…');
        finishList.resolve();
        await button('Harbor').waitFor();
      }
      assert.ok(await warning.isVisible());
      await menu.selectOption('es');
      assert.ok(await page.getByRole('alert').filter({ hasText: planner[message] }).isVisible());
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      assert.doesNotMatch(await page.locator('body').innerText(), /Private response/);
      await menu.selectOption('en');
      assert.ok(await warning.isVisible());
      if (destination === 'another trip') {
        assert.equal(await workspace.getAttribute('data-active'), neighbor.tripId);
        assert.equal(await page.locator('h1').innerText(), neighbor.title);
        assert.equal(new URL(page.url()).hash, '#trip=' + neighbor.tripId);
        await click('My trips');
        await button('Harbor').waitFor();
      } else {
        assert.equal(await workspace.locator('*').count(), 0);
        assert.equal(await workspace.getAttribute('data-active'), null);
        if (destination === 'filtered library') assert.equal(await page.getByRole('searchbox').inputValue(), 'Harbor');
        if (destination === 'failed library') {
          assert.ok(await button('Retry').isVisible());
          assert.ok(await page.locator('#error').isVisible());
        } else {
          await click('Harbor');
          await button('Edit trip').waitFor();
        }
      }
      if (destination !== 'failed library') assert.ok(await warning.isHidden());
      assert.equal(attempts, 1);
      assert.deepEqual(await db.loadTrip(trip.tripId), trip);
      assert.deepEqual(errors, []);
    } finally {
      finishSave.resolve();
      finishList.resolve();
    }
  });
}

test('a Spanish date review keeps approval pending through failed foreground checks', async t => {
  const { page, url, field, button, click, control, writes } = await setup(t);
  await page.goto(url);
  await button('Edit trip').waitFor();
  await page.locator('#language').selectOption('es');
  await click(planner['Edit trip']);
  await field(planner['Start date']).fill('2030-09-08');
  await click(planner['Save changes']);
  const review = page.getByRole('dialog', { name: planner['Review date changes'] });
  const apply = button(planner['Apply dates']);
  await apply.focus();
  const warning = review.locator('[data-date-status][role=status]');
  const refresh = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  control.interrupt = true;
  for (let i = 0; i < 2; i++) {
    const failed = page.waitForEvent('requestfailed', request => request.postDataJSON()?.action === 'load');
    await refresh();
    await failed;
    assert.equal(await warning.innerText(), planner['Could not check the latest trip. Check your connection.']);
    assert.ok(await apply.evaluate(node => node === document.activeElement));
  }
  control.interrupt = false;
  await refresh();
  await warning.waitFor({ state: 'hidden' });
  assert.ok(await apply.evaluate(node => node === document.activeElement));
  assert.equal(writes().length, 0);
});

test('a Spanish payment stays locked across repeated Escape and a platform dismissal', async t => {
  const { page, url, field, button, click, trip, db, control, writes } = await setup(t);
  control.draftKey = null;
  await page.goto(url);
  await button('Add expense').waitFor();
  await page.locator('#language').selectOption('es');
  await click(planner['Add expense']);
  await field(planner.Description).fill('Café');
  await field(planner.Amount).fill('7,25');
  control.lostAck = control.interrupt = true;
  await click(planner['Save expense']);
  const dialog = page.locator('dialog[open]');
  const check = button(planner['Check again']);
  await check.waitFor();
  assert.equal(await dialog.getAttribute('closedby'), 'none');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  assert.ok(await check.isVisible());
  // Exercise the fallback for a system close without a cancel event.
  await dialog.evaluate(node => node.close());
  await check.waitFor();
  assert.equal(await field(planner.Description).inputValue(), 'Café');
  assert.equal(await field(planner.Amount).inputValue(), '7,25');
  assert.ok(await button(planner.Cancel).isDisabled());
  control.lostAck = control.interrupt = false;
  await check.click();
  await page.getByText(planner['This expense was already saved. Check the saved record before editing again.']).waitFor();
  assert.equal(await dialog.getAttribute('closedby'), null);
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(writes().length, 1);
  assert.deepEqual((await db.loadTrip(trip.tripId)).expenses.map(e => e.amountMinor), [725]);
});

for (const change of ['clear', 'replace']) {
  test('Spanish task expiry offers only edited text and a localized marker on ' + change, async t => {
    const { page, url, control, click, field, button, writes, storage, errors } = await setup(t);
    control.draftKey = null;
    await page.setViewportSize({ width: 320, height: 700 });
    await page.goto(url);
    await button('Edit trip').waitFor();
    const menu = page.locator('#language');
    await menu.selectOption('es');
    await page.getByText(planner['Prepare for departure'], { exact: true }).click();
    await click(planner['Add task']);
    const text = 'Café · Empty';
    await field(planner.Task).fill(text);
    const zone = field(planner['Deadline time zone']);
    const initial = await zone.inputValue();
    assert.ok(initial.length > 1);
    if (change === 'clear') {
      await zone.selectText();
      await page.keyboard.press('Backspace');
    } else await zone.fill(initial.slice(0, -1));
    await expireLoads(page);
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    const title = page.locator('dialog[open] h2[role=alert]');
    assert.equal(await title.innerText(), planner[expired]);
    assert.ok(await title.evaluate(node => node === document.activeElement));
    const dialog = page.getByRole('dialog', { name: planner['Unsaved changes'] });
    const copy = dialog.getByRole('textbox', { name: planner['Your unsaved input'] });
    const marker = change === 'clear' ? 'Empty' : 'Edited (saved text hidden)';
    assert.equal(await copy.inputValue(), '1 · ' + text + '\n2 · ' + planner[marker]);
    assert.ok(await copy.evaluate(node => node.readOnly));
    assert.ok(await dialog.getByText(planner['Select and copy your edits before leaving. Saved details are hidden.']).isVisible());
    assert.ok(await button(planner['Sign in again']).isVisible());
    assert.doesNotMatch(await page.locator('body').innerText(), /Harbor|One|Two|Private response/);
    assert.ok(!(await storage()).includes(text));
    assert.equal(page.url(), url);
    if (change === 'clear') {
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
      await menu.selectOption('en');
      await click('Sign in again');
    } else await click(planner['Sign in again']);
    await page.getByText('Sign in', { exact: true }).waitFor();
    assert.equal(writes().length, 0);
    assert.deepEqual(errors, []);
  });
}

test('a Spanish reload after a confirmed payment cannot revoke its receipt offline', async t => {
  const { page, url, trip, db, field, click, button, control, writes } = await setup(t);
  await page.goto(url);
  await button('Add expense').waitFor();
  await page.locator('#language').selectOption('es');
  await click(planner['Add expense']);
  await field(planner.Description).fill('Harbor fare');
  await field(planner.Amount).fill('8,75');
  control.lostAck = true;
  await click(planner['Save expense']);
  await page.getByText(planner['This expense was already saved. Check the saved record before editing again.']).waitFor();
  control.interrupt = true;
  await click(planner['Discard draft and reload']);
  await page.getByText(planner['Could not check the latest trip. Check your connection.']).waitFor();
  assert.ok(await button(planner.Cancel).isEnabled());
  assert.equal(await button(planner['Reopen planner']).count(), 0);
  await page.keyboard.press('Escape');
  await page.locator('#workspace').getByText('Harbor fare', { exact: true }).first().waitFor();
  assert.equal(writes().length, 1);
  assert.deepEqual((await db.loadTrip(trip.tripId)).expenses.map(item => item.amountMinor), [875]);
});

test('Spanish passive offline checks keep selection and Save, then return focus after retry', async t => {
  const { page, url, click, field, button, control, db, trip, writes, errors } = await setup(t);
  await page.setViewportSize({ width: 320, height: 680 });
  await page.goto(url);
  await button('Edit trip').waitFor();
  await page.locator('#language').selectOption('es');
  await click(planner['Edit trip']);
  const notes = field(planner.Notes);
  const text = 'Café · Check again';
  await notes.fill(text);
  await notes.evaluate(node => node.setSelectionRange(1, 4));
  const save = button(planner['Save changes']);
  const retry = button(planner['Check again']);
  const warning = page.getByRole('dialog').getByRole('status')
    .filter({ hasText: planner['Could not check the latest trip. Check your connection.'] });
  control.interrupt = true;
  for (let i = 0; i < 2; i++) {
    const failed = page.waitForEvent('requestfailed', req => req.postDataJSON()?.action === 'load');
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await failed;
    await page.getByText(planner['Could not check the latest trip. Check your connection.'], { exact: true }).waitFor();
    assert.deepEqual(await notes.evaluate(n => [document.activeElement === n, n.selectionStart, n.selectionEnd]), [true, 1, 4]);
    assert.equal(await notes.inputValue(), text);
    assert.ok(await save.isVisible() && await save.isEnabled());
    assert.ok(await retry.isVisible());
    assert.equal(await warning.innerText(), planner['Could not check the latest trip. Check your connection.']);
    assert.equal(writes().length, 0);
  }
  control.interrupt = false;
  await retry.focus();
  await retry.scrollIntoViewIfNeeded();
  await page.keyboard.press('Enter');
  await retry.waitFor({ state: 'detached' });
  assert.ok(await save.evaluate(node => {
    const box = node.getBoundingClientRect();
    const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return document.activeElement === node && node.contains(hit);
  }));
  await page.keyboard.press('Enter');
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  assert.deepEqual(writes().map(row => row.expectedRevision), [trip.revision]);
  assert.equal((await db.loadTrip(trip.tripId)).planning.notes, text);
  assert.deepEqual(errors, []);
});

for (const moved of [false, true]) {
  test('Spanish blocked comparison isolates the changed field when the activity ' + (moved ? 'moved' : 'date changed'), async t => {
    const { page, url, trip, db, click, field, button, writes, errors } = await setup(t);
    const base = await db.saveTrip(addVisit(trip, trip.days[0].dayId, { name: 'Garden', note: 'Original' }), trip.revision);
    const id = base.days[0].visits[0].visitId;
    await page.goto(url);
    await button('Edit activity').waitFor();
    await page.locator('#language').selectOption('es');
    await click(planner['Edit activity']);
    const mine = 'Café · Unavailable';
    await field(planner.Note).fill(mine);
    const next = moved ? moveVisit(base, id, trip.days[1].dayId)
      : updateTrip(editVisit(base, id, { note: 'Walk' }), { startDate: '2030-09-10', endDate: '2030-09-11' });
    await db.saveTrip(next, base.revision);
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    const issue = moved ? 'This item was moved, removed or completed.' : 'The day changed. Check the date in a new form.';
    await page.getByText(planner[issue], { exact: true }).waitFor();
    const rows = page.getByRole('table', { name: planner['Review changes'] }).locator('tbody');
    assert.equal(await rows.count(), 1);
    assert.equal(await rows.locator('th').textContent(), planner.Note + planner['Originally · '] + 'Original');
    assert.deepEqual(await rows.locator('td').allTextContents(), [mine, moved ? planner.Unavailable : 'Walk']);
    assert.equal(await button(planner['Reapply reviewed changes']).count(), 0);
    assert.ok(await button(planner['Discard draft and reload']).isVisible());
    assert.equal(writes().length, 0);
    assert.deepEqual(errors, []);
  });
}

test('active trip tab labels follow the language and keep private names out of browser history', async t => {
  const { page, url, trip, button, click } = await setup(t);
  await page.goto(url);
  await button('Edit trip').waitFor();
  for (const language of ['en', 'es', 'en']) {
    await page.locator('#language').selectOption(language);
    const label = 'Trip · Travel Planner';
    assert.equal(await page.title(), language === 'es' ? planner[label] : label);
    assert.equal(await page.locator('h1').innerText(), trip.title);
  }
  await click('My trips');
  await button(trip.title).waitFor();
  assert.equal(await page.title(), 'My trips · Travel Planner');
});

test('a confirmed dated copy reports the recovered save in Spanish without inserting again', async t => {
  const { page, url, db, button, click, field, control, writes } = await setup(t);
  const idea = await db.saveTrip(createTrip({ title: 'Weekend idea', relativeDays: 2 }));
  await page.goto(url.split('#')[0] + '#trip=' + idea.tripId);
  await button('Add dates').waitFor();
  await page.locator('#language').selectOption('es');
  await click(planner['Add dates']);
  await field(planner['Start date']).fill('2032-07-01');
  await click(planner['Create dated trip']);
  control.lostAck = true;
  await click(planner['Apply dates']);
  await page.getByRole('dialog').first().waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#storage-status').innerText(), planner['Saved to cloud']);
  assert.equal(writes().length, 1);
  assert.equal((await db.listTrips()).filter(item => item.title === idea.title && item.startDate).length, 1);
  assert.deepEqual(await db.loadTrip(idea.tripId), idea);
});

test('a workspace switch keeps open panels, the selected weather stop and an unsaved operator link', async t => {
  const { mergeData } = await import('../../src/domain/route-data.mjs');
  const { page, url, db, trip, button, writes, errors } = await setup(t);
  const day = trip.days[0].dayId;
  const first = addVisit(trip, day, { name: 'Hill', location: 'Top', timeZone: 'Europe/Paris' });
  const next = addVisit(first, day, { name: 'Port', location: 'Bay', city: 'City', mode: 'train', timeZone: 'Asia/Tokyo' });
  const stops = next.days[0].visits.map(({ visitId }, index) => ({ visitId, latitude: index, longitude: index }));
  next.routeData = mergeData(undefined, { stops });
  const original = await db.saveTrip(next, trip.revision);
  await page.goto(url);
  await page.setViewportSize({ width: 320, height: 680 });
  await button('Edit trip').waitFor();
  const operator = page.locator('.leg input[type=url]');
  const picker = page.locator('select[name=stop]');
  const urlDraft = 'https://example.invalid/Café';
  await page.locator('.leg summary').click();
  await operator.fill(urlDraft);
  await page.getByText('Weather & clothing', { exact: true }).click();
  await picker.selectOption(stops[1].visitId);
  await page.getByText('Reservations', { exact: true }).click();
  for (const language of ['es', 'en']) {
    await page.locator('#language').selectOption(language);
    assert.equal(await operator.inputValue(), urlDraft);
    assert.equal(await picker.inputValue(), stops[1].visitId);
    assert.ok(await operator.isVisible() && await picker.isVisible());
    assert.ok(await page.locator('#trip-bookings').evaluate(node => node.open));
    await page.getByText(/Asia\/Tokyo · 1, 1/).waitFor();
    assert.equal(await page.locator('.leg summary').count(), 1);
  }
  await page.locator('select[name=day]').selectOption('1');
  await page.locator('#language').selectOption('es');
  assert.equal(await operator.count(), 0);
  assert.equal(writes().length, 0);
  assert.deepEqual(await db.loadTrip(trip.tripId), original);
  assert.deepEqual(errors, []);
});

test('constraint messages preserve native English detail and explain Spanish steps, lengths and dates', async t => {
  const { page, url, button, click, field, writes } = await setup(t);
  await page.goto(url);
  await button('Edit trip').waitFor();
  await page.getByText('Prepare for departure', { exact: true }).click();
  await click('Add task');
  const days = field('Days before departure');
  await days.fill('1.5');
  const before = await days.evaluate(node => node.validationMessage);
  assert.ok(before);
  const validate = node => {
    node.checkValidity();
    return node.validationMessage;
  };
  assert.equal(await days.evaluate(validate), before);
  await page.keyboard.press('Escape');
  await page.locator('#language').selectOption('es');
  await click(planner['Add task']);
  const translated = field(planner['Days before departure']);
  await translated.fill('1.5');
  assert.equal(await translated.evaluate(validate), planner['Enter a whole number.']);
  await translated.fill('2');
  assert.equal(await translated.evaluate(validate), '');
  const task = field(planner.Task);
  await task.evaluate(node => { node.minLength = 4; });
  await task.fill('abc');
  assert.equal(await task.evaluate(validate), planner['Use at least {0} characters.'].replace('{0}', '4'));
  await task.evaluate(node => { node.maxLength = 5; });
  await task.fill('abcdef');
  await task.evaluate(node => { node.maxLength = 4; });
  assert.equal(await task.evaluate(validate), planner['Use at most {0} characters.'].replace('{0}', '4'));
  await task.evaluate(node => { node.pattern = '[A-Z]+'; });
  await task.fill('abcd');
  assert.equal(await task.evaluate(validate), planner['Use the required format.']);
  await task.evaluate(node => {
    node.type = 'datetime-local';
    node.min = '2030-04-21T11:24';
    node.value = '2030-04-21T11:23';
    node.dispatchEvent(new InputEvent('input', { bubbles: true }));
  });
  assert.equal(await task.evaluate(validate), planner['Enter a value of at least {0}.'].replace('{0}', '21/04/2030 11:24'));
  assert.equal(writes().length, 0);
});

test('Spanish private copy validation blocks a contact link and accepts a date range before sending', async t => {
  const { page, url, click, field, button, errors } = await setup(t);
  const attempts = [];
  await page.route('**/planner/api', route => {
    const body = route.request().postDataJSON();
    if (body.action !== 'duplicate') return route.fallback();
    attempts.push(body.options.title);
    return route.abort();
  });
  await page.goto(url);
  await button('Duplicate trip').waitFor();
  await page.locator('#language').selectOption('es');
  await click(planner['Duplicate trip']);
  const name = field(planner['Copy name']);
  const alert = page.getByRole('dialog').getByRole('alert');
  await name.fill('https://example.invalid/');
  await click(planner['Create private copy']);
  assert.equal(await alert.innerText(), planner['Remove contact or booking details from the copy name.']);
  assert.deepEqual(attempts, []);
  const title = 'Café 2032-03-01 - 2032-03-08';
  await name.fill(title);
  await click(planner['Create private copy']);
  await alert.filter({ hasText: planner['No response confirming your copy. Retry here with the same choices, or check My trips and Trash.'] }).waitFor();
  assert.deepEqual(attempts, [title]);
  assert.deepEqual(errors, []);
});

test('an archived trip replaces an old list when private settings finish after the write', async t => {
  const { page, url, click, button, db, trip, writes, errors } = await setup(t);
  await page.goto(url);
  await button('Archive').waitFor();
  const write = Promise.withResolvers(), settings = Promise.withResolvers();
  const action = request => request.url().endsWith('/planner/api') ? request.postDataJSON().action : null;
  let lists = 0;
  await page.route('**/planner/api', async route => {
    const type = action(route.request());
    if (type === 'save') await write.promise;
    if (type === 'private') await settings.promise;
    if (type === 'list') lists++;
    return route.fallback();
  });
  try {
    const saving = page.waitForRequest(request => action(request) === 'save');
    await click('Archive');
    await saving;
    const listed = page.waitForEvent('requestfinished', request => action(request) === 'list');
    await click('My trips');
    await listed;
    assert.equal((await db.loadTrip(trip.tripId)).planning?.archived ?? false, false);
    const saved = page.waitForEvent('requestfinished', request => action(request) === 'save');
    write.resolve();
    await saved;
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal((await db.loadTrip(trip.tripId)).planning.archived, true);
    const language = page.locator('#language');
    await language.selectOption('es');
    settings.resolve();
    const card = page.locator('#trips li').filter({ hasText: trip.title });
    await card.getByText(planner['Review trip'], { exact: true }).waitFor({ timeout: 2500 });
    assert.ok((await card.locator('.trip-stage').innerText()).startsWith(planner['Archived · ']));
    assert.equal(await page.locator('h1').innerText(), planner['My trips']);
    assert.ok(await page.locator('#workspace').isHidden());
    assert.equal(lists, 2);
    assert.equal(writes().length, 1);
    assert.deepEqual(errors, []);
  } finally {
    write.resolve();
    settings.resolve();
  }
});

for (const pending of [false, true]) {
  test('an archive error survives translation on the same trip · pending ' + pending, async t => {
    const { page, url, click, button, errors } = await setup(t);
    await page.goto(url);
    const entered = Promise.withResolvers(), release = Promise.withResolvers();
    let attempts = 0;
    await page.route('**/planner/api', async route => {
      if (route.request().postDataJSON().action !== 'save' || ++attempts > 1) return route.fallback();
      entered.resolve();
      await release.promise;
      return route.fulfill({ status: 503, body: 'Private response' });
    });
    const message = 'The planner could not confirm this request. Reload before trying again.';
    const alert = page.locator('.idea-panel > [role=alert]');
    const menu = page.locator('#language');
    try {
      await click('Archive');
      await entered.promise;
      if (pending) await menu.selectOption('es');
      release.resolve();
      await alert.waitFor({ timeout: 3000 });
      if (!pending) await menu.selectOption('es');
      assert.equal(await alert.innerText(), planner[message]);
      assert.equal(await alert.isVisible(), true);
      await menu.selectOption('en');
      assert.equal(await alert.innerText(), message);
      assert.equal(attempts, 1);
      await click('Archive');
      await button('Unarchive').waitFor();
      assert.equal(await alert.isVisible(), false);
      assert.equal(attempts, 2);
      assert.deepEqual(errors, []);
    } finally { release.resolve(); }
  });
}

test('translation keeps independent operator, travel mode and file review alerts on one trip', async t => {
  const { page, url, db, trip, button, errors } = await setup(t);
  const day = trip.days[0].dayId;
  const first = addVisit(trip, day, { name: 'Hill', location: 'Top', timeZone: 'Europe/Paris' });
  const next = addVisit(first, day, { name: 'Port', location: 'Bay', city: 'City', mode: 'train', timeZone: 'Asia/Tokyo' });
  const original = await db.saveTrip(next, trip.revision);
  await page.goto(url);
  await button('Edit trip').waitFor();
  await page.route('**/planner/api', route => route.request().postDataJSON().action === 'save'
    ? route.fulfill({ status: 503 }) : route.fallback());
  await page.locator('.leg summary').click();
  await page.locator('.leg input[type=url]').fill('http://example.invalid');
  await button('Save link').click();
  await page.getByLabel('Travel mode to Port').selectOption('walking');
  await page.locator('#proposal-file').setInputFiles({
    name: 'invalid.json', mimeType: 'application/json', buffer: Buffer.from('{'),
  });
  const keys = [
    'Enter a public HTTPS link without credentials.',
    'Could not save this travel mode. Reopen the trip and try again.',
    'Cannot review this proposal. Check the trip, permissions, format and revision.',
  ];
  for (const lang of ['en', 'es', 'en']) {
    await page.locator('#language').selectOption(lang);
    for (const key of keys) {
      const alert = page.getByRole('alert').filter({ hasText: lang === 'es' ? planner[key] : key });
      await alert.waitFor({ timeout: 1800 });
    }
  }
  assert.deepEqual(await db.loadTrip(trip.tripId), original);
  assert.deepEqual(errors, []);
});

for (const editing of [false, true]) {
  test('an archive saved after reopening the same trip respects the newer view · editing ' + editing, async t => {
    const { page, url, click, button, db, trip, errors, writes } = await setup(t);
    await page.goto(url);
    const entered = Promise.withResolvers(), finish = Promise.withResolvers();
    await page.route('**/planner/api', async route => {
      if (route.request().postDataJSON().action === 'save') {
        entered.resolve();
        await finish.promise;
      }
      return route.fallback();
    });
    try {
      await click('Archive');
      await entered.promise;
      await click('My trips');
      await click(trip.title);
      await button('Archive').waitFor();
      await page.locator('select[name=day]').selectOption('1');
      if (editing) {
        await click('Edit trip');
        await page.getByLabel('Trip name', { exact: true }).fill('Keep this draft');
      }
      finish.resolve();
      if (editing) {
        const notice = 'An earlier edit was saved. Reopen this trip from My trips before making another change.';
        await page.getByText(notice, { exact: true }).waitFor({ state: 'attached', timeout: 2000 });
        assert.equal(await page.getByLabel('Trip name', { exact: true }).inputValue(), 'Keep this draft');
        await click('Cancel');
        await page.locator('#language').selectOption('es');
        await page.getByText(planner[notice], { exact: true }).waitFor();
        await page.locator('#language').selectOption('en');
        await click('My trips');
        await click(trip.title);
        assert.equal(await page.getByText(notice, { exact: true }).isVisible(), false);
      }
      await button('Unarchive').waitFor({ timeout: 2000 });
      if (!editing) assert.equal(await page.locator('select[name=day]').inputValue(), '1');
      await click('Unarchive');
      await button('Archive').waitFor();
      assert.equal(writes().length, 2);
      assert.equal((await db.loadTrip(trip.tripId)).revision, trip.revision + 2);
      assert.deepEqual(errors, []);
    } finally { finish.resolve(); }
  });
}

for (const success of [false, true]) {
  test('a translated travel mode stays locked until its write finishes · success ' + success, async t => {
    const { page, url, db, trip, errors } = await setup(t);
    const day = trip.days[0].dayId;
    const first = addVisit(trip, day, { name: 'Square', location: 'West' });
    const next = addVisit(first, day, { name: 'Bay', location: 'East', mode: 'train' });
    const saved = await db.saveTrip(next, trip.revision);
    await page.goto(url);
    const mode = page.getByLabel('Travel mode to Bay');
    const entered = Promise.withResolvers(), reply = Promise.withResolvers();
    let writes = 0;
    await page.route('**/planner/api', async route => {
      if (route.request().postDataJSON().action !== 'save') return route.fallback();
      writes++;
      entered.resolve();
      await reply.promise;
      return success ? route.fallback() : route.fulfill({ status: 503 });
    });
    try {
      await mode.selectOption('walking');
      await entered.promise;
      for (const lang of ['es', 'en']) {
        await page.locator('#language').selectOption(lang);
        const current = page.getByLabel((lang === 'es' ? planner['Travel mode to '] : 'Travel mode to ') + 'Bay');
        assert.equal(await current.isDisabled(), true);
        assert.equal(await current.inputValue(), 'walking');
      }
      reply.resolve();
      if (success) await page.getByText('Saved to cloud').waitFor();
      else await page.getByText('Could not save this travel mode. Reopen the trip and try again.').waitFor();
      assert.equal(await mode.isDisabled(), false);
      assert.equal(await mode.inputValue(), success ? 'walking' : 'train');
      assert.equal(writes, 1);
      assert.equal((await db.loadTrip(trip.tripId)).revision, saved.revision + Number(success));
      assert.deepEqual(errors, []);
    } finally { reply.resolve(); }
  });
}

test('opening and reloading change history binds labels and dates to the active language without an extra read', async t => {
  const { page, click, url } = await setup(t);
  const held = Promise.withResolvers();
  const at = Date.UTC(2035, 1, 8, 19, 25);
  let reads = 0;
  await page.route('**/planner/api', async route => {
    if (route.request().postDataJSON().action !== 'history') return route.fallback();
    reads++;
    await held.promise;
    return route.fulfill({ json: {
      topics: ['all', 'itinerary', 'spending', 'reservations', 'private'],
      entries: [{ at, revision: 3, author: 'editor', changes: [
        { item: 'visit', operation: 'rescheduled', day: 2, number: 1, count: 3 },
      ] }],
    } });
  });
  await page.goto(url);
  await page.getByRole('button', { name: 'Change history', exact: true }).waitFor();
  await page.locator('#language').selectOption('es');
  await click(planner['Change history']);
  const panel = page.locator('#trip-history');
  assert.equal(await panel.locator('h2').textContent(), planner['Trip history']);
  assert.equal(await panel.locator('[role=status]').textContent(), planner['Loading changes…']);
  await page.locator('#language').selectOption('en');
  held.resolve();
  await panel.getByText('Rescheduled · Day 2 · Stop 1 and 2 more', { exact: true }).waitFor();
  await page.locator('#language').selectOption('es');
  const stamp = await page.evaluate(value => new Date(value).toLocaleString('es-ES',
    { dateStyle: 'medium', timeStyle: 'short' }), at);
  assert.equal(await panel.locator('time').textContent(), stamp);
  assert.ok((await panel.innerText()).includes(planner.Rescheduled));
  assert.equal(await panel.locator('option:checked').textContent(), planner['All changes']);
  assert.equal(reads, 1);
  await click(planner['Change history']);
  await page.locator('#language').selectOption('en');
  await click('Change history');
  await panel.getByText('Revision 3 · Editor').waitFor();
  assert.equal(await panel.locator('h2').textContent(), 'Trip history');
  assert.equal(reads, 2);
});

test('a Spanish owner compares version dates and literal stop data before preserving a failed restore request', async t => {
  const { page, url, click } = await setup(t);
  const at = Date.UTC(2030, 2, 24, 8);
  const first = Promise.withResolvers();
  const saves = [];
  await page.route('**/planner/api', async route => {
    const input = route.request().postDataJSON();
    if (input.action === 'itineraries') {
      return route.fulfill({ json: { versions: [{ id: 'sample', revision: 1, at }] } });
    }
    if (input.action === 'previewItinerary') {
      const stop = { name: 'Trip', day: 2, time: '10:00', durationMinutes: 20, mode: 'walking', city: 'Meals', position: 1 };
      return route.fulfill({ json: { review: 'sample', changes: [{ before: stop, after: { ...stop, day: 1 } }] } });
    }
    if (input.action === 'restoreItinerary') {
      saves.push(input);
      if (saves.length === 1) await first.promise;
      return route.fulfill({ status: saves.length === 1 ? 503 : 409 });
    }
    return route.fallback();
  });
  await page.goto(url);
  await page.getByRole('button', { name: 'Itinerary versions' }).waitFor();
  await page.locator('#language').selectOption('es');
  const dialog = page.getByRole('dialog');
  await click(planner['Itinerary versions']);
  const stamp = await page.evaluate(value => new Date(value).toLocaleString('es-ES',
    { dateStyle: 'medium', timeStyle: 'short' }), at);
  assert.equal(await dialog.locator('time').textContent(), stamp);
  await click(planner['Compare revision {0}'].replace('{0}', '1'));
  await dialog.locator('article').waitFor();
  assert.equal(await dialog.getByText('Trip', { exact: true }).count(), 2);
  for (const text of ['Meals', planner.walking, planner.Current, planner['After restore']]) {
    assert.ok((await dialog.innerText()).includes(text));
  }
  await click(planner['Restore as new revision']);
  await dialog.getByText(planner['Restoring itinerary…']).waitFor();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  assert.ok(await dialog.isVisible());
  first.resolve();
  const error = dialog.getByRole('alert');
  await error.waitFor();
  assert.ok(await error.evaluate(node => document.activeElement === node));
  await click(planner['Retry same restore']);
  await dialog.getByText(planner['The trip or itinerary history changed. Reopen the trip and compare again.']).waitFor();
  assert.equal(saves.length, 2);
  assert.deepEqual(saves[0], saves[1]);
  assert.equal(await dialog.getByRole('button', { name: planner['Retry same restore'] }).count(), 0);
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  assert.ok(await page.getByRole('button', { name: planner['Itinerary versions'] }).evaluate(node => document.activeElement === node));
});

test('poll approval stays locked through a lost reply and retries the exact review without a second choice', async t => {
  const { page, url, click, trip } = await setup(t);
  const start = Promise.withResolvers(), release = Promise.withResolvers();
  const saves = [];
  const winner = { status: 'closed', id: 'one', kind: 'destination', labels: ['Bay', 'Lake'], counts: [1, 0], leaders: [0] };
  await page.route('**/planner/api', async route => {
    const body = route.request().postDataJSON();
    if (body.action !== 'poll') return route.fallback();
    const { input } = body;
    if (input.op === 'load') return route.fulfill({ json: { poll: winner } });
    if (input.op === 'preview') {
      return route.fulfill({ json: { kind: 'destination', label: 'Bay', review: 'approved', day: null } });
    }
    saves.push(input);
    if (saves.length === 1) {
      start.resolve();
      await release.promise;
      return route.abort();
    }
    return route.fulfill({ status: 409 });
  });
  await page.goto(url);
  await click('Group poll');
  await click('Review outcome');
  await page.getByText('Add Bay to the trip destinations?').waitFor();
  const apply = page.getByRole('button', { name: 'Apply to trip' });
  await apply.click();
  await start.promise;
  const locked = await page.getByRole('button', { name: 'Group poll' }).isDisabled();
  await page.locator('#language').selectOption('es');
  release.resolve();
  assert.ok(locked);
  await page.locator('#group-poll [role=alert]').waitFor();
  await click(planner['Apply to trip']);
  await page.getByText(planner['The poll or trip changed. Reopen the trip and review the outcome again.']).waitFor();
  assert.deepEqual(saves[0], saves[1]);
  assert.equal(saves.length, 2);
  assert.equal(saves[1].expectedRevision, trip.revision);
  assert.equal(await page.getByRole('button', { name: planner['Apply to trip'] }).count(), 0);
});

test('poll publication needs fresh confirmation after an edit and leaves invalid choices available for correction', async t => {
  const { page, click, url } = await setup(t);
  let submissions = 0;
  await page.route('**/planner/api', async route => {
    const body = route.request().postDataJSON();
    if (body.action !== 'poll') return route.fallback();
    if (body.input.op === 'load') return route.fulfill({ json: { poll: null } });
    submissions++;
    return route.fulfill({ status: 422 });
  });
  await page.goto(url);
  await click('Group poll');
  await click('New poll');
  const first = page.getByLabel('Option 1', { exact: true });
  const second = page.getByLabel('Option 2', { exact: true });
  await first.fill('A');
  await second.fill('B');
  const share = page.getByLabel('These choices are safe to share with everyone on this trip.');
  await share.check();
  await second.fill('a');
  assert.ok(!await share.isChecked());
  await click('Open poll');
  assert.equal(submissions, 0);
  await share.check();
  await click('Open poll');
  await page.getByText('Use distinct public options without contact or booking details.').waitFor();
  assert.equal(await second.inputValue(), 'a');
  assert.equal(submissions, 1);
});

test('the saved language applies to the first library heading while loading, after failure and on retry', async t => {
  const { page, url, click } = await setup(t);
  await page.addInitScript(() => localStorage.setItem('travel-planner:language', 'es'));
  const held = Promise.withResolvers();
  await page.route('**/planner/api', async route => {
    if (route.request().postDataJSON().action !== 'list') return route.fallback();
    await held.promise;
    return route.fulfill({ status: 503 });
  });
  await page.goto(url);
  await page.getByText(planner['Loading your planner…'], { exact: true }).waitFor();
  const heading = page.locator('h1');
  const duringLoad = await heading.textContent();
  held.resolve();
  await page.locator('#retry-library').waitFor();
  assert.equal(duringLoad, planner['My trips']);
  assert.equal(await heading.textContent(), planner['My trips']);
  await page.unroute('**/planner/api');
  await click(planner.Retry);
  await page.getByRole('heading', { level: 1, name: 'Harbor' }).waitFor();
});

test('pasted trip links preserve the draft review and the owner’s selected comparison fields', async t => {
  const { page, db, trip, url, field, click, saved, writes } = await setup(t);
  const other = await db.saveTrip(createTrip({ title: 'Another trip' }));
  const paste = async () => {
    await page.goto(url.replace(trip.tripId, other.tripId));
    await page.waitForURL(url);
    await page.getByText('Finish or cancel your edits before opening a different trip link.').waitFor();
  };
  await page.goto(url);
  await click('Edit trip');
  await field('Trip name').fill('My pending title');
  await saved();
  await db.saveTrip(updateTrip(trip, { title: 'A newer title' }), trip.revision);
  await page.reload();
  await page.locator('#draft-recovery').waitFor();
  await paste();
  await click('Compare changes');
  const mine = field('Use mine for Trip name');
  await mine.check();
  await page.locator('.owner-conflict').waitFor();
  await paste();
  assert.ok(await mine.isChecked());
  await page.getByText('My pending title', { exact: true }).waitFor();
  assert.equal(writes().length, 0);
});

test('a standalone owner conflict also blocks pasted links until reviewed', async t => {
  const { page, db, trip, url, click, writes } = await setup(t);
  const other = await db.saveTrip(createTrip({ title: 'Another trip' }));
  const next = url.replace(trip.tripId, other.tripId);
  await page.goto(url);
  await page.getByRole('heading', { level: 1, name: trip.title }).waitFor();
  await db.saveTrip(updateTrip(trip, { title: 'Saved title' }), trip.revision);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.locator('.owner-conflict').waitFor();
  assert.equal(await page.locator('#draft-recovery, dialog[open]').count(), 0);
  await page.goto(next);
  await page.waitForURL(url);
  await click('Reload trip');
  await page.getByRole('heading', { level: 1, name: 'Saved title' }).waitFor();
  await page.goto(next);
  await page.getByRole('heading', { level: 1, name: other.title }).waitFor();
  assert.equal(writes().length, 0);
});

for (const destination of ['day', 'detached panel', 'editor', 'library']) {
  test('a committed poll application respects the current owner view after switching to ' + destination, async t => {
    const { page, db, url, click, trip, field, requests, errors } = await setup(t);
    const entered = Promise.withResolvers(), resume = Promise.withResolvers();
    t.after(() => resume.resolve());
    const poll = { status: 'closed', id: 'one', kind: 'activity', labels: ['Cove', 'Bay'], counts: [1, 0], leaders: [0] };
    await page.route('**/planner/api', async route => {
      const { action, input } = route.request().postDataJSON();
      if (action !== 'poll') return route.fallback();
      if (input.op === 'load') return route.fulfill({ json: { poll } });
      if (input.op === 'preview') return route.fulfill({ json: { kind: 'activity', label: 'Cove', day: 2, review: 'yes' } });
      assert.equal(input.op, 'apply');
      assert.equal(input.dayId, trip.days[1].dayId);
      const saved = await db.saveTrip(addVisit(trip, input.dayId, { name: 'Cove' }), trip.revision);
      entered.resolve();
      await resume.promise;
      await route.fulfill({ json: { revision: saved.revision, replayed: false } });
    });
    await page.goto(url);
    await click('Group poll');
    await page.getByRole('combobox', { name: 'Add to day' }).selectOption(trip.days[1].dayId);
    await click('Review outcome');
    await click('Apply to trip');
    await entered.promise;
    const picker = page.getByRole('combobox', { name: 'Trip day', exact: true });
    await picker.selectOption('1');
    if (destination === 'detached panel') await page.locator('#group-poll').evaluate(panel => panel.remove());
    if (destination === 'library') {
      await click('My trips');
      await page.locator('#library').waitFor();
    } else if (destination === 'editor') {
      await click('Edit trip');
      await field('Trip name').fill('Unsubmitted');
    }
    const result = page.waitForResponse(r => r.url().endsWith('/planner/api') && r.request().postDataJSON().input?.op === 'apply');
    resume.resolve();
    await (await result).finished();
    if (destination === 'library') {
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.ok(await page.locator('#library').isVisible());
      assert.equal(requests.filter(row => row.action === 'load').length, 1);
    } else if (destination === 'editor') {
      await page.locator('#newer-save').waitFor();
      assert.equal(await field('Trip name').inputValue(), 'Unsubmitted');
    } else {
      await page.locator('strong[id^=activity-]').filter({ hasText: /^Cove$/ }).waitFor();
      assert.equal(await picker.inputValue(), '1');
      await click('Edit trip');
      await field('Trip name').fill('Updated title');
      await click('Save changes');
      await page.getByRole('heading', { name: 'Updated title', level: 1 }).waitFor();
      assert.equal((await db.loadTrip(trip.tripId)).revision, trip.revision + 2);
    }
    assert.deepEqual(errors, []);
  });
}

test('a conflicting poll opening retains the topic and labels and can retry against the latest authorized revision', async t => {
  const { page, url, click, trip } = await setup(t);
  const opens = [];
  await page.route('**/planner/api', async route => {
    const { action, input } = route.request().postDataJSON();
    if (action !== 'poll') return route.fallback();
    if (input.op === 'load') return route.fulfill({ json: { poll: null, tripRevision: trip.revision + opens.length } });
    opens.push(input);
    if (opens.length === 1) return route.fulfill({ status: 409 });
    return route.fulfill({ json: { poll: { kind: input.kind, labels: input.labels, status: 'open', counts: [0, 0, 0],
      leaders: [], mine: null, version: 0, id: 'new' } } });
  });
  await page.goto(url);
  await click('Group poll');
  await click('New poll');
  const topic = page.getByRole('combobox', { name: 'Poll topic' });
  await topic.selectOption('accommodation');
  await click('Add option');
  const labels = ['Port', 'Lake', 'Café'];
  const field = i => page.locator('#group-poll input[type=text]').nth(i);
  for (const [i, label] of labels.entries()) await field(i).fill(label);
  await page.getByRole('checkbox', { name: /choices are safe/ }).check();
  await click('Open poll');
  await page.locator('#group-poll [role=alert]').waitFor();
  assert.equal(await page.locator('#group-poll input[type=text]').count(), 3);
  assert.equal(await topic.inputValue(), 'accommodation');
  await page.locator('#language').selectOption('es');
  await page.getByText(planner['Your options are still here. Try opening again to check the latest revision, or cancel to see the current poll.']).waitFor();
  for (const [i, label] of labels.entries()) assert.equal(await field(i).inputValue(), label);
  await click(planner['Open poll']);
  await page.getByRole('radio', { name: labels[2] }).waitFor();
  assert.deepEqual(opens.map(input => input.expectedRevision), [trip.revision, trip.revision + 1]);
  assert.deepEqual(opens[1], { ...opens[0], expectedRevision: trip.revision + 1 });
});

test('a conflicting poll draft cannot replace a different decision and loses its controls on denial', async t => {
  const { page, url, click, field, trip } = await setup(t);
  const opens = [];
  let loads = 0;
  await page.route('**/planner/api', async route => {
    const { action, input } = route.request().postDataJSON();
    if (action !== 'poll') return route.fallback();
    if (input.op === 'load') {
      if (++loads > 2) return route.fulfill({ status: 403 });
      const poll = loads === 1 ? null : { id: 'other', status: 'closed', kind: 'activity',
        labels: ['Old option', 'Other option'], counts: [1, 0], leaders: [0] };
      return route.fulfill({ json: { poll, tripRevision: trip.revision + 1 } });
    }
    opens.push(input);
    return route.fulfill({ status: 409 });
  });
  await page.goto(url);
  await click('Group poll');
  await click('New poll');
  await field('Option 1').fill('Oak');
  await field('Option 2').fill('Elm');
  await field('Trip day').selectOption('1');
  await page.getByRole('checkbox', { name: /choices are safe/ }).check();
  await click('Open poll');
  await page.getByText(/Your options are still here/).waitFor();
  await click('Open poll');
  await page.getByText(/Another poll has replaced/).waitFor();
  assert.equal(await field('Option 1').inputValue(), 'Oak');
  assert.equal(await field('Option 2').inputValue(), 'Elm');
  await click('Open poll');
  await page.getByText('Poll access ended. Reopen the trip.').waitFor();
  assert.equal(await page.locator('#group-poll input').count(), 0);
  assert.equal(opens.length, 1);
  assert.equal(opens[0].expectedRevision, trip.revision + 1);
});

test('a poll outcome review uses the displayed revision after a late same-trip save keeps sharing controls', async t => {
  const { page, url, click, trip, button, errors } = await setup(t);
  const waiting = Promise.withResolvers(), resume = Promise.withResolvers();
  t.after(() => resume.resolve());
  const poll = { status: 'closed', id: 'first', kind: 'activity', labels: ['Island', 'Coast'], counts: [1, 0], leaders: [0] };
  const reviews = [];
  await page.route('**/planner/api', async route => {
    const { action, input } = route.request().postDataJSON();
    if (action === 'save') {
      waiting.resolve();
      await resume.promise;
    }
    if (action !== 'poll') return route.fallback();
    if (input.op === 'load') return route.fulfill({ json: { poll, tripRevision: trip.revision + 1 } });
    reviews.push(input);
    return route.fulfill({ json: { kind: 'activity', label: 'Island', day: 2, review: 'review' } });
  });
  await page.goto(url);
  await click('Archive');
  await waiting.promise;
  await click('My trips');
  await click(trip.title);
  await page.locator('select[name=day]').selectOption('1');
  resume.resolve();
  await button('Unarchive').waitFor();
  await click('Group poll');
  await page.getByRole('combobox', { name: 'Add to day' }).selectOption(trip.days[1].dayId);
  await click('Review outcome');
  await button('Apply to trip').waitFor();
  assert.deepEqual(reviews, [{ op: 'preview', id: poll.id, dayId: trip.days[1].dayId, expectedRevision: trip.revision + 1 }]);
  await click('Cancel');
  assert.deepEqual(errors, []);
});

function ownerVote(open = true) {
  return { id: 'choice', kind: 'activity', labels: ['Bay', 'Lake'], counts: [1, 0], leaders: [0], mine: 0,
    status: open ? 'open' : 'closed', version: 1 };
}

test('poll navigation protects a changed ballot and a pending vote but allows viewing totals', async t => {
  const { page, db, trip, url, click, button, errors } = await setup(t);
  const other = await db.saveTrip(createTrip({ title: 'Another trip' }));
  const next = url.replace(trip.tripId, other.tripId);
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  t.after(() => release.resolve());
  await page.route('**/planner/api', async route => {
    const { action, input } = route.request().postDataJSON();
    if (action !== 'poll') return route.fallback();
    if (input.op === 'load') return route.fulfill({ json: { poll: ownerVote() } });
    assert.equal(input.op, 'vote');
    started.resolve();
    await release.promise;
    return route.fulfill({ json: { poll: { ...ownerVote(), mine: 1, counts: [0, 1], leaders: [1], version: 2 } } });
  });
  const blocked = async () => {
    await page.goto(next);
    await page.waitForURL(url);
    await page.getByText('Finish or cancel your edits before opening a different trip link.').waitFor();
  };
  await page.goto(url);
  await click('Group poll');
  await page.getByRole('radio', { name: 'Lake' }).press('Space');
  await blocked();
  await button('Change vote').press('Enter');
  await started.promise;
  await blocked();
  release.resolve();
  await page.getByText('Vote saved.', { exact: true }).waitFor();
  await page.goto(next);
  await page.waitForFunction(id => document.querySelector('#workspace').dataset.active === id
    || location.hash !== '#trip=' + id, other.tripId);
  assert.equal(page.url(), next);
  await page.getByRole('heading', { name: other.title, level: 1 }).waitFor();
  assert.equal(await page.locator('#group-poll').isVisible(), false);
  assert.deepEqual(errors, []);
});

for (const mode of ['draft', 'vote', 'review', 'totals after returning']) {
  test('poll state and keyboard focus survive an inline save · ' + mode, async t => {
    const { page, click, trip, url, button, errors } = await setup(t);
    const field = name => page.getByRole(name.startsWith('Option') ? 'textbox' : 'combobox', { name, exact: true });
    const started = Promise.withResolvers(), release = Promise.withResolvers();
    t.after(() => release.resolve());
    const approvals = [];
    await page.route('**/planner/api', async route => {
      const { action, input } = route.request().postDataJSON();
      if (action === 'save') {
        started.resolve();
        await release.promise;
      }
      if (action !== 'poll') return route.fallback();
      if (input.op === 'load') return route.fulfill({ json: { poll: ownerVote(mode === 'vote') } });
      if (input.op === 'preview') return route.fulfill({ json: { kind: 'activity', label: 'Bay', day: 2, review: 'first' } });
      approvals.push(input);
      return route.fulfill({ status: 409 });
    });
    await page.goto(url);
    await click('Archive');
    await started.promise;
    if (mode === 'totals after returning') {
      await click('My trips');
      await click(trip.title);
    }
    await button('Group poll').press('Enter');
    const panel = page.locator('#group-poll');
    await panel.getByText('Total votes · 1', { exact: true }).waitFor();
    let focus;
    if (mode === 'draft') {
      await button('New poll').press('Enter');
      await field('Poll topic').selectOption('accommodation');
      await field('Option 1').fill('South');
      await field('Option 2').fill('North');
      await panel.getByRole('checkbox').press('Space');
      focus = field('Option 2');
    } else if (mode === 'review') {
      await field('Add to day').selectOption(trip.days[1].dayId);
      await button('Review outcome').press('Enter');
      focus = button('Apply to trip');
    } else if (mode === 'vote') {
      focus = panel.getByRole('radio', { name: 'Lake' });
      await focus.press('Space');
    } else focus = button('Refresh poll');
    await focus.focus();
    const original = await focus.elementHandle();
    release.resolve();
    await page.waitForFunction(() => !document.getElementById('newer-save').hidden
      || [...document.querySelectorAll('button')].some(button => button.textContent === 'Unarchive'));
    assert.ok(await button('Unarchive').isVisible());
    assert.ok(await panel.isVisible());
    assert.ok(await original.evaluate(node => document.activeElement === node));
    if (mode === 'draft') {
      assert.equal(await field('Poll topic').inputValue(), 'accommodation');
      assert.equal(await field('Option 1').inputValue(), 'South');
      assert.equal(await field('Option 2').inputValue(), 'North');
      assert.ok(await panel.getByRole('checkbox').isChecked());
    } else if (mode === 'vote') assert.ok(await focus.isChecked());
    else if (mode === 'review') {
      await focus.press('Enter');
      await panel.getByText(/trip changed/).waitFor();
      assert.equal(approvals.length, 1);
      assert.equal(approvals[0].expectedRevision, trip.revision);
      assert.equal(approvals[0].dayId, trip.days[1].dayId);
    }
    assert.deepEqual(errors, []);
  });
}

test('poll navigation protects a pending close and a draft, then releases the discarded form after a failed read', async t => {
  const { page, db, trip, url, click, button, errors } = await setup(t);
  const other = await db.saveTrip(createTrip({ title: 'Next trip' }));
  const next = url.replace(trip.tripId, other.tripId);
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  t.after(() => release.resolve());
  let loads = 0;
  await page.route('**/planner/api', async route => {
    const { action, input } = route.request().postDataJSON();
    if (action !== 'poll') return route.fallback();
    if (input.op === 'load') {
      if (++loads > 1) return route.abort();
      return route.fulfill({ json: { poll: ownerVote() } });
    }
    assert.equal(input.op, 'close');
    started.resolve();
    await release.promise;
    return route.fulfill({ json: { poll: ownerVote(false) } });
  });
  await page.goto(url);
  await click('Group poll');
  await button('Close poll').press('Enter');
  await started.promise;
  await page.goto(next);
  await page.waitForURL(url);
  release.resolve();
  await button('New poll').press('Enter');
  await page.getByRole('textbox', { name: 'Option 1' }).fill('Cliffs');
  await page.goto(next);
  await page.waitForURL(url);
  assert.equal(await page.getByRole('textbox', { name: 'Option 1' }).inputValue(), 'Cliffs');
  await click('Group poll');
  await click('Group poll');
  await page.locator('#group-poll [role=alert]').waitFor();
  await page.goto(next);
  await page.waitForFunction(id => document.querySelector('#workspace').dataset.active === id
    || location.hash !== '#trip=' + id, other.tripId);
  assert.equal(page.url(), next);
  assert.deepEqual(errors, []);
});

for (const superseded of [false, true]) {
  test('an invalid template chosen during library navigation waits for that view and respects a newer selection · ' + superseded, async t => {
    const { page, click, url, errors } = await setup(t);
    await page.goto(url);
    const loading = Promise.withResolvers(), release = Promise.withResolvers();
    t.after(() => release.resolve());
    await page.route('**/planner/api', async route => {
      if (route.request().postDataJSON().action === 'list') {
        loading.resolve();
        await release.promise;
      }
      return route.fallback();
    });
    await click('My trips');
    await loading.promise;
    await page.evaluate(() => {
      const original = File.prototype.arrayBuffer;
      window.readCount = 0;
      File.prototype.arrayBuffer = async function () {
        const value = await original.call(this);
        window.readCount++;
        return value;
      };
    });
    const select = json => page.locator('#template').setInputFiles({
      name: 'selection.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(json)),
    });
    await select({ private: 'Hidden' });
    await page.waitForFunction(() => window.readCount === 1);
    if (superseded) {
      await select({ kind: 'itinerary-template', schemaVersion: 3, title: 'Newer route', attribution: 'Example club',
        days: [{ offset: 0, stops: [{ name: 'Pier', city: '', kind: 'visit' }] }] });
      await page.waitForFunction(() => window.readCount === 2);
    }
    release.resolve();
    await page.locator('#library').waitFor();
    const message = 'Could not open this template. Check the format, file size and public labels.';
    if (superseded) {
      await page.getByRole('dialog', { name: 'Newer route' }).waitFor();
      assert.ok(!await page.locator('#error').isVisible());
    } else {
      assert.equal(await page.locator('#error').innerText(), message);
      assert.ok(await page.locator('#error').isVisible());
      await page.locator('#language').selectOption('es');
      assert.equal(await page.locator('#error').innerText(), planner[message]);
    }
    assert.deepEqual(errors, []);
  });
}

test('a poll opening rechecked after a conflict retries the same request after an unknown result', async t => {
  const { page, url, trip, click, field, errors } = await setup(t);
  const opens = [];
  let loads = 0;
  await page.route('**/planner/api', async route => {
    const { action, input } = route.request().postDataJSON();
    if (action !== 'poll') return route.fallback();
    const poll = { ...ownerVote(), mine: null, counts: [0, 0], leaders: [] };
    if (input.op === 'load') {
      loads++;
      return route.fulfill({ json: { poll: opens.length === 2 ? poll : null, tripRevision: trip.revision + loads - 1 } });
    }
    opens.push(input);
    if (opens.length === 1) return route.fulfill({ status: 409 });
    if (opens.length === 2) return route.fulfill({ status: 503 });
    return route.fulfill({ json: { poll } });
  });
  await page.goto(url);
  await click('Group poll');
  await click('New poll');
  await field('Option 1').fill('Bay');
  await field('Option 2').fill('Lake');
  await page.getByRole('checkbox', { name: /choices are safe/ }).check();
  await click('Open poll');
  await page.getByText(/Your options are still here/).waitFor();
  await click('Open poll');
  await page.getByText(/No confirmation/).waitFor();
  await click('Open poll');
  const panel = page.locator('#group-poll');
  await panel.locator('[role=alert]:visible, input[type=radio]').first().waitFor();
  assert.equal(loads, 2);
  assert.deepEqual(opens.map(row => row.expectedRevision), [trip.revision, trip.revision + 1, trip.revision + 1]);
  assert.deepEqual(opens[2], opens[1]);
  await panel.getByText('Poll opened.', { exact: true }).waitFor();
  assert.deepEqual(errors, []);
});

for (const mode of ['inline', 'editor', 'newer alert']) {
  test('an ordinary save with poll totals clears only an earlier warning and keeps keyboard focus · ' + mode, async t => {
    const { page, db, trip, url, button, errors, writes } = await setup(t);
    const next = url.replace(trip.tripId, (await db.saveTrip(createTrip({ title: 'Other' }))).tripId);
    const entered = Promise.withResolvers(), release = Promise.withResolvers();
    t.after(() => release.resolve());
    await page.route('**/planner/api', async route => {
      const { action } = route.request().postDataJSON();
      if (action === 'poll') return route.fulfill({ json: { poll: ownerVote() } });
      if (action === 'save' && mode === 'newer alert') {
        entered.resolve();
        await release.promise;
      }
      return route.fallback();
    });
    await page.goto(url);
    await button('Group poll').press('Enter');
    const panel = page.locator('#group-poll');
    await panel.getByText('Total votes · 1', { exact: true }).waitFor();
    const warning = page.locator('#error');
    const blocked = async () => {
      await page.goto(next);
      await page.waitForURL(url);
      await warning.waitFor();
      assert.match(await warning.innerText(), /Finish or cancel/);
    };
    await button('Edit trip').press('Enter');
    await blocked();
    if (mode === 'editor') {
      await button('Save changes').press('Enter');
      // The close event restores focus after the dialog leaves the accessibility tree.
      await page.locator('dialog[aria-label="Edit trip"]').waitFor({ state: 'detached' });
    } else {
      await button('Cancel').press('Enter');
      await button('Archive').press('Enter');
    }
    const ballot = panel.getByRole('radio', { name: 'Lake' });
    if (mode === 'newer alert') {
      await entered.promise;
      await ballot.press('Space');
      await blocked();
      await ballot.focus();
      release.resolve();
    }
    await page.getByText('Saved to cloud', { exact: true }).waitFor();
    assert.equal(writes().length, 1);
    assert.ok(await panel.isVisible());
    if (mode === 'newer alert') {
      assert.ok(await ballot.isChecked());
      assert.ok(await ballot.evaluate(node => node === document.activeElement));
      assert.ok(await warning.isVisible());
    } else {
      if (mode === 'inline') assert.ok(await page.locator('h1').evaluate(node => node === document.activeElement));
      else assert.ok(await button('Edit trip').evaluate(node => node === document.activeElement));
      assert.ok(await warning.isHidden());
    }
    assert.deepEqual(errors, []);
  });
}

async function compareSavedTrips(t, language, preferences) {
  const { page, trip, db, url, click, writes, errors, control } = await setup(t);
  const other = await db.saveTrip(createTrip({ title: 'Second plan', currency: 'JPY' }));
  const slow = await db.saveTrip(createTrip({ title: 'Delayed plan' }));
  if (preferences) control.entries = [{ key: 'trip-' + trip.tripId, value: preferences, revision: 'saved' }];
  const held = Promise.withResolvers(), sent = Promise.withResolvers();
  t.after(() => held.resolve());
  await page.route('**/planner/api', async route => {
    const { operation, tripId } = route.request().postDataJSON();
    if (operation !== 'loadAlternative') return route.fallback();
    if (tripId === slow.tripId) {
      sent.resolve();
      await held.promise;
      if (language === 'es') return route.fulfill({ status: 409, body: 'Private failure text' });
    }
    return route.fulfill({ json: { value: { trip: await db.loadTrip(tripId), list: null } } });
  });
  const label = key => language === 'es' ? planner[key] : key;
  await page.goto(url);
  await page.locator('#language').selectOption(language);
  await click(label('Compare trips'));
  const dialog = page.getByRole('dialog', { name: label('Compare trips') });
  const saved = dialog.getByRole('combobox', { name: label('Saved trip'), exact: true });
  await saved.selectOption(other.tripId);
  await dialog.getByLabel(label('Add a saved plan')).selectOption({ label: label('Trip · ') + other.title });
  await click(label('Add plan'));
  return { page, trip, slow, held, sent, click, writes, errors, dialog, saved, label };
}

for (const language of ['en', 'es']) {
  test('choosing a plan clears a delayed secondary load and ignores its late result · ' + language, async t => {
    const { page, trip, slow, held, sent, click, writes, errors, dialog, saved, label } =
      await compareSavedTrips(t, language);
    await saved.selectOption(slow.tripId);
    await sent.promise;
    const status = dialog.locator('[role=status]');
    assert.equal(await status.textContent(), label('Loading saved plans…'));
    await click(label('Start from {0}').replace('{0}', trip.title));
    const name = dialog.getByLabel(label('New trip name'));
    await name.fill('My draft');
    const onEntry = await status.textContent();
    const reply = page.waitForResponse(response => response.url().endsWith('/planner/api')
      && response.request().postDataJSON().tripId === slow.tripId);
    held.resolve();
    await (await reply).finished();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(onEntry, '');
    assert.equal(await status.textContent(), '');
    assert.equal(await dialog.locator('[role=alert]').textContent(), '');
    assert.equal(await name.inputValue(), 'My draft');
    assert.ok(await name.evaluate(node => node === document.activeElement));
    assert.equal(writes().length, 0);
    assert.deepEqual(errors, []);
  });

  test('comparison preference cells keep literal text and guard against malformed values · ' + language, async t => {
    const preferences = { transport: 'Train', interests: 'art,food', meals: [], accommodation: ['Stay', 'Walk'],
      accessibility: '   ' };
    const { dialog, label, errors, writes } = await compareSavedTrips(t, language, preferences);
    for (const [key, expected] of [
      ['Transport', 'Train'], ['Interests', 'art,food'], ['Meals', label('Unknown')],
      ['Accommodation', label('Unknown')], ['Accessibility', label('Unknown')],
    ]) {
      await dialog.getByRole('checkbox', { name: label(key), exact: true }).check();
      const row = dialog.getByRole('rowheader', { name: label(key), exact: true }).locator('..');
      assert.deepEqual(await row.getByRole('cell').allTextContents(), [expected, label('Unknown')]);
    }
    assert.equal(writes().length, 0);
    assert.deepEqual(errors, []);
  });

  test('comparison redraws preserve loading feedback until the latest read settles · ' + language, async t => {
    const { trip, slow, held, sent, writes, errors, dialog, saved, label } = await compareSavedTrips(t, language);
    const status = dialog.getByRole('status');
    const add = dialog.getByRole('button', { name: label('Add plan'), exact: true });
    await saved.selectOption(slow.tripId);
    await sent.promise;
    assert.equal(await status.textContent(), label('Loading saved plans…'));
    await dialog.getByRole('checkbox', { name: label('Interests'), exact: true }).check();
    const afterPreference = await status.textContent();
    const currency = dialog.getByRole('combobox', { name: label('Comparison currency'), exact: true });
    await currency.selectOption('JPY');
    const afterCurrency = await status.textContent();
    assert.ok(await add.isDisabled());
    const start = dialog.getByRole('button', { name: label('Start from {0}').replace('{0}', trip.title) });
    await start.focus();
    held.resolve();
    if (language === 'es') {
      const warning = label('A saved plan changed or was removed. Reopen the comparison.');
      await dialog.getByRole('alert').getByText(warning, { exact: true }).waitFor();
      assert.equal(await status.textContent(), '');
      assert.ok(await add.isDisabled());
    } else {
      await dialog.getByText('2 of 4 plans selected', { exact: true }).waitFor();
      assert.equal(await status.textContent(), '2 of 4 plans selected');
      assert.ok(await add.isEnabled());
    }
    assert.ok(await start.evaluate(node => node === document.activeElement));
    assert.deepEqual([afterPreference, afterCurrency], Array(2).fill(label('Loading saved plans…')));
    assert.equal(await currency.inputValue(), 'JPY');
    await dialog.getByRole('checkbox', { name: label('Interests'), exact: true }).uncheck();
    if (language === 'es') {
      assert.equal(await status.textContent(), '');
      assert.equal(await dialog.getByRole('alert').textContent(),
        label('A saved plan changed or was removed. Reopen the comparison.'));
    }
    assert.equal(writes().length, 0);
    assert.deepEqual(errors, []);
  });
}

for (const language of ['en', 'es']) {
  test('the comparison currency stays hidden after a failed first read · ' + language, async t => {
    const { page, url, click, writes, errors } = await setup(t);
    const label = text => language === 'es' ? planner[text] : text;
    await page.route('**/planner/api', route => route.request().postDataJSON().operation === 'loadAlternative'
      ? route.fulfill({ status: 409, body: 'Private failure text' }) : route.fallback());
    await page.goto(url);
    await page.locator('#language').selectOption(language);
    await click(label('Compare trips'));
    const dialog = page.getByRole('dialog', { name: label('Compare trips') });
    await dialog.getByText(label('A saved plan changed or was removed. Reopen the comparison.')).waitFor();
    assert.ok(await dialog.getByLabel(label('Comparison currency')).isHidden());
    assert.equal(await dialog.getByRole('combobox', { name: label('Comparison currency') }).count(), 0);
    await dialog.getByRole('button', { name: label('Cancel'), exact: true }).press('Enter');
    await dialog.waitFor({ state: 'detached' });
    assert.equal(writes().length, 0);
    assert.deepEqual(errors, []);
  });
}
