import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8');
const plan = read('docs/product-plan.html');
const readme = read('README.md');
const tasks = new Map();
for (const name of readdirSync(new URL('issues/', root)).filter(name => /^T\d+\.md$/.test(name))) {
  const id = name.slice(0, -3);
  const spec = read('issues/' + name).trim();
  const field = label => spec.split('**' + label + '** ')[1].split('\n')[0].trim();
  assert.ok(spec.startsWith('# ' + id + ' · '), id);
  tasks.set(id, {
    spec,
    phase: Number(field('Labels').match(/P(\d)/)[1]),
    dependencies: field('Dependencies').match(/T\d+/g) ?? [],
    checks: spec.match(/^- \[ \] /gm)?.length ?? 0,
  });
}

test('each dependency comes first and is available in the same or an earlier phase', () => {
  const seen = new Set();
  for (const [, id] of readme.matchAll(/\]\(issues\/(T\d+)\.md\)/g)) {
    const task = tasks.get(id);
    assert.ok(task && !seen.has(id), id);
    assert.ok(task.checks > 0, id);
    for (const other of task.dependencies) {
      assert.ok(seen.has(other), id + ' depends on ' + other);
      assert.ok(tasks.get(other).phase <= task.phase, other + ' arrives too late for ' + id);
    }
    seen.add(id);
  }
  assert.deepEqual(seen, new Set(tasks.keys()));
});

test('the first release can plan from a brief without cloud sync', () => {
  for (const id of ['T24','T26','T27','T28','T29']) assert.equal(tasks.get(id).phase, 0, id);
  const closure = new Set();
  function visit(id) {
    if (closure.has(id)) return;
    closure.add(id);
    for (const dep of tasks.get(id).dependencies) visit(dep);
  }
  visit('T29');
  for (const id of ['T24','T26','T27','T28']) assert.ok(closure.has(id), id);
  for (const id of ['T17','T18','T19','T20','T36']) assert.ok(!closure.has(id), id);
});

test('the prototype includes all Markdown tasks, phases and live issue links', () => {
  const escape = text => text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
    .replaceAll('"','&quot;').replaceAll("'",'&#x27;');
  const cards = [...plan.matchAll(/<details class="row" data-p="(\d)" data-epic="([^"]*)" id="(T\d+)">([\s\S]*?)<\/details>/g)];
  assert.equal(cards.length, tasks.size);
  const seen = new Set();
  for (const [, phase, , id, body] of cards) {
    assert.ok(tasks.has(id) && !seen.has(id), id);
    seen.add(id);
    const task = tasks.get(id);
    assert.equal(Number(phase), task.phase, id);
    assert.ok(body.includes(escape(task.spec)), id);
    const line = readme.split('\n').find(s => s.includes('](issues/' + id + '.md)'));
    const link = line.match(/\[#\d+\]\(([^)]+)\)/)[1];
    assert.ok(body.includes('href="' + link + '"'), id);
  }
});

test('each epic filter has matching tasks and a roadmap entry', () => {
  const options = [...plan.matchAll(/<option value="(\d+)">E(\d+) · /g)];
  assert.ok(options.length > 0);
  for (const [, value, number] of options) {
    assert.equal(Number(number), Number(value));
    assert.ok(plan.includes('data-epic="' + value + '"'), number);
    assert.ok(decodeURIComponent(readme).includes('label:"E' + number + ' · '), number);
  }
});
