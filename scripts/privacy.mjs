import { createHash } from 'node:crypto';
import { isUtf8 } from 'node:buffer';
import { auditRepository } from './audit-git.mjs';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { privateCategories } from './privacy-rules.mjs';

const excluded = /(?:^|\/)(?:\.env(?:\..*)?|\.private|\.firebase|\.firebaserc|firebase\.json|(?:service[-_]?account|credentials).*\.json|receipts?|tickets?|backups?|exports?|logs?|dist|dist-demo|node_modules)(?:\/|$)|\.(?:log|pdf|csv|ics|zip|pem|key|p12|map|bundle\.js|min\.js)$/i;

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
  for (const category of privateCategories(text)) issues.add(category);
  for (const category of issues) {
    console.error(`${scope}: ${category}`);
    process.exitCode = 1;
  }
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

const relay = /^(?:[a-z0-9_+.-]+@users\.noreply\.github\.com|noreply@github\.com)$/i;

// Bind the name and identity review to exactly the commits and refs used
// by the file scan. Keep raw metadata in memory only.
function snapshot(git) {
  return {
    head: git('rev-parse', '--verify', 'HEAD').toString().trim(),
    refs: git('for-each-ref', '--format=%(objectname) %(refname)'),
    log: git('log', '--all', '-z', '--format=%H%x00%ae%x00%ce'),
  };
}

function verifySnapshot(git, before) {
  const after = snapshot(git);
  if (after.head !== before.head || !after.refs.equals(before.refs) || !after.log.equals(before.log)) {
    throw new Error('The source changed during the audit.');
  }
}

// A merge can embed a complete annotated tag even after its ref is
// removed. Check each distinct tag once across both representations.
function tagReview(strict) {
  const seen = new Set();
  let count = 0;
  function inspect(content) {
    const split = content.indexOf('\n\n');
    if (split === -1) throw new Error('Missing tag header.');
    const header = content.slice(0, split);
    const target = /^object ([a-f0-9]{40,64})$/m.exec(header)?.[1];
    if (!target) throw new Error('Missing tag target.');
    const fingerprint = createHash('sha256').update(content.replace(/\n$/, '')).digest('hex');
    if (!seen.has(fingerprint)) {
      seen.add(fingerprint);
      const tagger = /^tagger (.*) <([^<>\n]+)> \d+ [+-]\d{4}$/m.exec(header);
      if (!tagger || !relay.test(tagger[2])) {
        count++;
        console.error('Annotated tag requires Git identity review before publication.');
        if (strict) process.exitCode = 1;
      }
      const cleanHeader = tagger ? header.replace(tagger[0], () => tagger[1]) : header;
      scan('tag', '', Buffer.from(cleanHeader + content.slice(split)));
    }
    return target;
  }
  return { inspect, count: () => count };
}

function auditReferences(git, refs, review) {
  const seen = new Set();
  let names = 0;
  for (const ref of refs.toString().trim().split('\n')) {
    if (!ref) continue;
    let [hash, name] = ref.split(' ');
    scan('ref', '', Buffer.from(name));
    names++;
    while (!seen.has(hash)) {
      seen.add(hash);
      const kind = git('cat-file', '-t', hash).toString().trim();
      if (kind === 'commit') break;
      if (kind === 'blob') {
        scan('ref', '', git('cat-file', 'blob', hash));
        break;
      }
      if (kind === 'tree') {
        for (const entry of entries(git('ls-tree', '-rz', hash))) {
          scan('ref', entry.name, entry.regular ? git('cat-file', 'blob', entry.hash) : null);
        }
        break;
      }
      if (kind !== 'tag') throw new Error('Unknown Git object.');
      hash = review.inspect(git('cat-file', 'tag', hash).toString());
    }
  }
  console.log('Checked ' + names + ' local references, including annotated tags.');
  return review.count();
}

function auditIdentities(records, strict) {
  // Raw identities matter even if a mailmap hides them in ordinary log views.
  let count = 0;
  for (let i = 1; i + 1 < records.length; i += 3) {
    if (!relay.test(records[i]) || !relay.test(records[i + 1])) count++;
  }
  if (count) {
    console.error(`${count} commits require Git identity review before publication.`);
    if (strict) process.exitCode = 1;
  }
  return count;
}

function auditGit(git, commits, review) {
  if (git('rev-parse', '--is-shallow-repository').toString().trim() !== 'false') {
    throw new Error('Full history required');
  }
  const tracked = entries(git('ls-files', '--stage', '-z'));
  for (const { regular, hash, name } of tracked) {
    scan('index', name, regular ? git('cat-file', 'blob', hash) : null);
    scan('tracked', name, regular && lstatSync(name).isFile() ? readFileSync(name) : null);
  }

  const seen = new Set();
  for (const commit of commits) {
    const scope = 'history ' + commit.slice(0, 8);
    const raw = git('cat-file', 'commit', commit);
    const split = raw.indexOf('\n\n');
    if (split < 0 || !isUtf8(raw)) throw new Error('Commit review required.');
    // A leading space continues the previous field. Decode only one
    // level, including the space-only lines inside a tag message.
    for (const field of raw.subarray(0, split).toString().split(/\n(?! )/)) {
      if (field.startsWith('mergetag ')) review.inspect(field.slice(9).replaceAll('\n ', '\n'));
    }
    scan(scope, '', raw.subarray(split + 2));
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

let failure = 'Privacy review incomplete. Check the full checkout, tracked files and requested package directories.';
try {
  const { git, findings } = auditRepository(process.cwd());
  for (const finding of findings) {
    console.error(finding);
    process.exitCode = 1;
  }
  // Still inspect the real parent chain and identities after an override.
  const before = snapshot(git);
  const records = before.log.toString().split('\0');
  if (records.pop() !== '' || records.length % 3) throw new Error('Incomplete Git metadata.');
  const commits = records.filter((value, i) => i % 3 === 0);
  if (!commits.includes(before.head)) throw new Error('Missing revision.');
  const args = process.argv.slice(2);
  const strict = args.includes('--metadata');
  const review = tagReview(strict);
  auditGit(git, commits, review);
  const identityAdvisories = { commits: auditIdentities(records, strict), tags: auditReferences(git, before.refs, review) };
  if (args.includes('--distribution')) {
    const demo = args.includes('--demo');
    if (args.some(arg => !['--metadata', '--distribution', '--with-example', '--demo'].includes(arg))
        || (demo && args.includes('--with-example'))) throw new Error();
    if (!process.exitCode) {
      const { auditDistribution, auditDemo } = await import('./distribution.mjs');
      if (demo) failure += ' ' + (await import('./build.mjs')).demoOutputHelp;
      const summary = demo ? await auditDemo(process.cwd(), before.head)
        : await auditDistribution(process.cwd(), args.includes('--with-example'), before.head);
      verifySnapshot(git, before);
      const exclusions = ['Git history', 'Git metadata', 'Hosting configuration', 'Server dependencies',
        'Documentation images', 'Credentials', 'Issue and PR text', 'Actions logs'];
      console.log(JSON.stringify({ ...summary, identityAdvisories, exclusions }));
    }
  } else {
    for (const directory of args.filter(arg => arg !== '--metadata')) auditPackage(directory);
    if (strict) verifySnapshot(git, before);
  }
} catch {
  console.error(failure);
  process.exitCode = 2;
}
