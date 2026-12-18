import { createHash } from 'node:crypto';
import { isUtf8 } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { privateCategories } from './privacy-rules.mjs';

const excluded = /(?:^|\/)(?:\.env(?:\..*)?|\.private|\.firebase|\.firebaserc|firebase\.json|(?:service[-_]?account|credentials).*\.json|receipts?|tickets?|backups?|exports?|logs?|dist|node_modules)(?:\/|$)|\.(?:log|pdf|csv|ics|zip|pem|key|p12|map|bundle\.js|min\.js)$/i;

// Only these visually reviewed, synthetic Chromium captures belong in source.
const screenshots = Object.freeze({
  'docs/screenshots/start.png': 'e6a843e3cf58cc48154a37c2dbb9d499b4883489cb6ca667c4ee554b89c481fa',
  'docs/screenshots/day-plan.png': '7501e473b5c4e1bbcbc21250b5040973fa2ec51f8a2f12a72f263cd062bd11da',
});

function scan(scope, name, data) {
  const issues = new Set();
  if (excluded.test(name)) issues.add('excluded file');
  if (data === null) issues.add('link or special file');
  else if (scope !== 'package' && Object.hasOwn(screenshots, name)) {
    const digest = createHash('sha256').update(data).digest('hex');
    const archived = scope.startsWith('history ') && name === 'docs/screenshots/day-plan.png'
      && digest === '53e947438460d9854a5aa41b65901e5dd8bdd6bea1fb1412c833b220457f4ec3';
    if (digest !== screenshots[name] && !archived) {
      issues.add('unapproved screenshot');
    }
  } else if (data.includes(0) || !isUtf8(data)) issues.add('binary file');
  let text = name + '\n' + (data?.toString() ?? '');
  // In this archived source file the hyphen in one comment looks like
  // a reference separator. Account for that exact sentence only. Scan
  // the rest of the file and all current copies with the normal rules.
  if (scope.startsWith('history ') && name === 'cloud/sync/offline.mjs' && data
      && createHash('sha256').update(data).digest('hex') === '79584d62dd63a10979c4903ea574986b9df56c60eaca1837466baac05f36b945') {
    text = text.replace(['// even at the same revision to drop reservation', 'derived lock flags.'].join('-'), '');
  }
  // Two archived browser tests assigned a Playwright locator to a
  // variable named confirmation. Only the reviewed declaration in
  // those exact blobs is code. Scan all other lines and current copies.
  if (scope.startsWith('history ') && name === 'cloud/tests/workspace.test.mjs' && data && [
    '65c180c38b6d106fbad20208bd35c2c2d4e4aab06e13ef6445c5b8c0d292bd63',
    'f6da338428411cf1fb9489c8ebf148bec0391a3dfbf6bb5eaac0e63a39a8b868',
  ].includes(createHash('sha256').update(data).digest('hex'))) {
    const declaration = ['const confirmation', "page.getByRole('dialog', { name: 'Delete trip?', exact: true });"];
    text = text.replace(declaration.join(' = '), '');
  }
  for (const category of privateCategories(text)) issues.add(category);
  for (const category of issues) {
    console.error(`${scope}: ${category}`);
    process.exitCode = 1;
  }
}

function git(...args) {
  return execFileSync('git', args, { stdio: 'pipe', maxBuffer: 32 * 1024 * 1024 });
}

function entries(data) {
  return data.toString().split('\0').filter(Boolean).map(line => {
    const separator = line.indexOf('\t');
    const [mode, second, third] = line.slice(0, separator).split(' ');
    // ls-files emits mode, hash, stage. ls-tree emits mode, type, hash.
    const hash = second === 'blob' ? third : second;
    return { regular: mode.startsWith('100'), hash, name: line.slice(separator + 1) };
  });
}

function auditIdentities(strict) {
  const relay = /^(?:[a-z0-9_+.-]+@users\.noreply\.github\.com|noreply@github\.com)$/i;
  // Raw identities matter even if a mailmap hides them in ordinary log views.
  const records = git('log', '--all', '-z', '--format=%ae%x00%ce').toString().split('\0');
  let count = 0;
  for (let i = 0; i + 1 < records.length; i += 2) {
    if (!relay.test(records[i]) || !relay.test(records[i + 1])) count++;
  }
  if (count) {
    console.error(`${count} commits require Git identity review before publication.`);
    if (strict) process.exitCode = 1;
  }
}

function auditGit() {
  if (git('rev-parse', '--is-shallow-repository').toString().trim() !== 'false') {
    throw new Error('Full history required');
  }
  const tracked = entries(git('ls-files', '--stage', '-z'));
  for (const { regular, hash, name } of tracked) {
    scan('index', name, regular ? git('cat-file', 'blob', hash) : null);
    scan('tracked', name, regular && lstatSync(name).isFile() ? readFileSync(name) : null);
  }

  const commits = git('rev-list', '--all').toString().trim().split('\n').filter(Boolean);
  const seen = new Set();
  for (const commit of commits) {
    const scope = 'history ' + commit.slice(0, 8);
    scan(scope, '', git('show', '-s', '--format=%B', commit));
    for (const { regular, hash, name } of entries(git('ls-tree', '-rz', commit))) {
      const key = hash + ':' + name;
      if (seen.has(key)) continue;
      seen.add(key);
      scan(scope, name, regular ? git('cat-file', 'blob', hash) : null);
    }
  }
  console.log(`Checked ${tracked.length} tracked files and index entries, ${commits.length} commits and ${seen.size} historical file versions.`);
}

function auditPackage(directory, name = '') {
  const path = join(directory, name);
  const stat = lstatSync(path);
  if (stat.isDirectory()) {
    for (const entry of readdirSync(path)) auditPackage(directory, join(name, entry));
    return;
  }
  scan('package', name, stat.isFile() ? readFileSync(path) : null);
}

try {
  auditGit();
  const args = process.argv.slice(2);
  auditIdentities(args.includes('--metadata'));
  for (const directory of args.filter(arg => arg !== '--metadata')) auditPackage(directory);
} catch {
  console.error('Privacy review incomplete. Check the full checkout, tracked files and requested package directories.');
  process.exitCode = 2;
}
