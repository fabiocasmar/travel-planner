import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { buildClient } from './build.mjs';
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
  check(lstatSync(directory).isDirectory());
  const expected = await buildClient(root, { withExample, write: false });
  check(expected.has('example.js') === withExample);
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

export async function auditDistribution(root, withExample) {
  const report = inventory(root);
  check(regular(join(root, 'docs/dependencies.md')).equals(Buffer.from(report)));
  const result = await inspectDistribution(root, join(root, 'dist'), withExample);
  return { ...result, inventorySha256: digest(report), scope: 'Standalone client only', publicationApproved: false };
}
