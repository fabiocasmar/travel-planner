import assert from 'node:assert/strict';
import test from 'node:test';
import { request } from '../src/storage/cloud.mjs';

test('a full Trash explains how to make room without disclosing response details', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response('Private details', { status: 507 }));
  await assert.rejects(request({ action: 'delete' }), error =>
    /Trash is full/.test(error.message) && /My trips/.test(error.message) && !error.message.includes('Private details'));
});

test('restore conflicts and expired entries direct the owner to reopen Trash', async t => {
  let status = 409;
  t.mock.method(globalThis, 'fetch', async () => new Response('Private details', { status }));
  await assert.rejects(request({ action: 'restoreTrash' }), /already exists.*Trash/);
  status = 410;
  await assert.rejects(request({ action: 'delete' }), /already removed.*My trips.*Trash/);
  await assert.rejects(request({ action: 'restoreTrash' }), /expired.*Trash/);
  await assert.rejects(request({ action: 'purgeTrash' }), /expired.*Trash/);
});

test('an oversized archive leaves the active trip in place and tells the owner what happened', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response('{}', { status: 413 }));
  await assert.rejects(request({ action: 'delete' }), /too large.*Trash.*active/);
});
