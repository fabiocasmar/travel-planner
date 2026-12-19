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
    if (url === origin + '/shared/payments.mjs') return route.fulfill({
      contentType: 'text/javascript', body: readFileSync(new URL('../sync/payments.mjs', import.meta.url), 'utf8'),
    });
    if (url === origin + '/shared/itinerary.mjs') return route.fulfill({
      contentType: 'text/javascript', body: readFileSync(new URL('../sync/itinerary.mjs', import.meta.url), 'utf8'),
    });
    if (url === origin + '/shared/transport.mjs') return route.fulfill({
      contentType: 'text/javascript', body: readFileSync(new URL('../../src/domain/transport.mjs', import.meta.url), 'utf8'),
    });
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
  assert.deepEqual((await calls())[1], ['invitations', { action: 'invite', email, role: 'editor',
    permissions: { spending: false, reservations: false } }]);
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

test('a legacy spending preview shows the known amount without inventing an unreported payer', async t => {
  const { page } = await fixture(t);
  const text = await page.evaluate(async () => {
    const { paymentDetails } = await import('/shared/payments.mjs');
    return paymentDetails({ currency: 'JPY' }, { description: 'Boat', amountMinor: 300 }).textContent;
  });
  assert.match(text, /Boat.*300/);
  assert.doesNotMatch(text, /Paid by|Traveler|undefined/);
});

test('a blocked membership shows the intended rights for explicit repair', async t => {
  const { page, button, mount, reply, calls } = await fixture(t);
  await mount(owner);
  await button('Manage access').click();
  const permissions = { spending: true, reservations: false, spendingVersion: 2 };
  const guest = { email, role: 'editor', status: 'active', permissions, version: 'blocked' };
  await reply([{ ...guest, blocked: true }]);
  const row = page.getByRole('article');
  assert.match(await row.innerText(), /Access blocked/);
  assert.doesNotMatch(await row.innerText(), /Active/);
  assert.match(await row.innerText(), /Repair access/);
  await button('Change access for ' + email).click();
  assert.ok(await page.getByLabel('Share spending').isChecked());
  assert.ok(!(await page.getByLabel('Share reservations').isChecked()));
  await button('Save access').click();
  assert.deepEqual((await calls()).at(-1), ['invitations', { action: 'update', email, role: 'editor',
    permissions, expectedVersion: guest.version }]);
  await reply([{ ...guest, version: 'repaired' }]);
  assert.match(await row.innerText(), /Active/);
  assert.match(await page.getByRole('status').innerText(), /guest should sign in again/i);
  await button('Manage access').click();
  await button('Manage access').click();
  await reply([{ ...guest, blocked: true, reinvite: true }]);
  assert.match(await row.innerText(), /Remove this guest and invite them again/);
  assert.equal(await button('Change access for ' + email).count(), 0);
  assert.ok(await button('Remove ' + email).isEnabled());
});

test('the guest preview keeps a legacy receipt with an unknown amount or currency', async t => {
  const { page, button, mount, reply } = await fixture(t);
  await mount(owner);
  await button('Manage access').click();
  await reply([]);
  await page.getByLabel('Share spending').check();
  for (const [currency, amountMinor] of [['', 2300], ['USD', null]]) {
    await button('Preview guest view').click();
    await page.evaluate(({ currency, amountMinor }) => window.reply({ role: 'viewer', trip: {
      title: 'Harbor', currency, visitFacts: [], pendingVisits: [],
      days: [{ offset: 0, dayId: 'day', visits: [] }],
      expenses: [{ dayId: 'day', description: 'Admission', amountMinor }],
    } }), { currency, amountMinor });
    const panel = page.locator('#trip-invitations');
    assert.match(await panel.innerText(), /Admission\s*(?:·\s*)?Unknown/);
    assert.doesNotMatch(await panel.innerText(), /Could not preview/);
  }
});

