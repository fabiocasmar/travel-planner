import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8');
const plan = read('docs/product-plan.html');
const readme = read('README.md');
const tasks = new Map();
const links = text => [...text.matchAll(/\[(T\d{2})\]\(([^)]+)\)/g)].map(([, id, href]) => {
  assert.equal(href, 'issues/' + id + '.md');
  assert.ok(tasks.has(id), id);
  return id;
});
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
  const tickets = new Set();
  const rows = /^\| \[(T\d{2}) · [^\]]+\]\(([^)]+)\) \| (\d+) \| ([^|]+) \|/gm;
  for (const [, id, href, ticket, dependencies] of readme.matchAll(rows)) {
    assert.equal(href, 'issues/' + id + '.md');
    assert.ok(!tickets.has(ticket), ticket);
    tickets.add(ticket);
    const task = tasks.get(id);
    assert.ok(task && !seen.has(id), id);
    assert.ok(task.checks > 0, id);
    assert.deepEqual(links(dependencies), task.dependencies, id);
    for (const other of task.dependencies) {
      assert.ok(seen.has(other), id + ' depends on ' + other);
      assert.ok(tasks.get(other).phase <= task.phase, other + ' arrives too late for ' + id);
    }
    seen.add(id);
  }
  assert.deepEqual(seen, new Set(tasks.keys()));
  assert.deepEqual(tickets, new Set(Array.from({ length: 38 }, (_, i) => String(i + 1))));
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

test('the prototype includes all Markdown tasks, phases and local source links', () => {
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
    const file = body.match(/<a href="([^"]+)"/)?.[1];
    assert.equal(file, '../issues/' + id + '.md', id);
    assert.equal(read('docs/' + file).trim(), task.spec);
  }
});

test('each epic lists the same tasks in the README and browser filters', () => {
  const options = [...plan.matchAll(/<option value="(\d+)">E(\d+) · ([^<]+)<\/option>/g)];
  const cards = [...plan.matchAll(/data-epic="([^"]*)" id="(T\d+)"/g)];
  const entries = new Map();
  for (const [, number, name, phase, members] of readme.matchAll(/^\| E(\d+) · ([^|]+) \| P(\d) \| ([^|]+) \|$/gm)) {
    assert.ok(!entries.has(number));
    const ids = links(members);
    assert.equal(ids.length, new Set(ids).size);
    assert.equal(Math.min(...ids.map(id => tasks.get(id).phase)), Number(phase));
    entries.set(number, { name, ids });
  }
  assert.equal(entries.size, 17);
  assert.equal(options.length, entries.size);
  assert.deepEqual(new Set(options.map(([, , number]) => number)), new Set(entries.keys()));
  for (const [, value, number, label] of options) {
    assert.equal(Number(number), Number(value));
    assert.equal(entries.get(number).name, label.replaceAll('&amp;', '&'));
    const matches = cards.filter(([, ids]) => ids.split(' ').includes(value)).map(([, , id]) => id);
    assert.ok(matches.length > 0, number);
    assert.deepEqual(new Set(matches), new Set(entries.get(number).ids), number);
  }
});

test('the later R-series plan points to a local validation file for each work item', () => {
  const path = 'docs/superpowers/plans/';
  const roadmap = read(path + '2026-12-17-travel-planner-v1.md');
  const sections = roadmap.split(/^### R(?=\d{2} · )/m).slice(1);
  assert.equal(sections.length, 38);
  for (const [index, section] of sections.entries()) {
    const n = String(index + 1).padStart(2, '0');
    assert.ok(section.startsWith(n + ' · '));
    const file = section.match(/\[Validation notes\]\(([^)]+)\)/)?.[1];
    assert.equal(file, '../../validation/r' + n + '.md');
    assert.match(read(path + file), /^# /);
  }
});

test('missed visits stay local and delay comparisons reuse the same workflow', () => {
  const visited = new Set();
  function visit(id) {
    if (visited.has(id)) return;
    visited.add(id);
    assert.equal(tasks.get(id).phase, 0, id);
    assert.doesNotMatch(tasks.get(id).spec, /\x60Assistant\x60/, id);
    for (const dependency of tasks.get(id).dependencies) visit(dependency);
  }
  visit('T37');
  for (const id of ['T09', 'T10', 'T13', 'T26']) assert.ok(visited.has(id), id);
  for (const id of ['T04', 'T24', 'T29', 'T38']) {
    assert.ok(tasks.get(id).dependencies.includes('T37'), id);
  }
  assert.equal(tasks.get('T38').phase, 1);
  assert.ok(tasks.get('T38').dependencies.includes('T24'));
  assert.ok(tasks.get('T16').dependencies.includes('T38'));
  const spec = read('docs/dayshift.md');
  for (const [, id] of spec.matchAll(/\.\.\/issues\/(T\d+)\.md/g)) assert.ok(tasks.has(id), id);
});

test('task counts and estimates agree in the roadmap and browser', () => {
  const totals = [0, 0];
  assert.ok(readme.includes('**' + tasks.size + ' tasks**'));
  assert.ok(plan.includes('>' + tasks.size + ' original tasks<'));
  for (const phase of [0, 1, 2, 3]) {
    const group = [...tasks.values()].filter(t => t.phase === phase);
    const days = [0, 0];
    for (const { spec } of group) {
      const field = spec.match(/\*\*Initial estimate\*\* (.+)/)[1].trim();
      if (phase === 3) {
        assert.equal(field, 'To be assessed');
        continue;
      }
      const range = field.match(/\d+/g).map(Number);
      days[0] += range[0];
      days[1] += range.at(-1);
    }
    const effort = phase === 3 ? 'To be assessed' : days.join('–') + ' days';
    assert.ok(readme.split('### P' + phase + ' · ')[1].split('### P')[0].includes(group.length + ' tasks · ' + effort));
    assert.ok(plan.split('class="phase" data-p="' + phase + '"')[1].split('</button>')[0]
      .includes(group.length + ' tasks &nbsp; / &nbsp; ' + effort));
    totals[0] += days[0];
    totals[1] += days[1];
  }
  for (const source of [plan, readme]) assert.ok(source.includes(totals.join('–') + ' working days'));
});
