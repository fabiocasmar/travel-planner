// A private package contains only a standalone client. Never copy the repo
// or archive a directory supplied by an operator.
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32 } from 'node:zlib';
import { auditRepository } from './audit-git.mjs';
import { buildClient, buildDemo } from './build.mjs';
import { auditDemo, auditDistribution } from './distribution.mjs';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const approved = ['LICENSE', 'app.js', 'icon.svg', 'index.html', 'landscape.svg', 'styles.css'];

function check(condition) {
  if (!condition) throw new Error('Private distribution verification failed.');
}

// A small, deterministic ZIP32 store archive. All names are allowlisted
// ASCII basenames. Fixed timestamps omit workstation paths and clock data.
function archive(files) {
  const local = [], central = [];
  let offset = 0;
  for (const [filename, content] of files) {
    const name = Buffer.from(filename), bytes = Buffer.from(content);
    check(bytes.length < 0xffffffff && offset < 0xffffffff);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(33, 12); // 1980-01-01
    header.writeUInt32LE(crc32(bytes), 14);
    header.writeUInt32LE(bytes.length, 18);
    header.writeUInt32LE(bytes.length, 22);
    header.writeUInt16LE(name.length, 26);
    local.push(header, name, bytes);
    const index = Buffer.alloc(46);
    index.writeUInt32LE(0x02014b50);
    index.writeUInt16LE(20, 4);
    header.copy(index, 6, 4);
    index.writeUInt32LE(offset, 42);
    central.push(index, name);
    offset += header.length + name.length + bytes.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(files.size, 8);
  end.writeUInt16LE(files.size, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}

// Keep the guided demo separate from the two planner packages. Archive
// only in-memory bytes matching the clean checkout and the staged demo.
export async function demoArchive(root, revision) {
  check(typeof revision === 'string' && /^[0-9a-f]{40}$/.test(revision));
  const files = await buildDemo(root, { write: false });
  const report = await auditDemo(root, revision);
  check(report.revision === revision && files.size === approved.length && report.files.length === approved.length);
  for (const name of approved) {
    const entry = report.files.find(file => file.name === name);
    check(files.has(name) && entry?.sha256 === digest(files.get(name)));
  }
  return archive(new Map(approved.map(name => [name, files.get(name)])));
}

function verifyFiles(directory, output) {
  check(lstatSync(directory).isDirectory() && readdirSync(directory).length === output.size);
  for (const [name, bytes] of output) {
    const path = join(directory, name);
    const stat = lstatSync(path);
    check(stat.isFile() && stat.nlink === 1 && stat.size === bytes.length);
    check(readFileSync(path).equals(bytes));
  }
}

export async function privatePackages(root, create = false) {
  const { git, findings } = auditRepository(root);
  check(!findings.length);
  const id = spec => git('rev-parse', '--verify', spec).toString().trim();
  const revision = id('HEAD'), tree = id('HEAD^{tree}');
  const metadata = path => JSON.parse(readFileSync(join(root, path)));
  const { version, private: restricted, license } = metadata('package.json');
  const lock = metadata('package-lock.json');
  check(restricted === true && license === 'MIT' && version === '1.0.0-rc.1'
    && lock.version === version && lock.packages[''].version === version);
  const stem = 'travel-planner-' + version;
  const output = new Map();
  const manifest = { schema: 1, version, revision, tree, publicationApproved: false, packages: [] };
  for (const withExample of [false, true]) {
    const files = await buildClient(root, { withExample, write: false });
    const names = [...approved, ...(withExample ? ['example.js'] : [])].sort();
    check(names.length === files.size && names.every(name => files.has(name)));
    const stage = mkdtempSync(join(tmpdir(), 'private-client-'));
    try {
      for (const name of names) writeFileSync(join(stage, name), files.get(name), { flag: 'wx', mode: 0o600 });
      // A separate build, the pinned MIT notice and all reviewed template
      // digests are checked before writing the first archive.
      const report = await auditDistribution(root, withExample, revision, stage);
      const name = stem + (withExample ? '-example' : '') + '.zip';
      const zip = archive(new Map(names.map(key => [key, files.get(key)])));
      output.set(name, zip);
      manifest.packages.push({ name, bytes: zip.length, sha256: digest(zip), distribution: report });
    } finally {
      rmSync(stage, { recursive: true, force: true });
    }
  }
  const bytes = Buffer.from(JSON.stringify(manifest));
  output.set('manifest.json', bytes);
  const parent = join(root, '.private');
  if (create && !lstatSync(parent, { throwIfNoEntry: false })) mkdirSync(parent, { mode: 0o700 });
  check(lstatSync(parent).isDirectory());
  const directory = join(parent, stem + '-' + revision);
  if (create) {
    mkdirSync(directory, { mode: 0o700 });
    for (const [name, data] of output) writeFileSync(join(directory, name), data, { flag: 'wx', mode: 0o600 });
  }
  verifyFiles(directory, output);
  check(id('HEAD') === revision && id('HEAD^{tree}') === tree);
  return { directory, manifest, sha256: digest(bytes) };
}
