import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { launchClient } from '../mcp-child.mjs';
import { bookshop, now } from '../recovery-fixture.mjs';
import { toBackup } from '../../src/domain/trips.mjs';

const read = 'get_trip_context';
const preview = 'preview_trip_changes';
const submit = 'submit_trip_proposal';

async function setup(t, client) {
  const { origin, logs, call } = await launchClient(t, client);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 375, height: 820 } });
  const page = await context.newPage();
  page.setDefaultTimeout(4000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.name));
  await context.route('**/*', route => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    errors.push('Non-local request');
    return route.abort();
  });
  if (client === 'claude') await page.clock.setFixedTime(now);
  await page.goto(origin);
  await page.locator('#library').waitFor();
  const click = name => page.getByRole('button', { name, exact: true }).click();
  const tool = async (name, args) => {
    const result = await call(name, args);
    assert.ok(!result.isError, name);
    return JSON.parse(result.content[0].text);
  };
  const grant = async (access = 'proposal', { costs = true } = {}) => {
    await click('Chat access');
    await page.getByRole('combobox', { name: 'Permission' }).selectOption(access);
    await page.getByLabel('Travel and visit times').check();
    if (costs) await page.getByLabel('Estimates and forecast changes').check();
    await click('Grant access');
    await page.getByRole('button', { name: 'Revoke access' }).waitFor();
    return tool(read);
  };
  t.after(() => {
    assert.deepEqual(errors, []);
    assert.doesNotMatch(logs.join(''), /Canary|Bookshop|Museum|Field trip|Private|@example/);
  });
  return { page, call, click, tool, grant };
}

test('stdio and the planner handle consent, brief approval, reloading and a proposed move', { timeout: 30000 }, async t => {
  const { page, click, call, tool, grant } = await setup(t, 'codex');
  assert.equal((await call(read)).isError, true);
  await click('Save an idea');
  await page.getByLabel('Trip name').fill('Canary draft');
  await page.getByLabel('Notes', { exact: true }).fill('Private reminder');
  await click('Save idea');
  const limited = await grant('read');
  assert.deepEqual(limited.days, []);
  assert.equal((await call(preview, { baseRevision: limited.baseRevision, brief: { text: 'Two days' } })).isError, true);
  await click('Revoke access');
  await page.getByRole('button', { name: 'Chat access' }).waitFor();
  assert.equal((await call(read)).isError, true);
  const context = await grant();
  const { baseRevision } = context;
  const first = await tool(preview, { baseRevision, brief: { text: 'Two easy days in Bay' } });
  assert.equal(first.candidates[0].days.length, 2);
  const args = { baseRevision, candidateId: first.candidates[0].candidateId, idempotencyKey: 'first' };
  assert.equal((await tool(submit, args)).status, 'pending');
  assert.equal((await tool(submit, args)).status, 'pending');
  assert.equal(await page.locator('select[name=day]').count(), 0);
  await click('Review chat proposal');
  await click('Approve changes');
  await page.locator('select[name=day]').waitFor();
  await page.reload();
  await click('Canary draft');
  const after = await grant();
  const [a, b] = after.days;
  assert.equal(a.visits.length, 2);
  const move = { type: 'moveVisit', visitId: a.visits[0].visitId, dayId: b.dayId };
  const changes = await tool(preview, { baseRevision: after.baseRevision, operations: [move] });
  assert.equal(changes.candidates[0].days[0].after.length, 1);
  await tool(submit, {
    baseRevision: after.baseRevision, candidateId: changes.candidates[0].candidateId, idempotencyKey: 'move',
  });
  await click('Review chat proposal');
  await click('Approve changes');
  await page.getByRole('button', { name: 'Chat access' }).waitFor();
  await page.reload();
  await click('Canary draft');
  assert.equal((await grant('read')).days[1].visits.length, 3);
  await click('My trips');
  await page.locator('#library').waitFor();
  assert.equal((await call(read)).isError, true);
});

test('scoped missed-visit submission respects revocation and local approval', { timeout: 30000 }, async t => {
  const { page, click, call, tool, grant } = await setup(t, 'claude');
  const { trip, book } = bookshop();
  trip.pendingVisits[0].note = 'Private canary';
  await page.locator('#restore-file').setInputFiles({
    name: 'sample.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(toBackup(trip))),
  });
  const offer = async () => {
    const { pending, baseRevision } = await grant();
    const changes = await tool(preview, { baseRevision, recovery: { visitId: pending[0].visitId } });
    const [best] = changes.candidates;
    assert.equal(best.extraTravelMinutes, 5);
    assert.equal(best.slackMinutes, 5);
    assert.equal(best.deltaMinor, 2300);
    const args = { baseRevision, candidateId: best.candidateId, idempotencyKey: 'recovery' };
    assert.equal((await call(submit, { ...args, candidateId: book })).isError, true);
    assert.equal((await tool(submit, args)).status, 'pending');
    return args;
  };
  const revoked = await offer();
  await click('Revoke access');
  await page.getByRole('button', { name: 'Chat access' }).waitFor();
  assert.equal((await call(submit, revoked)).isError, true);
  assert.equal(await page.getByRole('button', { name: 'Review chat proposal' }).count(), 0);
  await offer();
  await click('Review chat proposal');
  await click('Approve changes');
  await page.getByRole('button', { name: 'Chat access' }).waitFor();
  await page.reload();
  await click('Field trip');
  const latest = await grant('read');
  assert.deepEqual(latest.pending, []);
  assert.equal(latest.days[1].visits.length, 2);
});

