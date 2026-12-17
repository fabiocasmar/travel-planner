import assert from 'node:assert/strict';
import test from 'node:test';
import { request } from '../src/storage/cloud.mjs';

test('a full Trash explains how to make room without disclosing response details', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response('Private details', { status: 507 }));
  await assert.rejects(request({ action: 'delete' }), error =>
    /Trash is full/.test(error.message) && /My trips/.test(error.message) && !error.message.includes('Private details'));
});

test('restore conflicts and expired entries explain the current Trash state', async t => {
  let status = 409;
  t.mock.method(globalThis, 'fetch', async () => new Response('Private details', { status }));
  await assert.rejects(request({ action: 'restoreTrash' }), /already exists.*Trash/);
  status = 410;
  await assert.rejects(request({ action: 'delete' }), /already removed.*My trips.*Trash/);
  await assert.rejects(request({ action: 'restoreTrash' }), /Trash.*expired/);
  await assert.rejects(request({ action: 'purgeTrash' }), /Trash.*expired/);
});

test('an oversized archive leaves the active trip in place and tells the owner what happened', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response('{}', { status: 413 }));
  await assert.rejects(request({ action: 'delete' }), /too large.*Trash.*active/);
});

test('only a verified Trash size response identifies the permanent removal option', async t => {
  let data = { code: 'TRASH_SIZE' };
  t.mock.method(globalThis, 'fetch', async () => Response.json(data, { status: 413 }));
  await assert.rejects(request({ action: 'delete' }), { code: 'TRASH_SIZE' });
  await assert.rejects(request({ action: 'save' }), e => e.code == null);
  await assert.rejects(request({ action: 'delete', confirmedPermanent: true }), e => e.code == null);
  data = { details: 'Private content' };
  await assert.rejects(request({ action: 'delete' }), e => e.code == null && !e.message.includes('Private content'));
});

test('a gone Trash item signals a list refresh without exposing server details', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response('Private details', { status: 410 }));
  for (const action of ['restoreTrash', 'purgeTrash']) {
    await assert.rejects(request({ action }), e => e.code === 'TRASH_GONE' && !e.message.includes('Private'));
  }
});
