import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../scripts/privacy.mjs', import.meta.url));
function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'planner-audit-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd, stdio: 'pipe' });
  git('init', '-q');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', ['fixture', 'users.noreply.github.com'].join('@'));
  git('config', 'commit.gpgsign', 'false');
  const write = (name, value) => writeFileSync(join(cwd, name), value);
  write('notes.md', 'Review the booking process.');
  git('add', 'notes.md');
  git('commit', '-qm', 'Baseline');
  mkdirSync(join(cwd, 'package'));
  const scan = (...args) => spawnSync(process.execPath, [script, 'package', ...args], { cwd, encoding: 'utf8' });
  return { cwd, git, write, scan };
}

test('clean files, ordinary prose and an empty package pass', t => {
  const { scan } = fixture(t);
  const result = scan();
  assert.equal(result.status, 0, result.stderr);
});

for (const [category, value] of [
  ['email', ['synthetic', 'example.invalid'].join('@')],
  ['booking', JSON.stringify({ ['booking' + 'Reference']: 'FIX7Q9' })],
  ['booking', ['Reservation number', 'ABC1234'].join(': ')],
]) {
  test(`${category} is caught independently in files, staging, deleted history and output`, t => {
    const { git, write, scan } = fixture(t);
    function blocked(scope) {
      const { status, stdout, stderr } = scan();
      assert.equal(status, 1);
      assert.match(stderr, new RegExp(scope + '.*' + category));
      assert.doesNotMatch(stdout + stderr, /synthetic|FIX7Q9|ABC1234/);
    }
    write('package/page.html', value);
    blocked('package');
    write('package/page.html', 'clean');
    write('notes.md', value);
    blocked('tracked');
    git('add', 'notes.md');
    write('notes.md', 'clean');
    blocked('index');
    git('commit', '-qm', 'Add sample');
    git('commit', '-qam', 'Remove sample');
    blocked('history');
  });
}

test('checks filenames, private paths, credentials, links and commit messages without echoing them', t => {
  const { cwd, git, write, scan } = fixture(t);
  write('package/receipt.pdf', 'fixture');
  write('package/page.js', ['apiKey', '"hidden-value"'].join(' = '));
  write('package/notes.txt', ['', 'Users', 'hidden-name', 'file'].join('/'));
  symlinkSync('../notes.md', join(cwd, 'package/link'));
  git('commit', '--allow-empty', '-qm', ['PNR', 'ABC1234'].join(': '));
  const { status, stdout, stderr } = scan();
  assert.equal(status, 1);
  for (const rule of ['excluded', 'credential', 'private path', 'link', 'history.*booking']) {
    assert.match(stderr, new RegExp(rule));
  }
  assert.doesNotMatch(stdout + stderr, /hidden-|ABC1234|receipt\.pdf/);
});

test('release checks refuse non-relay Git identities without printing addresses', t => {
  const { scan, git } = fixture(t);
  assert.equal(scan('--metadata').status, 0);
  const address = ['synthetic', 'example.invalid'].join('@');
  git('commit', '--allow-empty', '--author', 'Fixture <' + address + '>', '-qm', 'First change');
  git('config', 'user.email', address);
  git('commit', '--allow-empty', '-qm', 'Second change');
  for (const args of [[], ['--metadata']]) {
    const { stdout, stderr, status } = scan(...args);
    assert.equal(status, args.length ? 1 : 0);
    assert.match(stderr, /2 commits.*identity review/);
    assert.doesNotMatch(stdout + stderr, /synthetic|example\.invalid/);
  }
});

test('the publication gate rejects a private input even in an otherwise clean package', t => {
  const { scan, write } = fixture(t);
  write('package/.env', 'fictional');
  const result = scan('--metadata');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /package: excluded file/);
  assert.doesNotMatch(result.stderr, /fictional/);
});
