import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { chromium } from 'playwright-core';

const origin = 'https://planner.invalid';
const email = [randomUUID(), 'example.invalid'].join('@');
const owner = { role: 'owner', phase: 'confirmed', features: ['invitations'] };

async function fixture(t) {
  const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP * ~NOTFOUND'] });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 680 }, serviceWorkers: 'block' });
  const script = readFileSync(new URL('../sync/invitations.mjs', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../sync/style.css', import.meta.url), 'utf8');
  const errors = [];
  page.on('pageerror', error => errors.push(error.name));
  page.on('console', event => errors.push(event.text()));
  t.after(() => assert.deepEqual(errors, []));
  page.setDefaultTimeout(5000);
  await page.route('**/*', route => {
    const url = route.request().url();
    if (url === origin + '/shared/') return route.fulfill({ contentType: 'text/html',
      body: '<style>' + css + '</style><main id="extensions"></main>' });
    if (url === origin + '/shared/i18n/language.mjs') return route.fulfill({
      contentType: 'text/javascript', body: readFileSync(new URL('../../src/i18n/language.mjs', import.meta.url)),
    });
    if (url === origin + '/shared/invitations.mjs') return route.fulfill({
      contentType: 'text/javascript', body: script,
    });
    errors.push('Unexpected network request');
    return route.abort();
  });
  await page.goto(origin + '/shared/');
  await page.evaluate(async () => {
    const { mountInvitations } = await import('/shared/invitations.mjs');
    window.calls = [];
    window.mount = state => {
      const client = { extension(name, input) {
        calls.push([name, input]);
        return new Promise((resolve, reject) => { window.reply = resolve; window.fail = reject; });
      } };
      window.dispose = mountInvitations(document.querySelector('main'), { state, client });
    };
  });
  const button = name => page.getByRole('button', { name, exact: true });
  const mount = state => page.evaluate(value => window.mount(value), state);
  const reply = members => page.evaluate(members => window.reply({ members }), members);
  const calls = () => page.evaluate(() => window.calls);
  return { page, button, mount, reply, calls };
}

test('member data stays hidden outside an active owner session and after a late response', async t => {
  const { page, button, mount, reply, calls } = await fixture(t);
  for (const patch of [{ role: 'editor' }, { role: 'viewer' }, { phase: 'offline' }, { features: [] }]) {
    await mount({ ...owner, ...patch });
    assert.equal(await page.locator('button').count(), 0);
  }
  await mount(owner);
  assert.deepEqual(await calls(), []);
  await button('Manage access').click();
  assert.deepEqual(await calls(), [['invitations', { action: 'list' }]]);
  await page.evaluate(() => window.dispose());
  await reply([{ email, role: 'editor', status: 'active' }]);
  assert.equal(await page.locator('main').innerHTML(), '');
});

test('owner chooses guest permission and confirms removal without sending or exposing email in the link', async t => {
  const { page, button, mount, reply, calls } = await fixture(t);
  await mount(owner);
  const toggle = button('Manage access');
  await toggle.click();
  await reply([]);
  const address = page.getByLabel('Google account email');
  const role = page.getByLabel('Permission');
  assert.equal(await role.inputValue(), 'viewer');
  await address.fill(email);
  await role.selectOption('editor');
  await button('Invite').click();
  assert.ok(await button('Invite').isDisabled());
  assert.deepEqual((await calls())[1], ['invitations', { action: 'invite', email, role: 'editor' }]);
  const pending = { email, role: 'editor', status: 'pending' };
  await reply([pending]);
  const row = page.getByRole('article');
  assert.match(await row.innerText(), /Pending/);
  assert.match(await row.innerText(), /Can edit/);
  assert.equal(await address.inputValue(), '');
  assert.equal(await page.getByRole('link').getAttribute('href'), origin + '/');
  assert.match(await page.locator('main').innerText(), /No email is sent/);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await toggle.click();
  assert.ok(!(await page.locator('main').innerHTML()).includes(email));
  await toggle.click();
  await reply([{ ...pending, status: 'active' }, { ...pending, email: 'hidden', role: 'owner' }]);
  assert.equal(await row.count(), 1);
  assert.match(await row.innerText(), /Active/);
  const remove = row.getByRole('button', { name: /Remove/ });
  await remove.click();
  await button('Cancel').click();
  assert.equal((await calls()).length, 3);
  await remove.click();
  await button('Confirm removal').click();
  assert.deepEqual((await calls()).at(-1), ['invitations', { action: 'revoke', email }]);
  await reply([]);
  assert.equal(await row.count(), 0);
  assert.ok(!(await page.locator('main').innerHTML()).includes(email));
  assert.equal(page.url(), origin + '/shared/');
  assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0);
});

test('a failed update never claims success or displays upstream details, and retry refreshes first', async t => {
  const { page, button, mount, reply, calls } = await fixture(t);
  await mount(owner);
  await button('Manage access').click();
  await reply([]);
  await page.getByLabel('Google account email').fill(email);
  await button('Invite').click();
  await page.evaluate(() => window.fail(new Error('Private detail')));
  assert.doesNotMatch(await page.locator('main').innerText(), /Private detail|Invitation saved/);
  await button('Refresh access').click();
  assert.deepEqual((await calls()).at(-1), ['invitations', { action: 'list' }]);
  await reply([{ email, role: 'viewer', status: 'pending' }]);
  assert.match(await page.getByRole('article').innerText(), /Can view/);
});

for (const action of ['invite', 'revoke']) {
  for (const outcome of ['confirmed', 'unconfirmed']) {
    test('Escape keeps a pending ' + action + ' visible until ' + outcome, async t => {
      const { page, button, mount, reply, calls } = await fixture(t);
      await mount(owner);
      const toggle = button('Manage access');
      const member = { email, role: 'viewer', status: 'pending' };
      await toggle.click();
      await reply(action === 'invite' ? [] : [member]);
      if (action === 'invite') {
        await page.getByLabel('Google account email').fill(email);
        await button('Invite').press('Enter');
      } else {
        await button('Remove ' + email).press('Enter');
        await button('Confirm removal').press('Enter');
      }
      const progress = page.getByRole('status');
      assert.equal(await progress.innerText(), 'Updating access…');
      assert.ok(await progress.evaluate(node => node === document.activeElement));
      await page.keyboard.press('Escape');
      assert.ok(await progress.isVisible());
      assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
      assert.ok(await toggle.isDisabled());
      await toggle.evaluate(node => node.click());
      assert.ok(await progress.evaluate(node => node === document.activeElement));

      if (outcome === 'confirmed') {
        await reply(action === 'invite' ? [member] : []);
        assert.equal(await progress.innerText(), action === 'invite'
          ? 'Invitation saved. Share the sign-in link below.' : 'Access removed.');
        assert.ok(await progress.evaluate(node => node === document.activeElement));
      } else {
        await page.evaluate(() => window.fail(new Error('Private detail')));
        const error = page.getByRole('alert');
        assert.equal(await error.innerText(), 'Could not confirm the change. Check access before trying again.');
        assert.ok(await error.evaluate(node => node === document.activeElement));
        assert.ok(await button('Refresh access').isVisible());
      }
      assert.deepEqual((await calls()).map(([, input]) => input.action), ['list', action]);
      assert.ok(await toggle.isEnabled());
      await page.keyboard.press('Escape');
      assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
      assert.ok(await toggle.evaluate(node => node === document.activeElement));
    });
  }
}

test('a read can be dismissed and losing access still removes a pending write', async t => {
  const { page, button, mount, reply } = await fixture(t);
  await mount(owner);
  const toggle = button('Manage access');
  await toggle.click();
  await page.keyboard.press('Escape');
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  await reply([{ email, role: 'editor', status: 'active' }]);
  assert.ok(!(await page.locator('main').innerHTML()).includes(email));
  await toggle.click();
  await reply([]);
  await page.getByLabel('Google account email').fill(email);
  await button('Invite').click();
  await page.evaluate(() => window.dispose());
  await reply([{ email, role: 'viewer', status: 'pending' }]);
  assert.equal(await page.locator('main').innerHTML(), '');
});
