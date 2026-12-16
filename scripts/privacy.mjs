import { isUtf8 } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { privateCategories } from './privacy-rules.mjs';

const excluded = /(?:^|\/)(?:\.env(?:\..*)?|\.private|\.firebase|\.firebaserc|firebase\.json|(?:service[-_]?account|credentials).*\.json|receipts?|tickets?|backups?|exports?|logs?|dist|node_modules)(?:\/|$)|\.(?:log|pdf|csv|ics|zip|pem|key|p12|map|bundle\.js|min\.js)$/i;

function scan(scope, name, data) {
  const issues = new Set();
  if (excluded.test(name)) issues.add('excluded file');
  if (data === null) issues.add('link or special file');
  else if (data.includes(0) || !isUtf8(data)) issues.add('binary file');
  const text = name + '\n' + (data?.toString() ?? '');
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
  for (const directory of process.argv.slice(2)) auditPackage(directory);
} catch {
  console.error('Privacy review incomplete. Check the full checkout, tracked files and requested package directories.');
  process.exitCode = 2;
}
