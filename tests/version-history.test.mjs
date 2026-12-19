import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');

test('the release index covers the current package and its installation instructions', () => {
  const { version } = JSON.parse(read('package.json'));
  const lock = JSON.parse(read('package-lock.json'));
  assert.equal(lock.version, version);
  assert.equal(lock.packages[''].version, version);
  const tags = [...read('docs/versioning.md').matchAll(/^## (v\d+\.\d+\.\d+[^\s]*)$/gm)].map(m => m[1]);
  assert.equal(tags[0], 'v' + version);
  assert.equal(tags.length, new Set(tags).size);
  assert.ok(read('RELEASE_NOTES.md').split('\n')[0].includes(version));
});

test('the initial source release maps each earlier task to a local document exactly once', () => {
  const index = read('docs/release-history.md');
  const actual = [...index.matchAll(/^\| \[([TR]\d\d)\]\(([^)]+)\) \|/gm)];
  assert.equal(actual.length, 76);
  const seen = new Set();
  for (const [, id, link] of actual) {
    assert.ok(Number(id.slice(1)) >= 1 && Number(id.slice(1)) <= 38 && !seen.has(id), id);
    seen.add(id);
    const expected = id.startsWith('T') ? '../issues/' + id + '.md' : 'validation/' + id.toLowerCase() + '.md';
    assert.equal(link, expected);
    assert.ok(read('docs/' + link).trim().length > 0, id);
  }
  assert.ok(index.includes('v1.0.0-rc.1'));
});
