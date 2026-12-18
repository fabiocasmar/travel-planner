import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { explicitKeys, messages } from '../../tests/message-keys.mjs';
import { changeMessages } from '../sync/client.mjs';
import { planner } from '../../src/i18n/planner.mjs';
import { owner } from '../../src/i18n/owner.mjs';
import { login } from '../../src/i18n/login.mjs';
import { shared } from '../../src/i18n/shared.mjs';

test('hosted controls, sign-in and shared modules have translated message keys', () => {
  for (const [catalog, files] of [
    [login, ['google-start']],
    [{ ...planner, ...shared, ...owner }, ['../src/ui/hosted', '../src/ui/cloud-usage', '../src/ui/cloud-trash',
      '../src/ui/draft-fields', '../src/ui/drafts', '../src/ui/owner-conflicts']],
    [shared, ['guest', 'sync/app', 'sync/start', 'sync/offline-ui', 'sync/invitations', 'sync/remote-chat',
      '../src/integrations/private-files']],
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

test('shared changes, draft errors and owner comparisons retain Spanish feedback', () => {
  for (const key of ['owner', 'viewer', 'editor', ...Object.values(changeMessages)]) {
    assert.ok(shared[key]?.trim(), key);
  }
  for (const [catalog, file] of [[shared, '../sync/app.mjs'], [owner, '../../src/domain/owner-conflicts.mjs']]) {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8');
    for (const key of messages(source)) assert.ok(catalog[key]?.trim(), file + ' lacks ' + key);
  }
});
