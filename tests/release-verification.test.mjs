import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

// Exercise the real verification and nested copy scripts. Only the tiny
// test suites, builds and terminal gates below run in the disposable repo.
function fixture(t, overrides = {}) {
  const root = mkdtempSync(join(tmpdir(), 'planner-outcomes-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (name, bytes) => {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), bytes);
  };
  const scripts = {
    test: 'node --test --test-concurrency=1 tests/*.test.mjs',
    'test:browser': 'node --test tests/browser/*.mjs',
    'test:example': 'node --test tests/examples/*.mjs',
    'test:without-examples': 'node scripts/test-without-examples.mjs',
    build: 'node scripts/sample.mjs build',
    privacy: 'node scripts/sample.mjs privacy',
    'check:release': 'node scripts/sample.mjs check',
    ...overrides,
  };
  put('package.json', JSON.stringify({ name: 'synthetic', version: '1.0.0', private: true, scripts }));
  put('.nvmrc', process.versions.node);
  put('examples/new-york/template.json', '{}');
  put('scripts/sample.mjs', [
    "import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';",
    "if (process.argv[2] === 'build') {",
    "  mkdirSync('dist', { recursive: true });",
    "  writeFileSync('dist/index.html', 'sample');",
    "}",
    "if (process.argv[2] === 'check') {",
    "  if (readFileSync(0, 'utf8') !== 'private-placeholder') process.exit(2);",
    "  console.log('Synthetic gate reached');",
    "}",
  ].join('\n'));
  for (const name of ['verify', 'test-without-examples', 'release-test-reporter', 'npm-command']) {
    const path = 'scripts/' + name + '.mjs';
    copyFileSync(path, join(root, path));
  }
  const pass = "import test from 'node:test';\ntest('pass', () => {});\n";
  const unit = 'tests/a.test.mjs', browser = 'tests/browser/b.mjs', example = 'tests/examples/c.mjs';
  for (const name of [unit, browser, example, 'tests/another.test.mjs']) put(name, pass);
  const git = (...args) => execFileSync('git', args, { cwd: root, stdio: 'pipe' });
  git('init', '-q');
  git('add', '.');
  const run = (strict = true, nodeOptions = '') => spawnSync(process.execPath, ['scripts/verify.mjs', ...(strict ? ['--release'] : [])], {
    cwd: root, encoding: 'utf8', input: 'private-placeholder',
    env: { PATH: process.env.PATH, HOME: root, TEMP: root, npm_config_offline: 'true', npm_config_audit: 'false', NODE_OPTIONS: nodeOptions },
  });
  return { root, put, run, pass, unit, browser, example };
}

test('a failed release check names only the relative file and counts', t => {
  const sample = fixture(t);
  sample.put(sample.unit, sample.pass + `test('hidden-case', () => {
    console.log('hidden-output');
    console.error('hidden-diagnostic');
    throw new Error('hidden-reason');
  });`);
  const result = sample.run();
  assert.equal(result.status, 1);
  const output = result.stdout + result.stderr;
  assert.match(output, /tests\/a\.test\.mjs .*1 failed/);
  assert.doesNotMatch(output, /hidden-|private-placeholder|Synthetic gate reached/);
  assert.ok(!output.includes(sample.root));
});

test('nested failures identify the file without revealing the temporary checkout', t => {
  const sample = fixture(t);
  sample.put(sample.browser, sample.pass +
    "import { existsSync } from 'node:fs'; if (!existsSync('examples')) test('hidden-name', () => { throw new Error('hidden-reason'); });");
  const result = sample.run();
  assert.equal(result.status, 1);
  const output = result.stdout + result.stderr;
  assert.match(output, /tests\/browser\/b\.mjs .*1 failed/);
  assert.match(output, /without examples/i);
  assert.doesNotMatch(output, /hidden-|private-placeholder|Synthetic gate reached|planner-outcomes-|\.product-check-/);
});

test('nested skips identify the file without revealing its annotations', t => {
  const sample = fixture(t);
  sample.put(sample.browser, sample.pass +
    "import { existsSync } from 'node:fs'; if (!existsSync('examples')) test.skip('hidden-skip');");
  const result = sample.run();
  assert.equal(result.status, 1);
  const output = result.stdout + result.stderr;
  assert.match(output, /tests\/browser\/b\.mjs .*1 skipped/);
  assert.match(output, /without examples/i);
  assert.doesNotMatch(output, /hidden-skip|private-placeholder|Synthetic gate reached/);
});

test('release verification retains runtime options and refuses conflicting test options', t => {
  const sample = fixture(t);
  sample.put(sample.unit, sample.pass +
    "test('runtime flags', () => { if (!process.env.NODE_OPTIONS.includes('--no-warnings')) throw new Error(); });");
  assert.equal(sample.run(true, '--no-warnings').status, 0);
  const bad = sample.run(true, '--no-warnings --test-reporter=spec');
  assert.equal(bad.status, 1);
  assert.doesNotMatch(bad.stdout + bad.stderr, /Synthetic gate reached|private-placeholder/);
});

test('the release CLI runs real file reports, including both suites without examples', t => {
  const { put, run, unit, pass } = fixture(t);
  const complete = run();
  assert.equal(complete.status, 0, complete.stderr);
  assert.match(complete.stdout, /Synthetic gate reached/);
  put(unit, pass + "test('optional', { skip: true }, () => {});");
  assert.equal(run(false).status, 0);
});

for (const [kind, group, source] of [
  ['static skip', 'unit', "test('ignored', { skip: true }, () => {});"],
  ['runtime skip', 'browser', "test('ignored', t => t.skip());"],
  ['todo', 'example', "test.todo('later');"],
  ['nested unit skip', 'unit', "import { existsSync } from 'node:fs'; if (!existsSync('examples')) test.skip('inside');"],
  ['nested browser todo', 'browser', "import { existsSync } from 'node:fs'; if (!existsSync('examples')) test.todo('inside');"],
  ['missing tests', 'unit', ''],
  ['early exit', 'unit', 'process.exit(0);'],
]) test('an exit-zero ' + kind + ' cannot reach the synthetic release gate', t => {
  const sample = fixture(t);
  sample.put(sample[group], source && sample.pass + source);
  const result = sample.run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /test results/i);
  assert.doesNotMatch(result.stdout + result.stderr, /Synthetic gate reached|private-placeholder/);
});

