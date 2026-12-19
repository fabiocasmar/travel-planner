import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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
  git('config', 'tag.gpgsign', 'false');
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

test('only reviewed screenshots at their exact documentation paths pass the source check', t => {
  const { cwd, git, write, scan } = fixture(t);
  const base = 'docs/screenshots';
  for (const path of [base, 'package/' + base]) mkdirSync(join(cwd, path), { recursive: true });
  for (const name of ['start.png', 'day-plan.png']) {
    const path = base + '/' + name;
    const image = readFileSync(new URL('../' + path, import.meta.url));
    write(path, image);
    git('add', path);
    git('commit', '-qm', 'Reviewed documentation image');
    assert.equal(scan().status, 0);
    const altered = Buffer.from(image);
    altered[altered.length - 1] ^= 1;
    write(path, altered);
    assert.match(scan().stderr, /tracked: unapproved screenshot/);
    write(path, 'Plain text replacement');
    assert.match(scan().stderr, /tracked: unapproved screenshot/);
    write(path, image);
    write('package/' + path, image);
    assert.match(scan().stderr, /package: binary file/);
    rmSync(join(cwd, 'package', path));
  }

  const approved = base + '/start.png';
  const image = readFileSync(join(cwd, approved));
  write('copy.png', image);
  git('add', 'copy.png');
  assert.match(scan().stderr, /index: binary file/);
  git('rm', '-qf', 'copy.png');
  write(approved, Buffer.concat([image, Buffer.from('extra bytes')]));
  git('add', approved);
  write(approved, image);
  assert.match(scan().stderr, /index: unapproved screenshot/);
  git('commit', '-qm', 'Changed the image');
  git('commit', '-qam', 'Restore the image');
  assert.match(scan().stderr, /history .*: unapproved screenshot/);
});

test('metadata review includes removed content, annotated tags and branch names without printing values', t => {
  const { git, scan } = fixture(t);
  const email = ['placeholder', 'example.invalid'].join('@');
  const hint = ['ghp', 'a'.repeat(33)].join('_');
  git('config', 'user.email', email);
  git('tag', '-a', 'sample', '-m', 'Tag contains ' + hint);
  git('branch', email);
  git('config', 'user.email', ['fixture', 'users.noreply.github.com'].join('@'));
  const { status, stdout, stderr } = scan('--metadata');
  assert.equal(status, 1);
  assert.match(stderr, /tag.*credential/);
  assert.match(stderr, /ref.*email/);
  assert.match(stderr, /tag.*identity/);
  for (const value of [email, hint]) assert.ok(!(stdout + stderr).includes(value));
});

test('direct tree and blob refs cannot hide removed generated files', t => {
  const { git, scan, write } = fixture(t);
  const value = ['accessToken', '"concealed"'].join(' = ');
  write('notes.md', value);
  git('add', 'notes.md');
  const tree = git('write-tree').toString().trim();
  const blob = git('rev-parse', ':notes.md').toString().trim();
  git('restore', '--staged', '--worktree', 'notes.md');
  for (const object of [tree, blob]) {
    git('update-ref', 'refs/snapshots/latest', object);
    const { status, stderr } = scan();
    assert.equal(status, 1);
    assert.match(stderr, /ref.*credential/);
    assert.doesNotMatch(stderr, /concealed/);
  }
});

