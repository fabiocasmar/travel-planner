import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildClient } from '../scripts/build.mjs';
import { sample, workspace } from './client-fixture.mjs';
import { mountPrivateFiles } from '../src/integrations/private-files.mjs';

test('a local clone starts without private file controls or a connection', () => {
  const client = { extension() { assert.fail('Unexpected connection'); } };
  assert.equal(mountPrivateFiles(null, { client, role: 'owner' }), null);
  assert.equal(mountPrivateFiles(null, { enabled: true }), null);
});

test('the private file integration and local artifacts stay out of both standalone client packages', async t => {
  const { root, dist, putExample } = workspace(t);
  putExample(sample);
  const marker = 'FictionalTicketContent';
  const artifacts = [marker, 'PrivateReferenceValue', 'UnsharedLocalDraft', 'UnsharedProfile', 'UnsharedWishlist'];
  writeFileSync(join(root, 'private-copy.json'), JSON.stringify(artifacts));
  writeFileSync(join(root, 'src/ui/private-document.txt'), marker);
  for (const withExample of [false, true]) {
    await buildClient(root, { withExample });
    const content = readdirSync(dist).map(name => readFileSync(join(dist, name), 'utf8')).join('');
    for (const value of [...artifacts, Buffer.from(marker).toString('base64'), 'mountPrivateFiles', 'privateFiles',
      'private-document.txt', 'Save recovery copy', 'private-copy.json']) assert.ok(!content.includes(value));
  }
  for (const field of ['attachments', 'providerReference', 'files', 'wishlist', 'profile', 'drafts']) {
    putExample({ ...sample, [field]: marker });
    await assert.rejects(buildClient(root, { withExample: true }));
  }
});