for (const [kind, command] of [
  ['missing reporter', 'node -e "process.exit(0)"'],
  ['omitted file', 'node --test tests/a.test.mjs'],
  ['filtered test', 'node --test --test-concurrency=1 --test-name-pattern=pass tests/*.test.mjs'],
]) test('the release CLI rejects an incomplete command · ' + kind, t => {
  const sample = fixture(t, { test: command });
  if (kind === 'filtered test') sample.put(sample.unit, sample.pass + "test.todo('filtered out');");
  const result = sample.run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /test results/i);
  assert.doesNotMatch(result.stdout + result.stderr, /Synthetic gate reached|private-placeholder/);
});

test('the release CLI cannot silently drop the example suite when its source is missing', t => {
  const sample = fixture(t);
  rmSync(join(sample.root, 'examples/new-york/template.json'));
  const result = sample.run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /test results/i);
  assert.doesNotMatch(result.stdout + result.stderr, /Synthetic gate reached|private-placeholder/);
});

for (const [script, args] of [['verify', ['--release']], ['verify', []], ['test-without-examples', []]]) {
  test('the Windows npm entry point starts the first suite in ' + [script, ...args].join(' '), t => {
    const { root, put } = fixture(t);
    const cli = 'npm tools/npm-cli.js';
    // Exercise argument handling through a real Node process. Stop before
    // any suite starts so this probe can never supply release evidence.
    put(cli, "console.log('Node CLI argument', JSON.stringify(process.argv.slice(2))); process.exitCode = 9;");
    const simulate = "Object.defineProperty(process, 'platform', { value: 'win32' })";
    const child = spawnSync(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(simulate),
      'scripts/' + script + '.mjs', ...args], {
      cwd: root, encoding: 'utf8',
      env: { PATH: process.env.PATH, HOME: root, TEMP: root, npm_config_offline: 'true', npm_execpath: join(root, cli) },
    });
    assert.match(child.stdout, /Node CLI argument \["test"\]/);
    assert.equal(child.status, 1);
    assert.doesNotMatch(child.stdout, /Synthetic gate reached/);
  });
}
