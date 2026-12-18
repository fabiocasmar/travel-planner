// Read-only checks never tag, upload, publish, deploy or change Git history.
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { privatePackages } from './release-packages.mjs';
import { readEvidence, sourceCheck, verifyEvidence } from './release-evidence.mjs';

const root = realpathSync(fileURLToPath(new URL('../', import.meta.url)));

async function expectedDigest() {
  if (process.stdin.isTTY) throw new Error();
  let input = '';
  for await (const chunk of process.stdin.setEncoding('utf8')) {
    input += chunk;
    if (input.length > 66) throw new Error();
  }
  if (!/^[0-9a-f]{64}(?:\r?\n)?$/.test(input)) throw new Error();
  return input.trim();
}

async function checkRelease(checking) {
  checking('Check the tracked release decision and every unresolved gate.');
  const status = JSON.parse(readFileSync(join(root, 'docs/release-status.json')));
  if (status.blocked.includes('R12')) {
    checking('R12 remains deferred. Complete the accessibility gate before release.');
    throw new Error();
  }
  if (!Array.isArray(status.blocked) || status.blocked.length || status.publication !== 'withheld') throw new Error();
  checking('Check the private evidence file and its separately reviewed SHA-256 on standard input.');
  if (!lstatSync(join(root, '.private')).isDirectory()) throw new Error();
  const path = join(root, '.private', 'release-evidence.json');
  const expected = await expectedDigest();
  const evidence = readEvidence(path, expected);

  checking('Verify the private packages and the exact reviewed source.');
  const { manifest, sha256 } = await privatePackages(root);
  checking('Check issues R01 through R38, their ten gates and the approved, merged and serving revisions.');
  verifyEvidence(evidence, manifest, status, sourceCheck(root, manifest.revision));

  checking('Repeat the full private Git and distribution audit on the default dist directory.');
  const report = execFileSync(process.execPath, ['scripts/privacy.mjs', '--distribution'],
    { cwd: root, stdio: 'pipe', encoding: 'utf8' });
  const audit = JSON.parse(report.trim().split('\n').at(-1));
  if (audit.revision !== manifest.revision || audit.sha256 !== manifest.packages[0].distribution.sha256) throw new Error();

  checking('The private package or evidence changed during verification. Start again.');
  if ((await privatePackages(root)).sha256 !== sha256) throw new Error();
  readEvidence(path, expected);
  console.log('Private evidence checked for 37 predecessors and the candidate. Publication remains withheld.');
}

let stage = 'Choose exactly one private package, inspection or release check command.';
try {
  const [action, ...extra] = process.argv.slice(2);
  if (extra.length || !['package', 'inspect', 'check'].includes(action) || realpathSync(process.cwd()) !== root) throw new Error();
  if (action === 'check') await checkRelease(message => { stage = message; });
  else {
    stage = 'Check the clean checkout, locked tools, MIT notice, example and private output. Existing files are never replaced.';
    const { manifest, sha256 } = await privatePackages(root, action === 'package');
    console.log('Private candidate ' + manifest.version + ' from ' + manifest.revision + '. No release or publication approval.');
    console.log('Manifest SHA-256 ' + sha256);
    for (const pkg of manifest.packages) console.log(pkg.name + ' SHA-256 ' + pkg.sha256);
  }
} catch {
  console.error('BLOCKED. ' + stage);
  process.exitCode = 1;
}
