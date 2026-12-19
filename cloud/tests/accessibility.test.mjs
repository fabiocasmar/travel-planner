import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { chromium, webkit } from 'playwright-core';
import { planner } from '../../src/i18n/planner.mjs';
import { shared } from '../../src/i18n/shared.mjs';
import { fits, focused, keyboardTarget, scale, treeNode, visibleFocus } from '../../tests/accessibility.mjs';
import { home, origin, setup } from './helpers/owner-page.mjs';

for (const language of ['en', 'es']) {
  const text = key => language === 'es' ? (shared[key] ?? planner[key]) : key;

  test('hosted expense errors are reachable and the saved edit restores the named action · ' + language, async t => {
    const { page, url, button, field, db, trip } = await setup(t);
    await page.goto(url);
    await page.setViewportSize({ width: 320, height: 640 });
    await page.locator('#language').selectOption(language);
    const enter = async name => {
      await keyboardTarget(page, button(text(name)));
      await page.keyboard.press('Enter');
    };
    await enter('Add expense');
    await focused(field(text('Description')));
    await page.keyboard.type('Cab');
    await page.keyboard.press('Tab');
    await page.keyboard.type('bad');
    await enter('Save expense');
    const error = page.getByRole('dialog').getByRole('alert');
    await focused(error);
    assert.ok(await error.innerText());
    await keyboardTarget(page, field(text('Amount')));
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('10');
    await enter('Save expense');
    await focused(page.locator('#heading-costs'));
    const action = await treeNode(page, 'button', text('Edit expense'));
    assert.equal(action.description, 'Cab');
    await enter('Edit expense');
    await focused(field(text('Description')));
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('Taxi');
    await enter('Save expense');
    await visibleFocus(button(text('Edit expense')));
    const saved = await db.loadTrip(trip.tripId);
    assert.deepEqual(saved.expenses.map(({ amountMinor, description }) => [amountMinor, description]), [[1000, 'Taxi']]);
  });

  test('task constraints expose the precise validation message without changing the field name · ' + language, async t => {
    const { page, url, button, field, click, writes } = await setup(t);
    await page.goto(url);
    await button('Edit trip').waitFor();
    await page.locator('#language').selectOption(language);
    await page.getByText(text('Prepare for departure'), { exact: true }).click();
    await click(text('Add task'));
    await field(text('Task')).fill('Packing');
    const name = text('Days before departure');
    const days = field(name);
    await days.fill('1.5');
    const native = await days.evaluate(input => input.validationMessage);
    assert.ok(native);
    await keyboardTarget(page, button(text('Save task')));
    await page.keyboard.press('Enter');
    await focused(days);
    const expected = language === 'es' ? text('Enter a whole number.') : native;
    assert.equal(await days.evaluate(input => input.validationMessage), expected);
    const node = await treeNode(page, 'spinbutton', name);
    assert.equal(node.properties.invalid, 'true');
    assert.equal(node.description, expected);
    await days.fill('2');
    assert.equal(await days.getAttribute('aria-invalid'), null);
    assert.ok(!(await treeNode(page, 'spinbutton', name)).description);
    await page.keyboard.press('Escape');
    await focused(button(text('Add task')));
    assert.equal(writes().length, 0);
  });

  test('owner can invite, cancel removal, confirm and retry with keyboard focus · ' + language, async t => {
    const { page, url, button } = await setup(t);
    const email = ['invited', 'example.invalid'].join('@');
    let fail = false;
    const changes = [];
    await page.route('**/planner/api', route => {
      const body = route.request().postDataJSON();
      if (body.action !== 'invitations') return route.fallback();
      const { input } = body;
      changes.push(input.action);
      if (fail) return route.fulfill({ status: 503 });
      return route.fulfill({ json: { members: input.action === 'invite'
        ? [{ email, role: input.role, status: 'pending' }] : [] } });
    });
    await page.goto(url);
    await page.setViewportSize({ width: 320, height: 640 });
    await page.locator('#language').selectOption(language);
    const enter = async name => {
      await keyboardTarget(page, button(name));
      await page.keyboard.press('Enter');
    };
    await enter(text('Manage access'));
    const emailField = page.getByLabel(text('Google account email'), { exact: true });
    await focused(emailField);
    await page.keyboard.type('missing');
    const native = await emailField.evaluate(input => input.validationMessage);
    assert.ok(native);
    await enter(text('Invite'));
    const node = await treeNode(page, 'textbox', text('Google account email'));
    assert.equal(node.description, language === 'es' ? text('Enter a valid email address.') : native);
    await emailField.fill(email);
    await page.keyboard.press('Tab');
    await visibleFocus(page.getByRole('combobox', { name: text('Permission'), exact: true }));
    await page.keyboard.press('End');
    await enter(text('Invite'));
    const heading = page.getByRole('heading', { name: text('Who can open this trip'), exact: true });
    const message = page.locator('.invitations [role=status]');
    await message.filter({ hasText: text('Invitation saved. Share the sign-in link below.') }).waitFor();
    await focused(heading);
    const remove = text('Remove {0}').replace('{0}', email);
    await enter(remove);
    await focused(button(text('Cancel')));
    const confirm = await treeNode(page, 'button', text('Confirm removal'));
    assert.equal(confirm.description, text('Remove access for {0}?').replace('{0}', email));
    await page.keyboard.press('Escape');
    await focused(button(remove));
    await scale(page);
    await button(remove).click();
    await fits(page);
    await scale(page, 'zoom');
    await button(text('Confirm removal')).click();
    await message.filter({ hasText: text('Access removed.') }).waitFor();
    await focused(heading);
    fail = true;
    await emailField.fill(email);
    await button(text('Invite')).click();
    const alert = page.locator('.invitations [role=alert]');
    await alert.filter({ hasText: text('Could not confirm the change. Check access before trying again.') }).waitFor();
    await focused(heading);
    await page.keyboard.press('Tab');
    await focused(button(text('Refresh access')));
    fail = false;
    await enter(text('Refresh access'));
    await focused(emailField);
    await page.keyboard.press('Escape');
    await focused(button(text('Manage access')));
    assert.deepEqual(changes, ['list', 'invite', 'revoke', 'invite', 'list']);
  });

  test('guest invitations expose trip context and failed selection keeps a reachable retry · ' + language, async t => {
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 320, height: 600 }, hasTouch: true });
    page.setDefaultTimeout(5000);
    const invitations = [['Hill', 'editor'], ['Bay', 'editor'], ['Open to edit', 'viewer']];
    await page.route('**/*', route => {
      const { pathname, origin: requestOrigin } = new URL(route.request().url());
      assert.equal(requestOrigin, origin);
      if (pathname === '/planner/api') return route.request().postDataJSON().action === 'list'
        ? route.fulfill({ json: { trips: invitations.map(([title, role]) => ({ title, role, tripId: title })) } })
        : route.fulfill({ status: 409 });
      const files = {
        '/shared/offline.mjs': '../sync/offline.mjs',
        '/guest/': '../guest.html', '/guest/guest.js': '../guest.mjs', '/shared/style.css': '../sync/style.css',
        '/shared/i18n/shared.mjs': '../../src/i18n/shared.mjs', '/shared/i18n/domain.mjs': '../../src/i18n/domain.mjs',
        '/shared/i18n/language.mjs': '../../src/i18n/language.mjs',
      };
      const file = files[pathname];
      assert.ok(file, pathname);
      return route.fulfill({ contentType: file.endsWith('html') ? 'text/html' : file.endsWith('css') ? 'text/css' : 'text/javascript',
        body: readFileSync(new URL(file, import.meta.url)) });
    });
    await page.goto(origin + '/guest/');
    await page.locator('#trips button').last().waitFor();
    for (const locale of [language === 'en' ? 'es' : 'en', language]) {
      await page.locator('#language').selectOption(locale);
      for (const [title, role] of invitations) {
        const label = role === 'editor' ? 'Open to edit' : 'View trip';
        const action = locale === 'es' ? shared[label] : label;
        const name = action + ' · ' + title;
        const node = await treeNode(page, 'button', name);
        assert.ok(!node.description);
        assert.equal(await page.getByRole('button', { name, exact: true }).innerText(), action);
      }
    }
    await scale(page);
    const button = page.getByRole('button', { name: text('Open to edit') + ' · Bay', exact: true });
    await button.tap();
    await page.getByText(text('Could not open this trip. Refresh to check access.')).waitFor();
    await focused(button);
    await scale(page, 'zoom');
  });
}

