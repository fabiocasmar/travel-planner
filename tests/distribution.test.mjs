import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { buildClient, buildDemo } from '../scripts/build.mjs';
import { auditDemo, auditDistribution, inspectDistribution, inventory } from '../scripts/distribution.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
function temporary(t) {
  const directory = mkdtempSync(join(tmpdir(), 'planner-candidate-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

for (const withExample of [false, true]) {
  test('the staged client matches a fresh, read-only build and has a deterministic identity · ' + withExample, async t => {
    const directory = temporary(t);
    const staged = await buildClient(root, { withExample, write: false });
    if (withExample && !existsSync(join(root, 'examples/new-york/template.json'))) {
      await assert.rejects(inspectDistribution(root, directory, true));
      return;
    }
    for (const [file, value] of [...staged].reverse()) writeFileSync(join(directory, file), value);
    const result = await inspectDistribution(root, directory, withExample);
    assert.deepEqual(result.files.map(file => file.name), [...staged.keys()].sort());
    for (const file of result.files) assert.equal(file.sha256, sha(staged.get(file.name)));
    assert.equal(result.sha256, sha(JSON.stringify(result.files)));
    assert.deepEqual(await inspectDistribution(root, directory, withExample), result);
    assert.equal(result.files.length, withExample ? 7 : 6);
    const sensitive = ['fake', 'example.invalid'].join('@');
    for (const [file, value] of [['app.js', 'changed'], ['LICENSE', 'short notice'], ['index.html', sensitive]]) {
      writeFileSync(join(directory, file), value);
      await assert.rejects(inspectDistribution(root, directory, withExample), error => !error.message.includes(sensitive));
      assert.equal(readFileSync(join(directory, file), 'utf8'), value);
      writeFileSync(join(directory, file), staged.get(file));
    }
    const extra = join(directory, '.git');
    mkdirSync(extra);
    await assert.rejects(inspectDistribution(root, directory, withExample));
    rmSync(extra, { recursive: true });
    const license = join(directory, 'LICENSE');
    rmSync(license);
    await assert.rejects(inspectDistribution(root, directory, withExample));
    symlinkSync(join(root, 'LICENSE'), license);
    await assert.rejects(inspectDistribution(root, directory, withExample));
  });
}

test('dependency licenses cover both lockfiles, include the reviewed exception and detect drift', t => {
  const report = inventory(root);
  assert.equal(report, readFileSync(join(root, 'docs/dependencies.md'), 'utf8'));
  assert.match(report, /limiter.*1\.1\.5.*MIT/);
  for (const dependency of ['esbuild', 'ical.js', 'playwright-core', 'firebase-admin', 'jose']) {
    assert.ok(report.includes(dependency));
  }
  const directory = temporary(t);
  mkdirSync(join(directory, 'cloud'));
  for (const name of ['package-lock.json', 'cloud/package-lock.json', 'LICENSE']) cpSync(join(root, name), join(directory, name));
  const name = join(directory, 'cloud/package-lock.json');
  const text = readFileSync(name, 'utf8');
  for (const [dependency, key, value] of [
    ['limiter', 'version', '1.1.6'], ['limiter', 'integrity', 'sha512-' + 'A'.repeat(86) + '=='],
    ['limiter', 'license', null], ['jose', 'license', undefined], ['jose', 'license', null],
    ['jose', 'license', 'unreviewed'], ['jose', 'resolved', 'file:local'],
  ]) {
    const lock = JSON.parse(text);
    const item = lock.packages['node_modules/' + dependency];
    if (key === 'version') item.resolved = item.resolved.replace(item.version, value);
    item[key] = value;
    writeFileSync(name, JSON.stringify(lock));
    assert.throws(() => inventory(directory));
  }
  writeFileSync(name, text);
  writeFileSync(join(directory, 'LICENSE'), 'MIT License');
  assert.throws(() => inventory(directory));
});

function copyDistributionInputs(source, destination) {
  // The no-example suite runs in a nested copy without its own index.
  // Use the top-level tracked names, but read the copy being tested.
  const inputs = ['LICENSE', 'src', 'scripts', 'cloud/package-lock.json', 'package-lock.json', 'docs/dependencies.md'];
  const names = execFileSync('git', ['ls-files', '--full-name', '-z', '--', ...inputs.map(path => ':(top)' + path)],
    { cwd: source, encoding: 'utf8' }).split('\0').filter(Boolean);
  assert.ok(names.includes('LICENSE') && names.some(path => path.startsWith('src/')));
  for (const path of names) {
    const from = join(source, path), to = join(destination, path);
    assert.ok(lstatSync(from).isFile() && realpathSync(from) === join(realpathSync(source), path));
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(from, to);
  }
}

test('the audit fixture excludes ignored and untracked inputs even in a no-example copy', t => {
  const source = temporary(t);
  const copy = join(source, '.product-check-test');
  const git = (...args) => execFileSync('git', args, { cwd: source, stdio: 'pipe' });
  git('init', '-q');
  writeFileSync(join(source, '.gitignore'), '*.log\n');
  for (const dir of [source, copy]) {
    for (const path of ['src/ui', 'cloud', 'docs']) mkdirSync(join(dir, path), { recursive: true });
    for (const path of ['LICENSE', 'cloud/package-lock.json', 'package-lock.json', 'docs/dependencies.md', 'src/ui/my file.mjs']) {
      writeFileSync(join(dir, path), dir === source ? 'primary' : 'copy');
    }
  }
  git('add', '-f', 'LICENSE', 'src', 'cloud', 'docs', 'package-lock.json');
  for (const dir of [source, copy]) {
    writeFileSync(join(dir, 'src/ui/debug.log'), 'ignored');
    writeFileSync(join(dir, 'src/untracked.mjs'), 'untracked');
    const dest = temporary(t);
    copyDistributionInputs(dir, dest);
    assert.equal(existsSync(join(dest, 'src/ui/debug.log')), false);
    assert.equal(existsSync(join(dest, 'src/untracked.mjs')), false);
    assert.equal(readFileSync(join(dest, 'src/ui/my file.mjs'), 'utf8'), dir === source ? 'primary' : 'copy');
  }
});

async function stagedPackage(t) {
  const cwd = temporary(t);
  const git = (...args) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim();
  const put = (path, text) => writeFileSync(join(cwd, path), text);
  git('init', '-q');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', ['fixture', 'users.noreply.github.com'].join('@'));
  git('config', 'commit.gpgsign', 'false');
  git('config', 'tag.gpgsign', 'false');
  copyDistributionInputs(root, cwd);
  put('.gitignore', 'dist/\ndist-demo/\n');
  put('.nvmrc', process.versions.node);
  git('add', '.');
  git('commit', '-qm', 'Baseline');
  git('tag', '-a', 'reviewed', '-m', 'Fictional package');
  await buildClient(cwd);
  const privateEmail = ['other', 'example.invalid'].join('@');
  const audit = (...args) => {
    const result = spawnSync(process.execPath, [join(root, 'scripts/privacy.mjs'), '--distribution', ...args],
      { cwd, encoding: 'utf8' });
    assert.ok(!((result.stdout + result.stderr).includes(privateEmail)));
    return result;
  };
  return { cwd, git, put, audit, privateEmail };
}

for (const name of [
  'scripts/build.mjs', 'scripts/distribution.mjs', 'scripts/audit-git.mjs',
  'scripts/privacy.mjs', 'scripts/privacy-rules.mjs', 'src/domain/template.mjs', 'src/domain/validation.mjs',
  '.nvmrc', 'LICENSE', 'package-lock.json', 'cloud/package-lock.json', 'docs/dependencies.md',
  'src/ui/landscape.svg', 'src/app.mjs', 'src/integrations/browser-uuid.mjs', 'src/ui/calendar.mjs',
]) {
  test('source binding rejects an ignored replacement for ' + name, async t => {
    const { cwd, git, put, audit } = await stagedPackage(t);
    if (name === 'src/ui/calendar.mjs') put('src/app.mjs', "void import('./ui/calendar.mjs');\n");
    put('.gitignore', 'dist/\n' + name + '\n');
    git('rm', '--cached', '--', name);
    git('commit', '-qam', 'Leave a required input outside the revision');
    await buildClient(cwd);
    assert.equal(git('status', '--porcelain', '--untracked-files=all'), '');
    assert.ok(existsSync(join(cwd, name)));
    const revision = git('rev-parse', 'HEAD');
    await assert.rejects(auditDistribution(cwd, false, revision));
    if (name === 'src/ui/landscape.svg' || name === 'scripts/build.mjs') {
      const result = audit();
      assert.equal(result.status, 2);
      assert.match(result.stderr, /Privacy review incomplete/);
      assert.doesNotMatch(result.stdout, /"revision"|"sha256"/);
    }
  });
}

test('a tool outside the staged checkout must match the committed builder bytes', async t => {
  const { cwd, put, git, audit } = await stagedPackage(t);
  const name = 'scripts/build.mjs';
  put(name, readFileSync(join(cwd, name), 'utf8') + '\n// Different build reviewed by this checkout.\n');
  git('commit', '-qam', 'Commit a different builder');
  assert.equal(git('status', '--porcelain'), '');
  await assert.rejects(auditDistribution(cwd, false));
  const result = audit();
  assert.equal(result.status, 2);
  assert.doesNotMatch(result.stdout, /"revision"|"sha256"/);
});

test('source binding ignores unrelated files and ambient compiler or package settings', async t => {
  const { cwd, git, put } = await stagedPackage(t);
  put('.gitignore', 'dist/\n*.log\nsrc/extra.mjs\nsrc/tsconfig.json\nsrc/package.json\n');
  git('commit', '-qam', 'Ignore unrelated local inputs');
  const baseline = await auditDistribution(cwd, false);
  put('src/extra.mjs', 'throw new Error();');
  put('src/ui/notes.log', 'local');
  assert.deepEqual(await auditDistribution(cwd, false), baseline);
  put('src/package.json', JSON.stringify({ browser: { './ui/trips.mjs': './ui/site.mjs' } }));
  await buildClient(cwd);
  assert.deepEqual(await auditDistribution(cwd, false), baseline);
  put('src/tsconfig.json', '{');
  await buildClient(cwd);
  assert.deepEqual(await auditDistribution(cwd, false), baseline);
});

test('catalog inputs must be tracked even when each digest matches the approved example', async t => {
  const { cwd, git, put } = await stagedPackage(t);
  const paths = ['new-york', 'harbor', 'highlands'].map(name => 'examples/' + name + '/template.json');
  if (!existsSync(join(root, paths[0]))) {
    await assert.rejects(auditDistribution(cwd, true));
    return;
  }
  for (const path of paths) {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    copyFileSync(join(root, path), join(cwd, path));
  }
  put('.gitignore', 'dist/\nexamples/\n');
  git('commit', '-qam', 'Keep local examples outside the source revision');
  await buildClient(cwd, { withExample: true });
  for (const path of paths) {
    await assert.rejects(auditDistribution(cwd, true));
    git('add', '-f', path);
    git('commit', '-qm', 'Include a reviewed example in the source revision');
  }
  const report = await auditDistribution(cwd, true);
  assert.equal(report.exampleSha256, sha(readFileSync(join(cwd, paths[0]))));
  assert.deepEqual(report.examples, paths.map(path => ({ path, sha256: sha(readFileSync(join(cwd, path))) })));
  assert.equal(report.revision, git('rev-parse', 'HEAD'));
});

test('the CLI binds the exact private package to source and tools separately from publishing Git history', async t => {
  const { cwd, git, put, audit, privateEmail } = await stagedPackage(t);
  const first = audit('--metadata');
  assert.equal(first.status, 0, first.stderr);
  assert.equal(first.stderr, '');
  const report = JSON.parse(first.stdout.trim().split('\n').at(-1));
  assert.equal(report.revision, git('rev-parse', 'HEAD'));
  assert.equal(report.node, process.versions.node);
  assert.equal(report.esbuild, JSON.parse(readFileSync(join(cwd, 'package-lock.json'))).packages['node_modules/esbuild'].version);
  assert.equal(report.exampleSha256, null);
  assert.equal(report.publicationApproved, false);
  assert.deepEqual(report.identityAdvisories, { commits: 0, tags: 0 });
  for (const name of ['Git history', 'Credentials', 'Issue and PR text', 'Actions logs']) {
    assert.ok(report.exclusions.includes(name), name);
  }
  const guide = readFileSync(join(root, 'docs/privacy.md'), 'utf8');
  const section = guide.split('### Distribution exclusions')[1].split('### ')[0];
  assert.deepEqual(report.exclusions, [...section.matchAll(/^- (.+)$/gm)].map(match => match[1]));
  await buildDemo(cwd);
  const sandbox = audit('--demo');
  assert.equal(sandbox.status, 0, sandbox.stderr);
  const identity = JSON.parse(sandbox.stdout.trim().split('\n').at(-1));
  assert.equal(identity.revision, report.revision);
  assert.equal(identity.scope, 'Isolated demo only');
  assert.equal(identity.publicationApproved, false);
  assert.notEqual(identity.sha256, report.sha256);
  assert.deepEqual(identity.examples, []);
  assert.deepEqual(identity.exclusions, report.exclusions);
  assert.deepEqual(identity.identityAdvisories, report.identityAdvisories);
  assert.notEqual(audit('--with-example', '--demo').status, 0);
  put('dist-demo/.DS_Store', 'private-fixture');
  const extra = audit('--demo');
  assert.notEqual(extra.status, 0);
  assert.match(extra.stderr, /hidden.*\.DS_Store/);
  assert.match(extra.stderr, /npm run build:demo/);
  assert.doesNotMatch(extra.stderr, /private-fixture|Error:|planner-candidate-/);
  assert.equal(readFileSync(join(cwd, 'dist-demo/.DS_Store'), 'utf8'), 'private-fixture');
  rmSync(join(cwd, 'dist-demo/.DS_Store'));
  put('dist-demo/app.js', 'Unverified');
  assert.notEqual(audit('--demo').status, 0);
  git('commit', '-qm', 'Historical author', '--allow-empty', '--author', 'Other <' + privateEmail + '>');
  assert.equal(audit('--metadata').status, 1);
  const advisory = audit();
  assert.equal(advisory.status, 0);
  assert.match(advisory.stderr, /identity review/);
  const records = result => JSON.parse(result.stdout.trim().split('\n').at(-1));
  assert.deepEqual(records(advisory).identityAdvisories, { commits: 1, tags: 0 });
  git('config', 'user.email', privateEmail);
  git('tag', '-a', 'older', '-m', 'Earlier version');
  git('config', 'user.email', ['fixture', 'users.noreply.github.com'].join('@'));
  assert.deepEqual(records(audit()).identityAdvisories, { commits: 1, tags: 1 });
  assert.notEqual(audit('--unknown').status, 0);
  assert.notEqual(audit('--with-example').status, 0);
  put('src/ui/styles.css', 'body { background: white }');
  await buildClient(cwd);
  assert.notEqual(audit().status, 0);
  for (const flag of ['assume-unchanged', 'skip-worktree']) {
    git('update-index', '--' + flag, 'src/ui/styles.css');
    assert.equal(git('status', '--porcelain'), '');
    assert.notEqual(audit().status, 0);
    git('update-index', '--no-' + flag, 'src/ui/styles.css');
  }
  git('restore', 'src/ui/styles.css');
  await buildClient(cwd);
  put('docs/dependencies.md', 'Out of date');
  git('commit', '-qam', 'Outdated report');
  assert.notEqual(audit().status, 0);
  git('restore', '--source=HEAD^', 'docs/dependencies.md');
  put('.nvmrc', '1.2.3');
  git('commit', '-qam', 'Wrong tool version');
  assert.notEqual(audit().status, 0);
});

test('a harmless Git replacement or graft still blocks a distribution report and standalone source binding', async t => {
  const { cwd, git, put, audit } = await stagedPackage(t);
  git('commit', '--allow-empty', '-qm', 'Same package');
  git('replace', 'HEAD', 'HEAD^');
  for (const mode of ['replacement', 'graft']) {
    if (mode === 'graft') {
      git('replace', '-d', 'HEAD');
      put('.git/info/grafts', git('rev-parse', 'HEAD') + '\n');
    }
    const result = audit();
    assert.equal(result.status, 1);
    assert.match(result.stderr, new RegExp(mode, 'i'));
    assert.doesNotMatch(result.stdout, /"sha256"|"publicationApproved"/);
    await assert.rejects(auditDistribution(cwd, false));
  }
});

for (const kind of ['commit', 'tag', 'shared stash update']) test('the distribution CLI refuses a late ' + kind + ' after metadata review', async t => {
  const { cwd, put, git } = await stagedPackage(t);
  // Interleave a real Git update exactly after the reference walk. Both
  // checkouts still have identical source bytes and clean working trees.
  const args = kind === 'commit' ? ['commit', '-qm', 'Late revision', '--allow-empty']
    : kind === 'tag' ? ['tag', 'late'] : ['update-ref', 'refs/stash', 'HEAD'];
  put('.git/interleave.mjs', [
    "import { execFileSync } from 'node:child_process';",
    "const log = console.log;",
    "console.log = (...values) => {",
    "  log(...values);",
    "  if (String(values[0]).includes('local references')) {",
    "    execFileSync('git', " + JSON.stringify(args) + ", { stdio: 'pipe' });",
    "    console.log = log;",
    "  }",
    "};",
  ].join('\n'));
  const before = git('for-each-ref');
  const result = spawnSync(process.execPath, [
    '--import', join(cwd, '.git/interleave.mjs'), join(root, 'scripts/privacy.mjs'), '--distribution', '--metadata',
  ], { cwd, encoding: 'utf8' });
  assert.notEqual(git('for-each-ref'), before);
  assert.equal(git('status', '--porcelain'), '');
  assert.equal(result.status, 2);
  assert.match(result.stderr, /Privacy review incomplete/);
  assert.doesNotMatch(result.stdout, /"revision"|"sha256"/);
});

test('a previously scanned commit must still be the staged source even when the bytes match', async t => {
  const { cwd, git } = await stagedPackage(t);
  const previous = git('rev-parse', 'HEAD');
  await buildDemo(cwd);
  assert.equal((await auditDemo(cwd, previous)).revision, previous);
  git('commit', '--allow-empty', '-qm', 'Same source, different history');
  await assert.rejects(auditDistribution(cwd, false, previous));
  await assert.rejects(auditDemo(cwd, previous));
});

test('a merged signed tag remains in the privacy audit after its ref is deleted', async t => {
  const { cwd, git, audit, privateEmail } = await stagedPackage(t);
  const side = git('rev-parse', 'HEAD');
  const tree = git('rev-parse', 'HEAD^{tree}');
  const merge = text => {
    // Preserve the exact multiline mergetag layout without a signing key.
    const input = ['object ' + side, 'type commit', 'tag archived',
      'tagger Fixture <' + privateEmail + '> 1700000000 +0000', '', text,
      '-----BEGIN SSH SIGNATURE-----', 'ZmFrZQ==', '-----END SSH SIGNATURE-----'].join('\n') + '\n';
    const object = (kind, value) => execFileSync('git', ['hash-object', '-t', kind, '-w', '--stdin'],
      { cwd, input: value, stdio: 'pipe' }).toString().trim();
    git('update-ref', 'refs/tags/archived', object('tag', input));
    const stamp = 'Fixture <' + ['fixture', 'users.noreply.github.com'].join('@') + '> 1700000001 +0000';
    const commit = ['tree ' + tree, 'parent ' + git('rev-parse', 'HEAD'), 'parent ' + side,
      'author ' + stamp, 'committer ' + stamp, 'mergetag ' + input.trimEnd().replaceAll('\n', '\n '),
      '', 'Merge archived', ''].join('\n');
    git('update-ref', 'HEAD', object('commit', commit));
  };
  git('commit', '--allow-empty', '-qm', 'Another parent');
  merge('Audit after tag deletion');
  const count = () => {
    const result = audit();
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout.trim().split('\n').at(-1)).identityAdvisories.tags;
  };
  assert.equal(count(), 1);
  git('tag', '-d', 'archived');
  assert.equal(count(), 1);
  assert.equal(audit('--metadata').status, 1);
  merge(['pass', 'word'].join('') + ' = "hidden-example"');
  git('tag', '-d', 'archived');
  const result = audit();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /tag.*credential/);
  assert.doesNotMatch(result.stdout + result.stderr, /hidden-example/);
});

test('demo source binding rejects an ignored entry even if the staged files match it', async t => {
  const { cwd, git, put } = await stagedPackage(t);
  const entry = 'src/demo/app.mjs';
  await buildDemo(cwd);
  assert.equal((await auditDemo(cwd)).revision, git('rev-parse', 'HEAD'));
  put('.gitignore', 'dist/\ndist-demo/\n' + entry + '\n');
  git('rm', '--cached', entry);
  git('commit', '-qam', 'Omit the demo entry from the revision');
  assert.equal(git('status', '--porcelain'), '');
  await buildDemo(cwd);
  await assert.rejects(auditDemo(cwd));
  const planner = await auditDistribution(cwd, false);
  assert.equal(planner.revision, git('rev-parse', 'HEAD'));
});

test('a declared Latin-1 commit passes distribution until a decoded message contains a credential', async t => {
  const { cwd, git, audit } = await stagedPackage(t);
  const append = message => execFileSync('git',
    ['-c', 'i18n.commitEncoding=ISO-8859-1', 'commit', '-q', '--allow-empty', '-F', '-'],
    { cwd, stdio: 'pipe', input: Buffer.from(message, 'latin1') });
  append('Café\n');
  const report = audit('--metadata');
  assert.equal(report.status, 0);
  assert.equal(JSON.parse(report.stdout.trim().split('\n').at(-1)).revision, git('rev-parse', 'HEAD'));
  append(['Café\npass', 'word\u00a0=\u00a0"synthetic-legacy-value"'].join(''));
  const result = audit('--metadata');
  assert.equal(result.status, 1);
  assert.ok(result.stderr.includes('history ' + git('rev-parse', 'HEAD').slice(0, 8) + ': credential'));
  assert.ok(!(result.stdout + result.stderr).includes('synthetic-legacy-value'));
  assert.ok(!result.stdout.includes('"revision"'));
});
