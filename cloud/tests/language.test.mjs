import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createGoogleLogin } from '../google-login.mjs';
import { buildClient } from '../../scripts/build.mjs';
import { explicitKeys, messages } from '../../tests/message-keys.mjs';
import { changeMessages } from '../sync/client.mjs';
import { planner } from '../../src/i18n/planner.mjs';
import { owner } from '../../src/i18n/owner.mjs';
import { login } from '../../src/i18n/login.mjs';
import { shared } from '../../src/i18n/shared.mjs';

test('hosted controls, sign-in and shared modules have translated message keys', () => {
  for (const [catalog, files] of [
    [login, ['google-start']],
    [{ ...planner, ...shared, ...owner }, ['../src/ui/hosted', '../src/ui/hosted-weather', '../src/ui/cloud-usage', '../src/ui/cloud-trash', '../src/ui/itineraries',
      '../src/ui/draft-fields', '../src/ui/drafts', '../src/ui/owner-conflicts', '../src/ui/owner-assistant']],
    [shared, ['guest', 'sync/app', 'sync/activity', 'sync/polls', 'sync/start', 'sync/offline-ui', 'sync/invitations', 'sync/itinerary', 'sync/payments', 'sync/remote-chat',
      '../src/ui/print', '../src/integrations/private-files']],
  ]) {
    for (const [key, translation] of Object.entries(catalog)) {
      assert.deepEqual(translation.match(/\{\d+\}/g)?.sort(), key.match(/\{\d+\}/g)?.sort(), key);
    }
    for (const file of files) {
      const source = readFileSync(new URL('../' + file + '.mjs', import.meta.url), 'utf8');
      for (const key of explicitKeys(source)) {
        assert.ok(Object.hasOwn(catalog, key) && catalog[key].trim(), file + ' lacks ' + key);
      }
    }
  }
});

test('invitation actions and confirmation questions use distinct punctuation', () => {
  assert.doesNotMatch(shared['Remove {0}'], /[¿?]/);
  assert.match(shared['Remove access for {0}?'], /^¿[^¿?]+\?$/);
});

test('private conflict and itinerary restore translations stay in the hosted owner catalog', () => {
  for (const key of [
    'Draft saved in this tab for 30 minutes.',
    'Add this activity again',
    'This activity may have been saved and then removed. Check before adding it again.',
    'The save may have completed. Check the trip before entering it again. Reopening may lose unsaved changes.',
    'Session expired. Copy your edits before signing in again.',
    'Sign in again',
    'Edited (saved text hidden)',
    'Itinerary versions', 'Compare revision {0}', 'Restore as new revision', 'Retry same restore',
    'This version already matches the current itinerary.',
    'The trip dates or days changed. Choose a version with the current calendar.',
    'An activity or place is missing. Restoring it could bring back deleted data.',
    'This schedule conflicts with current constraints or a protected stop. Choose another version.',
    'The trip or itinerary history changed. Reopen the trip and compare again.',
    'This itinerary is unavailable. Check your access and reopen the trip.',
    'This version is too large to restore. Choose another version.',
    'This version cannot be restored. Choose another version.',
  ]) {
    assert.ok(owner[key]?.trim() && owner[key] !== key, key);
    assert.ok(!Object.hasOwn(planner, key) && !Object.hasOwn(shared, key), key);
  }
});

test('shared scheduling messages and transport names have translations', () => {
  const source = readFileSync(new URL('../shared-itinerary.mjs', import.meta.url), 'utf8');
  for (const [, key] of source.matchAll(/(?:warnings|blockers)\.add\('([^']+)'/g)) {
    assert.ok(shared[key], key);
  }
  for (const key of ['Saved schedule', 'Your draft', 'Edit schedule {0}', 'Save schedule',
    'Review schedule', 'Check local times across different time zones.', 'Walking', 'Bus', 'Public transit']) {
    assert.ok(shared[key], key);
  }
});

test('shared changes, draft errors and owner comparisons retain Spanish feedback', () => {
  for (const key of ['owner', 'viewer', 'editor', ...Object.values(changeMessages)]) {
    assert.ok(shared[key]?.trim(), key);
  }
  for (const [catalog, file] of [[shared, '../sync/app.mjs'], [shared, '../sync/itinerary.mjs'],
    [owner, '../../src/domain/owner-conflicts.mjs']]) {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8');
    for (const key of messages(source)) assert.ok(catalog[key]?.trim(), file + ' lacks ' + key);
  }
});

test('bound text, accessible labels and placeholders have translations in every app shell', async t => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const projectId = ['demo', randomUUID().slice(0, 8)].join('-');
  const config = { projectId, apiKey: randomUUID(), authDomain: projectId + '.firebaseapp.com' };
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route('**/*', route => route.abort());
  const source = path => readFileSync(new URL(path, import.meta.url), 'utf8');
  // Parse inert markup so the runtime language choice cannot rewrite the
  // original strings before we compare them with the app's own catalog.
  async function check(name, html, catalog) {
    const keys = await page.evaluate(markup => {
      const doc = new DOMParser().parseFromString(markup, 'text/html');
      return [...doc.querySelectorAll('[data-i18n]')].flatMap(node => [
        node.dataset.i18n, node.getAttribute('aria-label'), node.getAttribute('placeholder'),
        ...[...node.childNodes].filter(child => child.nodeType === Node.TEXT_NODE && child.data.trim())
          .map(child => node.dataset.i18n || child.data.trim()),
      ].filter(Boolean));
    }, html);
    assert.ok(keys.length, name);
    for (const key of new Set(keys)) {
      assert.ok(Object.hasOwn(catalog, key) && catalog[key].trim(), name + ' lacks ' + key);
    }
  }
  await check('offline planner template', source('../../src/ui/index.html'), planner);
  const files = await buildClient(root, { hosted: true });
  await check('owner', files.get('index.html'), { ...planner, ...shared, ...owner });
  for (const enabled of [false, true]) {
    await check('Google sign-in', createGoogleLogin({ ...config, planner: enabled }).html, login);
  }
  await check('guest list', source('../guest.html'), shared);
  const trip = source('../sync/index.html');
  await check('shared trip', trip, shared);
  const missing = { ...shared };
  delete missing['Travel Planner / Shared trip'];
  await assert.rejects(check('shared trip', trip, missing), /lacks Travel Planner \/ Shared trip/);
});

test('change history localizes filters, roles, positions, operations and delayed statuses', () => {
  for (const key of [
    'All changes', 'Itinerary', 'Spending', 'Reservations', 'Private changes', 'Owner', 'Editor', 'Viewer',
    'Trip', 'Stop', 'Payment', 'Reservation', 'Stop estimate', 'Visit record', 'Settlement', 'Private details',
    'Guest access', 'Created', 'Shared', 'Restored', 'Added', 'Removed', 'Edited', 'Moved', 'Completed', 'Reversed',
    'Approved', 'Undone', 'Rescheduled', 'Invited', 'Joined', 'Revoked', 'Linked traveler', 'Unlinked traveler',
    'Change history', 'Filter changes', 'Older changes', 'Latest changes', 'Loading changes…', 'Trip history',
    'Some earlier changes could not be read.', 'History unavailable. Reload the latest changes.',
    'Newest first. Positions refer to the time of each change. Each filter shows up to 50 entries. Older details can expire separately.',
    'Day {0} · {1}', 'Pending · {0}', '{0} and {1} more', 'Revision {0} · {1}', 'Access · {0}',
  ]) assert.ok(shared[key]?.trim(), key);
});