test('WebKit owner creates a trip at 320 px and rechecks a Spanish invitation without stealing focus', async t => {
  const { page, db, button, field, errors } = await setup(t, { engine: webkit, hasTouch: true });
  const ready = Promise.withResolvers();
  const pending = Promise.withResolvers();
  await page.route('**/planner/api', async route => {
    const body = route.request().postDataJSON();
    if (body.action !== 'invitations') return route.fallback();
    if (body.input.action === 'invite') {
      ready.resolve();
      await pending.promise;
    }
    await route.fulfill({ json: { members: [] } });
  });
  await page.goto(home);
  await page.locator('#language').selectOption('es');
  await page.locator('#library').waitFor();
  await scale(page);
  await button(planner['Create my trip']).tap();
  await field(planner['Trip name']).fill('Wharf');
  await field(planner['Start date']).fill('2031-04-01');
  await field(planner['End date']).fill('2031-04-02');
  await field(planner.Currency).fill('USD');
  await fits(page);
  await button(planner['Create trip']).tap();
  await page.getByRole('heading', { level: 1, name: 'Wharf' }).waitFor();
  await button(shared['Manage access']).tap();
  const address = field(shared['Google account email']);
  await focused(address);
  await address.fill(['guest', 'example.invalid'].join('@'));
  await fits(page);
  await button(shared.Invite).tap();
  await ready.promise;
  const menu = page.locator('#language');
  try {
    await page.keyboard.press('Escape');
    assert.ok(await page.getByText(shared['Updating access…']).isVisible());
    await menu.selectOption('en');
    await menu.focus();
  } finally {
    pending.resolve();
  }
  await page.getByText('Invitation saved. Share the sign-in link below.').waitFor();
  await focused(menu);
  assert.equal((await db.listTrips()).length, 2);
  assert.deepEqual(errors, []);
});