for (const mode of ['replacement', 'graft', 'custom graft']) test('original commits remain auditable with a local ' + mode, t => {
  const { cwd, git, write } = fixture(t);
  const base = git('rev-parse', 'HEAD').toString().trim();
  const author = ['synthetic-author', 'example.invalid'].join('@');
  const marker = ['accessToken', '"historical-marker"'].join(' = ');
  write('notes.md', marker);
  git('commit', '-qam', 'Fictional revision', '--author', 'Other <' + author + '>');
  const original = git('rev-parse', 'HEAD').toString().trim();
  write('notes.md', 'Clean');
  git('commit', '-qam', 'Cleaned copy');
  const env = { ...process.env };
  if (mode === 'replacement') git('replace', original, base);
  else {
    const file = mode === 'graft' ? '.git/info/grafts' : '.git/fixture-grafts';
    write(file, git('rev-parse', 'HEAD'));
    if (mode === 'custom graft') env.GIT_GRAFT_FILE = join(cwd, file);
  }
  for (const args of [[], ['--metadata']]) {
    const { status, stdout, stderr } = spawnSync(process.execPath, [script, ...args], { cwd, env, encoding: 'utf8' });
    assert.equal(status, 1);
    assert.match(stderr, mode === 'replacement' ? /replacement/i : /graft/i);
    assert.match(stderr, /history .*credential/);
    assert.match(stderr, /1 commits.*identity review/);
    for (const text of [author, 'historical-marker', cwd]) assert.ok(!(stdout + stderr).includes(text));
  }
});

test('object store overrides block a private audit even when pointing at the normal object store', t => {
  const { cwd } = fixture(t);
  for (const key of ['GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES']) {
    const env = { ...process.env, [key]: join(cwd, '.git', 'objects') };
    const result = spawnSync(process.execPath, [script], { cwd, env, encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /object directory/i);
    assert.ok(!(result.stdout + result.stderr).includes(cwd));
  }
});

test('signature display cannot contaminate the Git metadata and message inputs', t => {
  const { cwd, git, scan } = fixture(t);
  // A synthetic signature gives Git a reason to call its verifier without
  // loading a maintainer key or changing a personal configuration file.
  const base = git('cat-file', 'commit', 'HEAD').toString();
  const sample = base.replace('\n\n', '\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n ZmFrZQ==\n -----END PGP SIGNATURE-----\n\n');
  const commit = execFileSync('git', ['hash-object', '-w', '-t', 'commit', '--stdin'],
    { cwd, stdio: 'pipe', input: sample }).toString().trim();
  git('update-ref', 'HEAD', commit);
  const verifier = join(cwd, '.git', 'test-verifier');
  const invoked = join(cwd, '.git', 'checked-signature');
  writeFileSync(verifier, '#!/bin/sh\n' +
    'echo called >.git/checked-signature\n' +
    'echo "Fixture diagnostic" >&2\nexit 1\n');
  chmodSync(verifier, 0o700);
  git('config', 'gpg.program', verifier);
  git('config', 'log.showSignature', 'false');
  const baseline = scan('--metadata');
  assert.equal(baseline.status, 0);
  git('config', 'log.showSignature', 'true');
  git('log', '-1');
  assert.equal(existsSync(invoked), true);
  rmSync(invoked);
  const result = scan('--metadata');
  assert.equal(existsSync(invoked), false);
  assert.equal(result.status, baseline.status, result.stderr);
  assert.equal(result.stderr, baseline.stderr);
  assert.equal(result.stdout, baseline.stdout);
});

test('the generated demo output is excluded from tracked files and historical snapshots', t => {
  const { cwd, git, write, scan } = fixture(t);
  mkdirSync(join(cwd, 'dist-demo'));
  write('dist-demo/index.html', 'Demo output');
  git('add', 'dist-demo/index.html');
  assert.match(scan().stderr, /index: excluded file/);
  git('commit', '-qm', 'Generated output fixture');
  git('rm', '-q', 'dist-demo/index.html');
  git('commit', '-qm', 'Remove generated file');
  assert.match(scan().stderr, /history .*: excluded file/);
});

test('a browser locator in a different file version never exempts current or archived references', t => {
  const { cwd, git, write, scan } = fixture(t);
  const path = 'cloud/tests/workspace.test.mjs';
  mkdirSync(join(cwd, 'cloud/tests'), { recursive: true });
  const statement = ['const confirmation', "page.getByRole('dialog', { name: 'Delete trip?', exact: true });"].join(' = ');
  write(path, statement + '\n');
  git('add', path);
  git('commit', '-qm', 'Synthetic browser test');
  const current = scan();
  assert.equal(current.status, 1);
  for (const scope of ['index', 'tracked', 'history .*']) assert.match(current.stderr, new RegExp(scope + ': booking'));
  write(path, '// ' + ['Reservation number', 'ABC1234'].join(': '));
  git('commit', '-qam', 'Add a synthetic marker');
  write(path, '// no markers');
  git('commit', '-qam', 'Remove the marker');
  const archived = scan();
  assert.equal(archived.status, 1);
  assert.equal(archived.stderr.match(/history .*: booking/g)?.length, 2);
  assert.doesNotMatch(archived.stderr, /ABC1234|getByRole/);
});

test('a similar comment never exempts other offline reader versions from booking checks', t => {
  const { cwd, git, write, scan } = fixture(t);
  const path = 'cloud/sync/offline.mjs';
  mkdirSync(join(cwd, 'cloud/sync'), { recursive: true });
  const comment = ['// even at the same revision to drop reservation', 'derived lock flags.'].join('-');
  write(path, comment + '\n');
  git('add', path);
  git('commit', '-qm', 'Synthetic reader');
  write(path, '// current');
  git('commit', '-qam', 'Update reader');
  const result = scan();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /history .*: booking/);
  assert.doesNotMatch(result.stderr, /derived lock/);
});

