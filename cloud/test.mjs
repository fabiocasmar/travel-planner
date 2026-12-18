// Run a disposable, loopback-only Firestore instance. The pinned distribution
// and SHA-256 are from firebase-tools 15.24.0, downloadableEmulatorInfo.json.
import { spawn } from 'node:child_process';
import { rehearsal } from './rehearsal/checkouts.mjs';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { isDeepStrictEqual } from 'node:util';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const project = 'demo-planner-test';
const host = '127.0.0.1';
const root = fileURLToPath(new URL('../', import.meta.url));
const artifact = 'cloud-firestore-emulator-v1.21.0.jar';
const sha = 'c3d3680a89d946a90a027365ea14c26c6472a162bcf37f099bbb1ebd66d25e8e';
const cache = join(homedir(), '.cache', 'firebase', 'emulators');
const jar = join(cache, artifact);
const verified = bytes => createHash('sha256').update(bytes).digest('hex') === sha;

async function install() {
  if (existsSync(jar)) {
    if (!verified(readFileSync(jar))) throw new Error('Unexpected Firestore emulator checksum.');
    return;
  }
  if (rollback) throw new Error('Prepare the verified emulator cache before the offline rollback rehearsal.');
  const download = await fetch('https://storage.googleapis.com/firebase-preview-drop/emulator/' + artifact,
    { redirect: 'error', signal: AbortSignal.timeout(120000) });
  if (!download.ok) throw new Error('Could not download the Firestore emulator.');
  const data = Buffer.from(await download.arrayBuffer());
  if (!verified(data)) throw new Error('Unexpected Firestore emulator checksum.');
  mkdirSync(cache, { recursive: true });
  const temp = jar + '.' + process.pid;
  try {
    writeFileSync(temp, data, { flag: 'wx', mode: 0o600 });
    renameSync(temp, jar);
  } finally {
    rmSync(temp, { force: true });
  }
}

const rollback = rehearsal(root, process.argv.slice(2));
if (rollback) {
  console.log('Previous, candidate and rollback', rollback.before, rollback.after, rollback.before);
  console.log('Previous and candidate trees', rollback.beforeTree, rollback.afterTree);
  console.log('Previous and candidate runtime SHA-256', rollback.beforeRuntime, rollback.afterRuntime);
  console.log('Changed runtime modules', ...rollback.changedModules);
}
await install();
const socket = createServer();
socket.listen(0, host);
await once(socket, 'listening');
const { port } = socket.address();
socket.close();
await once(socket, 'close');

const endpoint = host + ':' + port;
const isolated = rollback && mkdtempSync(join(tmpdir(), 'planner-recovery-'));
const env = {
  PATH: process.env.PATH, HOME: isolated || process.env.HOME,
  ...(rollback && { PLANNER_ROLLBACK_ROOT: rollback.previous }),
  GCLOUD_PROJECT: project, FIRESTORE_EMULATOR_HOST: endpoint,
  FIREBASE_AUTH_EMULATOR_HOST: host + ':1',
  NO_PROXY: host + ',localhost', GOOGLE_CLOUD_DISABLE_GRPC: 'true',
};
const emulator = spawn('java', ['-jar', jar, '--host', host, '--port', String(port),
  '--project_id', project, '--single_project_mode', 'true', '--single_project_mode_error', 'true',
  '--rules', 'cloud/firestore.rules'], { cwd: root, env, stdio: 'ignore' });
const stopped = once(emulator, 'exit');
let tests;
const stop = () => {
  tests?.kill();
  emulator.kill();
};
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
try {
  let started = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    if (emulator.exitCode != null || emulator.signalCode) break;
    try {
      const response = await fetch('http://' + endpoint + '/', { signal: AbortSignal.timeout(500) });
      await response.text();
      if (response.ok) { started = true; break; }
    } catch { /* Wait for Java to bind the loopback port. */ }
    await wait(200);
  }
  if (!started) throw new Error('Firestore did not start. Check Java 21 and the rules file.');
  // CI keeps its browser binaries outside HOME. Forward just this path
  // to the test process. Keep the emulator and tests isolated from secrets.
  const browsers = !rollback && process.env.PLAYWRIGHT_BROWSERS_PATH;
  const testEnv = browsers ? { ...env, PLAYWRIGHT_BROWSERS_PATH: browsers } : env;
  const suite = rollback ? 'cloud/rehearsal/verify.mjs' : 'cloud/tests/*.test.mjs';
  tests = spawn(process.execPath, ['--test', '--test-concurrency=1', '--test-reporter=tap', suite],
    { cwd: root, env: testEnv, stdio: ['ignore', 'pipe', 'inherit'] });
  let report = '';
  tests.stdout.on('data', chunk => { report += chunk; process.stdout.write(chunk); });
  const [status] = await once(tests, 'exit');
  if (status !== 0 || !/^# pass [1-9]\d*$/m.test(report) || !/^# skipped 0$/m.test(report)
      || !/^# todo 0$/m.test(report) || /# (SKIP|TODO)\b/.test(report)) {
    throw new Error('Every emulator test must run and pass.');
  }
} finally {
  stop();
  const hardStop = setTimeout(() => emulator.kill('SIGKILL'), 5000);
  await stopped;
  clearTimeout(hardStop);
  if (isolated) rmSync(isolated, { recursive: true, force: true });
}
if (rollback && !isDeepStrictEqual(rollback, rehearsal(root, process.argv.slice(2)))) {
  throw new Error('The tested revisions changed during recovery. Repeat from clean checkouts.');
}