test('shared spending explains the scope of balances independently of private records', async t => {
  const { page } = await fixture(t);
  const caption = await page.evaluate(async () => {
    const { spendingSummary } = await import('/shared/payments.mjs');
    const summary = spendingSummary({ currency: 'EUR', travelers: [], spending: {
      paidMinor: 2500, knownMinor: 2800, incomplete: false, accounts: [], debts: [],
    } });
    return summary.querySelector('small').textContent;
  });
  assert.match(caption, /before refunds/i);
  assert.match(caption, /route estimates/i);
  assert.match(caption, /owner.*before settling/i);
});

test('the shared owner caption distinguishes gross totals from settlement balances', async t => {
  const { page } = await fixture(t);
  const caption = await page.evaluate(async () => {
    const { spendingSummary } = await import('/shared/payments.mjs');
    const summary = spendingSummary({ currency: 'EUR', travelers: [], spending: {
      paidMinor: 2500, knownMinor: 2800, incomplete: false, accounts: [], debts: [],
    } }, { owner: true });
    return summary.querySelector('small').textContent;
  });
  assert.match(caption, /paid and forecast totals.*before refunds/i);
  assert.match(caption, /group balances include refunds and recorded settlements/i);
  assert.doesNotMatch(caption, /check with the owner/i);
});

test('a duplicate invite keeps proposed rights for review in Change access without an extra write', async t => {
  const { page, button, mount, reply, calls } = await fixture(t);
  await mount(owner);
  await button('Manage access').click();
  const guest = { email, role: 'viewer', status: 'active', version: 'original',
    permissions: { spending: false, reservations: false } };
  await reply([guest]);
  await page.getByLabel('Google account email').fill(email.toUpperCase());
  await page.getByRole('combobox', { name: 'Permission', exact: true }).selectOption('editor');
  await page.getByLabel('Share spending').check();
  await button('Invite').click();
  assert.deepEqual(await calls(), [['invitations', { action: 'list' }]]);
  assert.match(await page.getByRole('status').innerText(), /already invited.*Change access/i);
  assert.equal(await page.getByLabel('Google account email').inputValue(), email);
  assert.ok(await page.getByLabel('Share spending').isChecked());
  assert.equal(await page.getByRole('combobox', { name: 'Permission', exact: true }).inputValue(), 'editor');
  await button('Save access').click();
  assert.deepEqual((await calls()).at(-1), ['invitations', { action: 'update', email, role: 'editor',
    permissions: { spending: true, reservations: false, spendingVersion: 2 }, expectedVersion: guest.version }]);
});