test('the expired Spanish task dialog exposes only the warning, manual copy and explicit sign-in', async t => {
  const { owner } = await import('../../src/i18n/owner.mjs');
  const { page, url, button, click, field, writes } = await setup(t);
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto(url);
  await button('Edit trip').waitFor();
  await page.locator('#language').selectOption('es');
  await page.getByText(planner['Prepare for departure'], { exact: true }).click();
  await click(planner['Add task']);
  await field(planner.Task).fill('Café');
  await page.route('**/planner/api', route => route.request().postDataJSON().action === 'load'
    ? route.fulfill({ status: 401 }) : route.fallback());
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  const warning = page.getByRole('dialog').getByRole('alert');
  await focused(warning);
  assert.equal(await warning.innerText(), owner['Session expired. Copy your edits before signing in again.']);
  const dialog = await treeNode(page, 'dialog', owner['Unsaved changes']);
  assert.ok(!dialog.description);
  const name = owner['Your unsaved input'];
  const copy = await treeNode(page, 'textbox', name);
  assert.equal(copy.properties.readonly, true);
  await page.keyboard.press('Tab');
  await focused(field(name));
  assert.equal(await field(name).inputValue(), '1 · Café');
  await page.keyboard.press('Tab');
  await focused(button(owner['Sign in again']));
  await scale(page);
  await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await focused(button(owner['Sign in again']));
  assert.equal(writes().length, 0);
});

test('a dismissed Spanish copy hands focus to the section while its action remains locked', async t => {
  const { page, url, button } = await setup(t);
  const ready = Promise.withResolvers(), release = Promise.withResolvers();
  await page.route('**/planner/api', async route => {
    if (route.request().postDataJSON().action !== 'duplicate') return route.fallback();
    ready.resolve();
    await release.promise;
    await route.fulfill({ status: 503 });
  });
  await page.goto(url);
  await button('Edit trip').waitFor();
  await page.setViewportSize({ width: 320, height: 680 });
  await page.locator('#language').selectOption('es');
  const name = planner['Duplicate trip'];
  const duplicate = button(name);
  const target = page.locator('#heading-trip');
  await keyboardTarget(page, duplicate);
  await page.keyboard.press('Enter');
  await keyboardTarget(page, button(planner['Create private copy']));
  await page.keyboard.press('Enter');
  try {
    await ready.promise;
    await page.getByRole('dialog').evaluate(node => node.close());
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
    assert.equal((await treeNode(page, 'button', name)).properties.disabled, true);
    await focused(target);
  } finally {
    release.resolve();
  }
  await page.getByText(planner['Could not confirm the copy. Check My trips before trying again.']).waitFor();
  await focused(target);
  assert.ok(await duplicate.isEnabled());
});

