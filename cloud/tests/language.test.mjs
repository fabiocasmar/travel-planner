import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { planner } from '../../src/i18n/planner.mjs';
import { owner } from '../../src/i18n/owner.mjs';
import { login } from '../../src/i18n/login.mjs';
import { shared } from '../../src/i18n/shared.mjs';

test('hosted controls, sign-in and shared modules have translated message keys', () => {
  for (const [catalog, files] of [
    [login, ['google-start']],
    [{ ...planner, ...shared, ...owner }, ['../src/ui/hosted', '../src/ui/cloud-usage', '../src/ui/cloud-trash',
      '../src/ui/draft-fields', '../src/ui/drafts', '../src/ui/owner-conflicts']],
    [shared, ['guest', 'sync/app', 'sync/start', 'sync/offline-ui', 'sync/invitations', 'sync/itinerary', 'sync/payments', 'sync/remote-chat',
      '../src/integrations/private-files']],
  ]) {
    for (const [key, translation] of Object.entries(catalog)) {
      assert.deepEqual(translation.match(/\{\d+\}/g)?.sort(), key.match(/\{\d+\}/g)?.sort(), key);
    }
    for (const file of files) {
      const source = readFileSync(new URL('../' + file + '.mjs', import.meta.url), 'utf8');
      for (const [, key] of source.matchAll(/\b(?:t|show)\('([^']+)'/g)) {
        assert.ok(Object.hasOwn(catalog, key) && catalog[key].trim(), file + ' lacks ' + key);
      }
    }
  }
});

test('invitation actions and confirmation questions use distinct punctuation', () => {
  assert.doesNotMatch(shared['Remove {0}'], /[¿?]/);
  assert.match(shared['Remove access for {0}?'], /^¿[^¿?]+\?$/);
});

test('private conflict translations stay in the hosted owner catalog', () => {
  for (const key of [
    'Draft saved in this tab for 30 minutes.',
    'Add this activity again',
    'This activity may have been saved and then removed. Check before adding it again.',
    'The save may have completed. Check the trip before entering it again. Reopening may lose unsaved changes.',
    'Session expired. Copy your edits before signing in again.',
    'Sign in again',
    'Edited (saved text hidden)',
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
