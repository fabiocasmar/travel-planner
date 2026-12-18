import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildClient } from '../scripts/build.mjs';
import { sample, workspace } from './client-fixture.mjs';

function snapshot(dir) {
  return Object.fromEntries(readdirSync(dir).sort().map(name => [name, readFileSync(join(dir, name), 'utf8')]));
}

test('builds byte-identical, allowlisted assets without any examples or private inputs', async t => {
  const { root, dist } = workspace(t);
  writeFileSync(join(root, 'src/extra.js'), 'not for distribution');
  writeFileSync(join(root, '.env'), 'not for distribution');
  await buildClient(root);
  const plain = snapshot(dist);
  assert.deepEqual(Object.keys(plain), ['LICENSE', 'app.js', 'icon.svg', 'index.html', 'landscape.svg', 'styles.css']);
  assert.equal(plain.LICENSE, readFileSync(new URL('../LICENSE', import.meta.url), 'utf8'));
  assert.match(plain.LICENSE, /^MIT License\n+Copyright \(c\) 2026 fabiocasmar\n/);
  assert.doesNotMatch(Object.values(plain).join(''), /not for distribution|new[- ]york|Waterfront/i);
  const other = workspace(t);
  other.putExample(sample);
  await buildClient(other.root);
  assert.deepEqual(snapshot(other.dist), plain);
  await buildClient(other.root, { withExample: true });
  const optional = snapshot(other.dist);
  assert.match(optional['example.js'], /Waterfront/);
  assert.equal(optional.LICENSE, plain.LICENSE);
  assert.equal(optional['app.js'], plain['app.js']);
  assert.doesNotMatch(optional['index.html'], /Waterfront/);
  await buildClient(other.root);
  assert.deepEqual(snapshot(other.dist), plain);
  rmSync(other.example);
  assert.equal(await buildClient(other.root, { withExample: true }), false);
  assert.deepEqual(snapshot(other.dist), plain);
});

test('rejects undeclared imports and symbolic links to other inputs', async t => {
  const { root, dist } = workspace(t);
  writeFileSync(join(root, 'src/extra.mjs'), 'console.log(1)');
  appendFileSync(join(root, 'src/app.mjs'), "\nimport './extra.mjs';");
  await assert.rejects(buildClient(root));
  assert.equal(existsSync(dist), false);
  const other = workspace(t);
  const asset = join(other.root, 'src/ui/icon.svg');
  rmSync(asset);
  symlinkSync('landscape.svg', asset);
  await assert.rejects(buildClient(other.root));
});

test('an unreviewed template field cannot enter the package', async t => {
  const { root, dist, putExample } = workspace(t);
  const changed = structuredClone(sample);
  changed.days[0].stops[0].notes = 'not for distribution';
  putExample(changed);
  await assert.rejects(buildClient(root, { withExample: true }));
  assert.equal(existsSync(dist), false);
});

for (const [kind, value] of [
  ['destination', 'const city = "Lisbon"'],
  ['example place', 'const title = "Central Park"'],
  ['account', 'const accountId = "demo"'],
  ['address', 'const user = "' + ['example', 'example.invalid'].join('@') + '"'],
  ['date', 'const start = "2035-02-03"'],
]) {
  test(`blocks a fixed ${kind} in the engine even if the bundler removes it`, async t => {
    const { root } = workspace(t);
    appendFileSync(join(root, 'src/domain/validation.mjs'), '\n' + value + ';');
    await assert.rejects(buildClient(root), /Hardcoded/);
  });
}

for (const [kind, value] of [
  ['email', ['sample', 'example.invalid'].join('@')],
  ['booking', ['Booking', 'TEST123'].join(': ')],
]) {
  test(`blocks a private ${kind} in an allowed template label before writing files`, async t => {
    const { root, dist, putExample } = workspace(t);
    putExample({ ...sample, title: value });
    await assert.rejects(buildClient(root, { withExample: true }), /Private data/);
    assert.equal(existsSync(dist), false);
  });
}

test('the optional city name is visible before opening the sample and absent from the core', async t => {
  const { root, dist, putExample } = workspace(t);
  putExample(sample);
  await buildClient(root, { withExample: true });
  const labeled = snapshot(dist);
  assert.match(labeled['index.html'], /View New York example/);
  assert.doesNotMatch(labeled['app.js'], /new[- ]york/i);
  await buildClient(root);
  assert.doesNotMatch(Object.values(snapshot(dist)).join(''), /new[- ]york/i);
});

test('the offline bundle contains no weather provider, forecast controls or connection grant', async t => {
  const { root, dist } = workspace(t);
  await buildClient(root);
  const plain = snapshot(dist);
  assert.doesNotMatch(plain['index.html'], /connect-src|open-meteo/);
  assert.doesNotMatch(plain['app.js'], /open-meteo|Review forecast request/i);
});

test('the optional package includes only explicitly listed companion templates and blocks private or ambiguous data', async t => {
  const { root, putExample, dist } = workspace(t);
  putExample(sample);
  const extra = {
    schemaVersion: 3, kind: 'itinerary-template', title: 'Harbor loop', attribution: 'Fictional studio',
    days: [{ offset: 0, stops: [{ kind: 'visit', name: 'Water garden', city: 'Bay' }] }],
  };
  const companion = join(root, 'examples/harbor/template.json');
  for (const folder of ['harbor', 'unlisted']) mkdirSync(join(root, 'examples', folder));
  writeFileSync(companion, JSON.stringify(extra));
  writeFileSync(join(root, 'examples/unlisted/template.json'), JSON.stringify({ ...extra, title: 'Excluded itinerary' }));
  await buildClient(root);
  const plain = snapshot(dist);
  assert.doesNotMatch(JSON.stringify(plain), /Fictional studio|Water garden|Excluded itinerary/);
  await buildClient(root, { withExample: true });
  assert.match(snapshot(dist)['example.js'], /Fictional studio/);
  assert.doesNotMatch(snapshot(dist)['example.js'], /Excluded itinerary/);
  writeFileSync(companion, JSON.stringify(extra).replace('"name":', '"name":"Hidden","name":'));
  await assert.rejects(buildClient(root, { withExample: true }));
  writeFileSync(companion, JSON.stringify({ ...extra, private: 'hidden' }));
  await assert.rejects(buildClient(root, { withExample: true }));
  await buildClient(root);
  assert.deepEqual(snapshot(dist), plain);
});

test('escaped private labels in a listed example are rejected before replacing the existing build', async t => {
  const { root, example, dist, putExample } = workspace(t);
  putExample(sample);
  await buildClient(root, { withExample: true });
  const before = snapshot(dist);
  const label = ['Record locator', 'DEMO'].join(': ');
  const escaped = JSON.stringify({ ...sample, title: label }).replace('Record', '\\u0052ecord');
  assert.equal(JSON.parse(escaped).title, label);
  writeFileSync(example, escaped);
  await assert.rejects(buildClient(root, { withExample: true }), /Private data/);
  assert.deepEqual(snapshot(dist), before);
});