test('an invalid invitation stays described across language changes without shifting the desktop controls', async t => {
  const { page, url, button } = await setup(t);
  await page.route('**/planner/api', route => route.request().postDataJSON().action === 'invitations'
    ? route.fulfill({ json: { members: [] } }) : route.fallback());
  await page.goto(url);
  await page.setViewportSize({ width: 1280, height: 800 });
  await button('Manage access').click();
  const form = page.locator('.sharing form');
  const field = form.locator('input[type=email]');
  const controls = form.locator('input[type=email], select, button.primary');
  // Native validation may scroll the form into view. Compare field
  // placement within the grid. The action row follows the new message.
  const row = () => controls.evaluateAll(nodes => {
    const form = nodes[0].form.getBoundingClientRect();
    return nodes.map(node => {
      const rect = node.getBoundingClientRect();
      return [rect.left - form.left, rect.width, rect.bottom - form.top];
    });
  });
  await field.fill('missing');
  const before = await row();
  assert.equal(before.length, 3);
  const native = await field.evaluate(node => node.validationMessage);
  await button('Invite').click();
  const notice = form.locator('.field-error');
  await notice.waitFor();
  const after = await row();
  assert.equal(before[0][2], before[1][2]);
  assert.deepEqual(after.slice(0, 2), before.slice(0, 2));
  assert.deepEqual(after[2].slice(0, 2), before[2].slice(0, 2));
  assert.ok(await notice.evaluate(node => {
    const note = node.getBoundingClientRect();
    const form = node.closest('form');
    return note.top >= form.querySelector('input[type=email]').getBoundingClientRect().bottom
      && note.bottom <= form.querySelector('.access-choices').getBoundingClientRect().top
      && note.bottom < form.querySelector('button.primary').getBoundingClientRect().top;
  }));
  const link = await field.getAttribute('aria-describedby');
  assert.ok(link.includes(await notice.getAttribute('id')));
  for (const language of ['es', 'en']) {
    await page.locator('#language').selectOption(language);
    assert.equal(await field.getAttribute('aria-invalid'), 'true');
    assert.equal(await field.getAttribute('aria-describedby'), link);
    const explanation = language === 'es' ? planner['Enter a valid email address.'] : native;
    assert.equal(await notice.innerText(), explanation);
    assert.equal(await field.evaluate(node => node.validationMessage), explanation);
    await fits(page);
  }
  await field.fill(['guest', 'example.invalid'].join('@'));
  assert.equal(await notice.count(), 0);
  assert.equal(await field.getAttribute('aria-invalid'), null);
  assert.equal(await field.evaluate(node => node.validity.valid), true);
});

test('a narrow day picker reveals the full selected date across zoom, translation and a day change', async t => {
  const { page, url, button } = await setup(t);
  await page.goto(url);
  await button('Edit trip').waitFor();
  const picker = page.locator('.picker > select');
  const value = page.locator('.picker > .full-value');
  await scale(page);
  for (const language of ['en', 'es']) {
    await page.locator('#language').selectOption(language);
    for (const offset of ['0', '1']) {
      await picker.selectOption(offset);
      const text = await picker.evaluate(control => control.selectedOptions[0].text);
      const date = offset === '0' ? '09' : '10';
      const number = Number(offset) + 1;
      assert.equal(text, language === 'es' ? 'Día ' + number + ' · ' + date + '/09/2030'
        : 'Day ' + number + ' · 2030-09-' + date);
      await value.waitFor({ timeout: 1500 });
      assert.equal(await value.getAttribute('data-value'), text);
      assert.equal(await value.getAttribute('aria-hidden'), 'true');
      assert.ok(await value.evaluate(el => el.scrollWidth <= el.clientWidth));
      await fits(page);
    }
  }
  await page.evaluate(() => { document.documentElement.style.fontSize = ''; });
  await page.setViewportSize({ width: 1280, height: 800 });
  await value.waitFor({ state: 'detached', timeout: 1500 });
});
