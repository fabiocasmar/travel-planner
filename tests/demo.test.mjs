import assert from 'node:assert/strict';
import { appendFileSync, existsSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { buildClient, buildDemo } from '../scripts/build.mjs';
import { inspectDemo } from '../scripts/distribution.mjs';
import { privateCategories } from '../scripts/privacy-rules.mjs';
import { createDemo, updateDemo, lunchOptions } from '../src/demo/session.mjs';
import { validateTrip } from '../src/domain/trips.mjs';
import { ledgerSummary } from '../src/domain/ledger.mjs';
import { sample, workspace } from './client-fixture.mjs';

const step = (state, type, value) => updateDemo(state, { type, value });
const active = state => state.trips[state.selected];

test('two independent demo trips use the route, completion and ledger rules with exact split cents', () => {
  const initial = createDemo(), other = createDemo();
  assert.equal(initial.trips.length, 2);
  const snapshots = structuredClone(initial);
  for (const selected of [0, 1]) {
    let demo = step(initial, 'trip', selected);
    const { trip } = active(demo);
    assert.notEqual(trip.tripId, other.trips[selected].trip.tripId);
    assert.equal(trip.days.length, 2);
    assert.equal(trip.participants.length, 3);
    assert.equal(ledgerSummary(trip).spentMinor, 1800);
    assert.equal(trip.expenses.length, 1);
    const [first, , flexible] = trip.days[0].visits;
    demo = step(demo, 'move');
    assert.equal(active(demo).trip.days[1].visits.at(-1).visitId, flexible.visitId);
    assert.equal(active(demo).trip.days[0].visits.length, 2);
    demo = step(demo, 'visit');
    assert.equal(active(demo).trip.visitFacts[0].visitId, first.visitId);
    assert.equal(active(demo).trip.visitFacts[0].actualDate, trip.startDate);
    for (const payer of [0, 1, 2]) for (const amount of lunchOptions) {
      const choices = step(step(demo, 'payer', payer), 'amount', amount);
      const done = step(choices, 'split');
      const paid = validateTrip(active(done).trip);
      assert.equal(active(done).stage, 3);
      assert.equal(paid.expenses.length, 2);
      assert.equal(paid.expenses[1].payerId, trip.participants[payer].id);
      const ledger = ledgerSummary(paid);
      assert.equal(ledger.spentMinor, 1800 + amount);
      assert.equal(ledger.participants.reduce((n, p) => n + p.paidMinor - p.spentMinor, 0), 0);
      if (amount === 3001) assert.deepEqual(paid.expenses[1].allocations.map(row => row.amountMinor), [1001, 1000, 1000]);
      assert.deepEqual(done.trips[1 - selected], initial.trips[1 - selected]);
      assert.throws(() => step(done, 'split'));
    }
  }
  assert.deepEqual(initial, snapshots);
});

test('reset replaces both plans, choices, identifiers and all walkthrough progress even after repeated resets', () => {
  let state = createDemo();
  const ids = new Set();
  for (let i = 0; i < 12; i++) {
    assert.equal(state.selected, 0);
    for (const row of state.trips) {
      assert.equal(row.stage, 0);
      assert.equal(row.trip.expenses.length, 1);
      assert.equal(row.trip.visitFacts, undefined);
      assert.equal(row.amount, 3001);
      assert.equal(row.payer, 1);
      assert.equal(row.trip.days[0].visits.length, 3);
      assert.ok(!ids.has(row.trip.tripId));
      ids.add(row.trip.tripId);
    }
    if (i % 2) {
      state = step(state, 'move');
      state = step(state, 'trip', 1);
      state = step(step(state, 'move'), 'visit');
      state = step(step(step(state, 'amount', 2400), 'payer', 2), 'split');
    }
    state = step(state, 'reset');
  }
});

test('the demonstration has no user text or arbitrary trip or expense inputs', () => {
  const state = createDemo();
  for (const type of ['visit', 'split', 'import', 'profile', 'unknown']) assert.throws(() => step(state, type));
  for (const index of [null, '1', -1, 2, {}, 0.5]) assert.throws(() => step(state, 'trip', index));
  const moved = step(state, 'move');
  assert.throws(() => step(moved, 'move'));
  const split = step(moved, 'visit');
  for (const value of [null, '0', 1.2, -1, 3, 998877, {}, 'Private name']) {
    assert.throws(() => step(split, 'payer', value));
    assert.throws(() => step(split, 'amount', value));
  }
});

test('standalone demo assets are exact, reproducible, separate and free of network, account and persistent storage code', async t => {
  const { root, dist, putExample } = workspace(t);
  const output = join(root, 'dist-demo');
  const files = await buildDemo(root);
  assert.equal(existsSync(dist), false);
  const names = ['LICENSE', 'app.js', 'icon.svg', 'index.html', 'landscape.svg', 'styles.css'];
  assert.deepEqual(readdirSync(output).sort(), names);
  assert.deepEqual(files, await buildDemo(root, { write: false }));
  const audit = await inspectDemo(root);
  assert.deepEqual(audit.files.map(row => row.name), names);
  assert.match(audit.sha256, /^[a-f0-9]{64}$/);
  for (const [path, contents] of files) {
    assert.equal(readFileSync(join(output, path), 'utf8'), contents);
    assert.deepEqual(privateCategories(contents), []);
    assert.doesNotMatch(contents.replaceAll('http://www.w3.org/2000/svg', ''),
      /https?:\/\/|firebase|apiKey|localStorage|sessionStorage|indexedDB|document\.cookie|BroadcastChannel|WebSocket|EventSource|XMLHttpRequest|sendBeacon|serviceWorker|fetch\s*\(|\.open\s*\(|\/planner\/|\/shared\/|\/api\/|<iframe|<form|<input|<a\s|\.map\b.*sourceMappingURL/i);
  }
  assert.match(files.get('index.html'), /connect-src 'none'/);
  assert.match(files.get('index.html'), /form-action 'none'/);
  putExample(sample);
  writeFileSync(join(root, '.env'), 'unlisted-value');
  assert.deepEqual(await buildDemo(root, { write: false }), files);
  await buildClient(root);
  for (const file of readdirSync(dist)) assert.doesNotMatch(readFileSync(join(dist, file), 'utf8'), /Reset demo|Briar Quay|Ember Ridge/);
  assert.deepEqual(await inspectDemo(root), audit);
  appendFileSync(join(output, 'app.js'), '\n// drift');
  await assert.rejects(inspectDemo(root));
  writeFileSync(join(output, 'app.js'), files.get('app.js'));
  writeFileSync(join(output, 'hidden.txt'), 'extra');
  await assert.rejects(inspectDemo(root));
  await assert.rejects(buildDemo(root));
  assert.ok(existsSync(join(output, 'hidden.txt')));
});

test('the demo build refuses unlisted imports, private dependencies, redirected outputs and outbound code', async t => {
  for (const line of ["import '../storage/trips.mjs';", "fetch('/api/');", 'sessionStorage.clear();']) {
    const { root } = workspace(t);
    appendFileSync(join(root, 'src/demo/app.mjs'), '\n' + line);
    await assert.rejects(buildDemo(root));
    assert.ok(!existsSync(join(root, 'dist-demo')));
  }
  const { root } = workspace(t);
  symlinkSync('src', join(root, 'dist-demo'));
  await assert.rejects(buildDemo(root));
  rmSync(join(root, 'dist-demo'));
  await buildDemo(root);
  const file = join(root, 'dist-demo/app.js');
  rmSync(file);
  symlinkSync('../src/demo/app.mjs', file);
  await assert.rejects(inspectDemo(root));
  await assert.rejects(buildDemo(root));
});

test('guided labels, fixture choices, status and balances have a Spanish rendering with the same placeholders', async () => {
  const { explicitKeys } = await import('./message-keys.mjs');
  const { demo } = await import('../src/i18n/demo.mjs');
  const markup = readFileSync(new URL('../src/demo/index.html', import.meta.url), 'utf8');
  const script = readFileSync(new URL('../src/demo/app.mjs', import.meta.url), 'utf8');
  const labels = [
    ...explicitKeys(script), ...[...markup.matchAll(/data-label="([^"]+)"/g)].map(match => match[1]),
    'Move to day 2', 'Mark as visited', 'Save lunch split', 'Try the other trip',
    'Make time for the view', 'Record a visit', 'Split lunch three ways', 'Walkthrough complete',
    'Paid by', 'Lunch total', 'Shared lunch', 'Gets back {0}', 'Owes {0}', 'Even', 'Moved', 'Visited', 'Meal',
  ];
  for (const { trip } of createDemo().trips) {
    labels.push(trip.title, trip.expenses[0].description, ...trip.days.flatMap(day => day.visits.map(visit => visit.name)));
  }
  for (const key of labels) {
    assert.ok(demo[key]?.trim(), key);
    assert.deepEqual(demo[key].match(/\{\d+\}/g)?.sort(), key.match(/\{\d+\}/g)?.sort(), key);
  }
});