test('a concurrent local edit invalidates an open chat review before approval', { timeout: 30000 }, async t => {
  const { page, click, call, tool, grant } = await setup(t, 'codex');
  await click('Save an idea');
  await page.getByLabel('Trip name').fill('Canary draft');
  await click('Save idea');
  const { baseRevision } = await grant();
  const { candidates } = await tool(preview, { baseRevision, brief: { text: 'Two easy days' } });
  await tool(submit, { baseRevision, candidateId: candidates[0].candidateId, idempotencyKey: 'stale' });
  await click('Review chat proposal');

  const other = await page.context().newPage();
  const choose = name => other.getByRole('button', { name, exact: true }).click();
  await other.goto(page.url());
  await choose('Canary draft');
  await choose('Edit trip');
  await other.getByLabel('Trip name').fill('Changed draft');
  await choose('Save changes');
  await other.getByRole('heading', { name: 'Changed draft' }).waitFor();
  await other.close();

  await click('Approve changes');
  await page.getByRole('dialog').getByRole('alert').waitFor();
  await click('Decline');
  assert.equal((await call(read)).isError, true);
  await page.reload();
  await click('Changed draft');
  assert.equal(await page.locator('select[name=day]').count(), 0);
});

test('losing the local connection while the review is open preserves the original trip', { timeout: 30000 }, async t => {
  const { page, click, tool, grant } = await setup(t, 'codex');
  await click('Save an idea');
  await page.getByLabel('Trip name').fill('Canary draft');
  await click('Save idea');
  const { baseRevision } = await grant();
  const { candidates } = await tool(preview, { baseRevision, brief: { text: 'Two easy days' } });
  await tool(submit, { baseRevision, candidateId: candidates[0].candidateId, idempotencyKey: 'lost' });
  await click('Review chat proposal');
  await page.getByRole('dialog', { name: 'Review changes' }).waitFor();
  await page.route('**/*', route => route.abort());
  await click('Approve changes');
  await page.getByRole('dialog').getByRole('alert').waitFor();
  await click('Decline');
  await page.unroute('**/*');
  await page.reload();
  await click('Canary draft');
  assert.equal(await page.locator('select[name=day]').count(), 0);
});

test('an undated Lisbon brief can be refined through MCP before the first save', { timeout: 30000 }, async t => {
  const { page, click, call, tool, grant } = await setup(t, 'codex');
  await click('Save an idea');
  await page.getByLabel('Trip name').fill('Canary weekend');
  await click('Save idea');
  const original = await grant('proposal', { costs: false });
  const { baseRevision } = original;
  const text = 'Three relaxed days in Lisbon';
  const initial = await tool(preview, { baseRevision, brief: { text } });
  const revised = await tool(preview, { baseRevision, brief: { text, refinement: 'Less walking' } });
  for (const result of [initial, revised]) {
    assert.equal(result.candidates.length, 1);
    const { days } = result.candidates[0];
    assert.deepEqual(days.map(d => d.offset), [0, 1, 2]);
    assert.deepEqual(days.map(d => d.after.length), [2, 2, 2]);
    assert.ok(days.every(d => d.before.length === 0 && !('date' in d)));
    assert.ok(!('deltaMinor' in result.candidates[0]));
  }
  assert.deepEqual(initial.candidates[0].days.map(d => d.walkingMinutes), [12, 12, 12]);
  assert.deepEqual(revised.candidates[0].days.map(d => d.walkingMinutes), [4, 4, 4]);
  assert.notEqual(initial.candidates[0].candidateId, revised.candidates[0].candidateId);
  const response = await tool(submit, {
    baseRevision, candidateId: revised.candidates[0].candidateId, idempotencyKey: 'lisbon-revision',
  });
  assert.equal(response.status, 'pending');
  assert.deepEqual(await tool(read), original);
  assert.equal(await page.locator('select[name=day]').count(), 0);
  await click('Review chat proposal');
  await click('Approve changes');
  await page.locator('select[name=day]').waitFor();
  await page.reload();
  await click('Canary weekend');
  await page.getByRole('button', { name: 'Add dates', exact: true }).waitFor();
  assert.equal((await call(read)).isError, true);
  const restored = await grant('read', { costs: false });
  assert.deepEqual(restored.days.map(d => d.visits.length), [2, 2, 2]);
  assert.ok(!('currency' in restored));
  assert.ok(restored.days.every(d => !('date' in d) && d.visits.every(v => !('estimateMinor' in v))));
  await click('Revoke access');
  assert.equal((await call(read)).isError, true);
});
