import { createHash } from 'node:crypto';
import { auditRepository } from './audit-git.mjs';
import { version as esbuild } from 'esbuild';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { buildClient, buildDemo, examplePaths } from './build.mjs';
import { privateCategories } from './privacy-rules.mjs';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const licenseHash = '72e1982d4fe1c2aab4aec962734c85732062539db0ba9e414f9b22bb9d2eabec';
const approved = new Set(['MIT', 'MPL-2.0', 'Apache-2.0', 'BSD-3-Clause', 'ISC', 'BlueOak-1.0.0', '0BSD']);
const limiterIntegrity = 'sha512-FWWMIEOxz3GwUI4Ts/IvgVy6LPvoMPgjMdQ185nN6psJyBJ4yOpzqm695/h5umdLJg2vW3GR5iG11MAkR2AzJA==';

function check(valid) {
  if (!valid) throw new Error('Distribution review required.');
}

function regular(path) {
  const stat = lstatSync(path);
  check(stat.isFile() && stat.nlink === 1);
  return readFileSync(path);
}

// Verify an already staged package. Never repair or replace the bytes under review.
export async function inspectDistribution(root, directory, withExample) {
  const expected = await buildClient(root, { withExample, write: false });
  check(expected.has('example.js') === withExample);
  return inspectFiles(directory, expected);
}

export async function verifiedDemo(root) {
  const files = await buildDemo(root, { write: false });
  const report = inspectFiles(join(root, 'dist-demo'), files);
  return { files, report };
}

export async function inspectDemo(root) {
  return (await verifiedDemo(root)).report;
}

function inspectFiles(directory, expected) {
  check(lstatSync(directory).isDirectory());
  const names = readdirSync(directory).sort();
  check(names.length === expected.size);
  const files = names.map(name => {
    check(expected.has(name));
    const bytes = regular(join(directory, name));
    check(bytes.equals(Buffer.from(expected.get(name))));
    check(!privateCategories(name + '\n' + bytes.toString()).length);
    if (name === 'LICENSE') check(digest(bytes) === licenseHash);
    return { name, bytes: bytes.length, sha256: digest(bytes) };
  });
  check(expected.has('LICENSE'));
  return { files, sha256: digest(JSON.stringify(files)) };
}

export function inventory(root) {
  check(digest(regular(join(root, 'LICENSE'))) === licenseHash);
  const rows = ['# Locked dependency licenses', '',
    'Generated from both npm lockfiles. Each row identifies a locked install location. ' +
    'Optional platform variants are included. The standalone planner contains no installed npm packages.',
    '', 'See [attribution](attribution.md) for reviewed notices and the limiter exception.', ''];
  for (const [path, section] of [['package-lock.json', 'Build and test'], ['cloud/package-lock.json', 'Private host']]) {
    const bytes = regular(join(root, path));
    const lock = JSON.parse(bytes);
    check(lock.lockfileVersion === 3 && lock.packages[''].license === 'MIT');
    const paths = Object.keys(lock.packages).filter(Boolean).sort();
    check(paths.length > 0);
    rows.push('## ' + section, '', 'Lockfile SHA-256 `' + digest(bytes) + '`', '',
      '| Install path | Version | License |', '| --- | --- | --- |');
    for (const location of paths) {
      const item = lock.packages[location];
      check(/^(?:node_modules\/(?:@[\w.-]+\/)?[\w.-]+\/)*node_modules\/(?:@[\w.-]+\/)?[\w.-]+$/.test(location));
      const name = location.split('node_modules/').at(-1);
      check(/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(item.version));
      check(item.resolved === 'https://registry.npmjs.org/' + name + '/-/' + name.split('/').at(-1) + '-' + item.version + '.tgz');
      check(/^sha512-[a-zA-Z0-9+/]{86}==$/.test(item.integrity));
      const legacy = path === 'cloud/package-lock.json' && location === 'node_modules/limiter'
        && item.version === '1.1.5' && item.integrity === limiterIntegrity && !Object.hasOwn(item, 'license');
      const license = legacy ? 'MIT' : item.license;
      check(approved.has(license));
      rows.push('| `' + location + '` | ' + item.version + ' | ' + license + ' |');
    }
    rows.push('');
  }
  return rows.join('\n');
}

function sourceRevision(root) {
  const { git: run, findings } = auditRepository(root);
  check(!findings.length);
  const git = (...args) => run(...args).toString().trim();
  check(!git('rev-parse', '--show-prefix'));
  check(!git('status', '--porcelain', '--untracked-files=all', '--ignore-submodules=none'));
  const revision = git('rev-parse', '--verify', 'HEAD');
  // Git status may trust index flags or local filters. Verify the actual
  // bytes of each tracked input directly against its committed blob.
  const entries = git('ls-tree', '-rz', revision).split('\0').filter(Boolean);
  for (const entry of entries) {
    const split = entry.indexOf('\t');
    const [mode, kind, oid] = entry.slice(0, split).split(' ');
    check(kind === 'blob' && mode.startsWith('100'));
    const data = regular(join(root, entry.slice(split + 1)));
    const blob = createHash(oid.length === 64 ? 'sha256' : 'sha1')
      .update('blob ' + data.length + '\0').update(data).digest('hex');
    check(blob === oid);
  }
  return revision;
}

export function reviewedExamples(root) {
  const reviewed = new Map([
    ['examples/new-york/template.json', 'fc342dd1c20244e00d968e72df3fd42f843aeaf338a6838d2dde2a5197073780'],
    ['examples/harbor/template.json', '53bf1e0c52015bddeaeb5da07a34413552febdbaed5e1d0a397907513e222f22'],
    ['examples/highlands/template.json', '9006aff577abe65b73b44ec863267b93ba80c509074042074bdc2e00109295bf'],
  ]);
  check(examplePaths.length === reviewed.size && new Set(examplePaths).size === reviewed.size);
  return examplePaths.map(path => {
    const sha256 = digest(regular(join(root, path)));
    check(sha256 === reviewed.get(path));
    return { path, sha256 };
  });
}

export function auditDistribution(root, withExample, expectedRevision, directory = join(root, 'dist')) {
  return audit(root, { withExample, expectedRevision, directory });
}

export function auditDemo(root, expectedRevision) {
  return audit(root, { demo: true, expectedRevision });
}

async function audit(root, { withExample, demo, expectedRevision, directory }) {
  const revision = sourceRevision(root);
  if (expectedRevision !== undefined) check(revision === expectedRevision);
  const node = process.versions.node;
  check(node === regular(join(root, '.nvmrc')).toString().trim());
  const lock = JSON.parse(regular(join(root, 'package-lock.json')));
  check(esbuild === lock.packages['node_modules/esbuild'].version);
  const examples = withExample ? reviewedExamples(root) : [];
  const exampleSha256 = examples[0]?.sha256 ?? null;
  const report = inventory(root);
  check(regular(join(root, 'docs/dependencies.md')).equals(Buffer.from(report)));
  const result = demo ? await inspectDemo(root) : await inspectDistribution(root, directory, withExample);
  check(sourceRevision(root) === revision);
  return { ...result, inventorySha256: digest(report), revision, node, esbuild, exampleSha256, examples,
    scope: demo ? 'Isolated demo only' : 'Standalone client only', publicationApproved: false };
}