// Build raw objects to keep the stored byte sequences independent of the
// machine locale. The email is synthetic and uses the required relay.
function rawCommit({ cwd, git }, body, headers = [], author = Buffer.from('Fixture')) {
  const source = name => git('rev-parse', name).toString().trim();
  const identity = Buffer.from(' <' + ['fixture', 'users.noreply.github.com'].join('@') + '> 1700000000 +0000');
  const data = Buffer.concat([
    Buffer.from('tree ' + source('HEAD^{tree}') + '\nparent ' + source('HEAD') + '\nauthor '),
    author, identity, Buffer.from('\ncommitter Fixture'), identity,
    Buffer.from([...headers, '', ''].map(line => '\n' + line).join('')),
    body,
  ]);
  const commit = execFileSync('git', ['hash-object', '-t', 'commit', '--literally', '-w', '--stdin'],
    { cwd, input: data, stdio: 'pipe' }).toString().trim();
  git('update-ref', 'HEAD', commit);
  return commit.slice(0, 8);
}

test('declared legacy commit messages and names pass without changing the source or metadata review', t => {
  const repo = fixture(t);
  const name = Buffer.from('Café', 'latin1');
  rawCommit(repo, Buffer.from('Plain message'), ['encoding ISO-8859-1'], name);
  rawCommit(repo, Buffer.from('Café\n', 'latin1'), ['encoding ISO-8859-1']);
  rawCommit(repo, Buffer.from('Clean \x96 note', 'latin1'), ['encoding Windows-1252']);
  rawCommit(repo, Buffer.from('Ordinary UTF-8 · Café'), ['encoding UTF-8']);
  const head = repo.git('rev-parse', 'HEAD');
  for (const args of [[], ['--metadata']]) {
    const result = repo.scan(...args);
    assert.equal(result.status, 0);
    assert.equal(result.stderr.length, 0);
    assert.deepEqual(repo.git('rev-parse', 'HEAD'), head);
  }
});

test('legacy message decoding finds a credential separated by nonbreaking spaces without printing the text', t => {
  const repo = fixture(t);
  const marker = 'synthetic-legacy-value';
  const body = ['Café\npass', 'word\u00a0=\u00a0"', marker, '"'].join('');
  const id = rawCommit(repo, Buffer.from(body, 'latin1'), ['encoding ISO-8859-1']);
  repo.git('commit', '--allow-empty', '-qm', 'Later revision');
  for (const args of [[], ['--metadata']]) {
    const { status, stdout, stderr } = repo.scan(...args);
    assert.equal(status, 1);
    assert.ok(stderr.includes('history ' + id + ': credential'));
    assert.ok(!stderr.includes('binary file'));
    assert.ok(![marker, 'Café', 'pass' + 'word'].some(text => (stdout + stderr).includes(text)));
  }
});