test('switching languages keeps pending permissions and the open guest preview without translating user labels', async t => {
  const { shared } = await import('../../src/i18n/shared.mjs');
  const { page, button, mount, reply, calls } = await fixture(t);
  await page.evaluate(async messages => {
    document.body.prepend(document.createElement('header'));
    const { installLanguage } = await import('/shared/i18n/language.mjs');
    installLanguage(messages, () => {});
  }, shared);
  await mount(owner);
  await button('Manage access').click();
  await reply([{ email, role: 'editor', status: 'active', version: 'initial',
    permissions: { reservations: true, spending: false } }]);
  await button('Change access for ' + email).click();
  await page.getByLabel('Share spending').check();
  await button('Preview guest view').click();
  await page.evaluate(() => window.reply({ role: 'editor', trip: {
    title: 'Spending', currency: 'EUR', visitFacts: [], pendingVisits: [],
    revision: 8, routeRevision: 7, factsRevision: 0, currentVersionId: 'current',
    days: [{ offset: 0, dayId: 'day', date: '2030-03-19',
      visits: [{ visitId: 'one', name: 'Share spending' }, { visitId: 'two', name: 'Gardens' }] }],
    expenses: [{ dayId: 'day', description: 'Admission', amountMinor: 1209 }],
    reservations: [{ dayId: 'day', name: 'Gardens', status: 'confirmed', date: '2030-03-19', time: '09:30', timeZone: 'UTC' }],
  } }));
  const languages = page.locator('#language');
  await languages.selectOption('es');
  const preview = page.getByRole('region', { name: shared['Guest preview'] });
  assert.ok(await preview.getByRole('heading', { name: 'Spending', exact: true }).isVisible());
  assert.ok(await page.getByLabel(shared['Share spending'], { exact: true }).isChecked());
  assert.ok(await page.getByLabel(shared['Share reservations'], { exact: true }).isChecked());
  assert.match(await preview.innerText(), /Admission\s+12,09\s+EUR/);
  assert.match(await preview.innerText(), /Gardens · confirmada · 19\/03\/2030/);
  assert.ok(await button(shared['Move '] + 'Share spending').isDisabled());
  assert.ok(await button(shared['Save access']).isEnabled());
  await languages.selectOption('en');
  assert.equal(await page.getByLabel('Google account email').inputValue(), email);
  assert.ok(await button('Move Share spending').isDisabled());
  assert.equal((await calls()).length, 2);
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
      const heading = page.getByRole('heading', { name: 'Who can open this trip', exact: true });
      assert.equal(await progress.innerText(), 'Updating access…');
      // A second focus event or reattachment can repeat the live result.
      await progress.evaluate(node => {
        window.interruptions = [];
        const activeHeading = document.activeElement;
        const observer = new MutationObserver(records => {
          for (const record of records) for (const child of record.removedNodes) {
            if (child === node || child === activeHeading) window.interruptions.push('detached');
          }
        });
        observer.observe(node.parentElement, { childList: true });
        document.activeElement.addEventListener('blur', () => window.interruptions.push('blurred'));
      });
      assert.ok(await heading.evaluate(node => node === document.activeElement));
      await page.keyboard.press('Escape');
      assert.ok(await progress.isVisible());
      assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
      assert.ok(await toggle.isDisabled());
      await toggle.evaluate(node => node.click());
      assert.ok(await heading.evaluate(node => node === document.activeElement));

      if (outcome === 'confirmed') {
        await reply(action === 'invite' ? [member] : []);
        assert.equal(await progress.innerText(), action === 'invite'
          ? 'Invitation saved. Share the sign-in link below.' : 'Access removed.');
        assert.ok(await heading.evaluate(node => node === document.activeElement));
        assert.deepEqual(await page.evaluate(() => window.interruptions), []);
      } else {
        await page.evaluate(() => window.fail(new Error('Private detail')));
        const error = page.getByRole('alert');
        assert.equal(await error.innerText(), 'Could not confirm the change. Check access before trying again.');
        assert.ok(await heading.evaluate(node => node === document.activeElement));
        assert.deepEqual(await page.evaluate(() => window.interruptions), []);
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

test('an older spending grant starts unchecked and explains the expanded sharing choice to the owner', async t => {
  const { page, button, mount, reply, calls } = await fixture(t);
  await mount(owner);
  await button('Manage access').click();
  const member = { email, role: 'editor', status: 'active', version: 'old', reviewSpending: true,
    permissions: { spending: false, reservations: true } };
  await reply([member]);
  await page.getByText(/Spending is hidden/).waitFor();
  await button('Change access for ' + email).click();
  const choice = page.getByLabel('Share spending');
  assert.equal(await choice.isChecked(), false);
  assert.equal(await page.getByLabel('Share reservations').isChecked(), true);
  await choice.check();
  await page.getByText(/previous payments, traveler labels, payers, splits, beneficiaries, reimbursements, balances and the forecast/).waitFor();
  await button('Save access').click();
  assert.deepEqual((await calls()).at(-1), ['invitations', { action: 'update', email, role: 'editor',
    permissions: { spending: true, reservations: true, spendingVersion: 2 }, expectedVersion: 'old' }]);
});