test('undecodable, unsupported and ambiguous commit messages fail privately with their own scope', t => {
  const repo = fixture(t);
  const malformed = Buffer.from([0xC3, 0x28]);
  const text = Buffer.from('Private example sentence');
  const cases = [
    [malformed, [], 'binary file'],
    [malformed, ['encoding UTF-8'], 'binary file'],
    [Buffer.from('Café'), ['encoding US-ASCII'], 'binary file'],
    [text, ['encoding unrecognized-charset'], 'unsupported commit encoding'],
    [text, ['encoding ISO-8859-1', 'encoding UTF-8'], 'ambiguous commit encoding'],
    [text, ['encoding UTF-8', 'encoding UTF-8'], 'ambiguous commit encoding'],
    [text, ['encoding UTF-8\n continuation'], 'ambiguous commit encoding'],
    [text, ['encoding UTF-16LE'], 'unsupported commit encoding'],
    [Buffer.from([0x81]), ['encoding Shift_JIS'], 'binary file'],
    [Buffer.from('broken\0message'), ['encoding ISO-8859-1'], 'binary file'],
  ];
  const expected = cases.map(([body, fields, category]) => 'history ' + rawCommit(repo, body, fields) + ': ' + category);
  const result = repo.scan('--metadata');
  assert.equal(result.status, 1);
  for (const finding of expected) assert.ok(result.stderr.includes(finding), finding);
  for (const item of ['unrecognized-charset', 'Private example sentence', 'continuation', 'broken']) {
    assert.ok(!(result.stdout + result.stderr).includes(item));
  }
});

test('a Latin-1 commit keeps the embedded signed tag in UTF-8 and ignores its internal encoding text', t => {
  const repo = fixture(t);
  const target = repo.git('rev-parse', 'HEAD').toString().trim();
  const relay = ['fixture', 'users.noreply.github.com'].join('@');
  const tag = ['object ' + target, 'type commit', 'tag archived', 'tagger Fixture <' + relay + '> 1700000000 +0000',
    '', 'encoding UTF-8', ['pass', 'word\u00a0=\u00a0"synthetic-tag-value"'].join(''),
    '-----BEGIN SSH SIGNATURE-----', 'ZmFrZQ==', '-----END SSH SIGNATURE-----'];
  rawCommit(repo, Buffer.from('Café', 'latin1'), ['encoding ISO-8859-1', 'mergetag ' + tag.join('\n ')]);
  const result = repo.scan('--metadata');
  assert.equal(result.status, 1);
  assert.ok(result.stderr.includes('tag: credential'));
  assert.ok(!result.stderr.includes('ambiguous commit encoding'));
  assert.ok(!(result.stdout + result.stderr).includes('synthetic-tag-value'));
});

test('a legacy declaration cannot hide a sensitive pattern also readable as UTF-8', t => {
  const repo = fixture(t);
  const body = Buffer.from(['pass', 'word\u00a0=\u00a0"synthetic-dual-value"'].join(''));
  const id = rawCommit(repo, body, ['encoding ISO-8859-1']);
  const result = repo.scan('--metadata');
  assert.equal(result.status, 1);
  assert.ok(result.stderr.includes('history ' + id + ': credential'));
  assert.ok(!(result.stdout + result.stderr).includes('synthetic-dual-value'));
});

test('the author decision applies only to the nine immutable historical merges', async () => {
  const { reviewedMergeAuthor } = await import('../scripts/audit-git.mjs');
  const first = '72fd920d544c0bc72fcbbf0e93e1ee7368b6fdee';
  assert.equal(reviewedMergeAuthor(first), true);
  assert.equal(reviewedMergeAuthor(first.slice(0, 7)), false);
  assert.equal(reviewedMergeAuthor(first.slice(0, -1) + '0'), false);
  assert.equal(reviewedMergeAuthor('a5788d8fc64f39bd328112b72ad261853f1d8c1c'), false);
});
