import { execFileSync } from 'node:child_process';
import { existsSync, globSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { npmCommand } from './npm-command.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const npm = (...args) => execFileSync(...npmCommand(args), { cwd: root, stdio: 'inherit' });

const incomplete = 'Incomplete test results. Every release suite and test file must run and pass.';
function requireResults(condition) {
  if (!condition) throw new Error(incomplete);
}

function releaseTests(...args) {
  const directory = mkdtempSync(resolve(tmpdir(), 'planner-outcomes-'));
  const path = resolve(directory, 'results.jsonl');
  try {
    // The no-example script invokes two more npm commands in its own
    // copy. Each must run the same reporter. Keep the evidence digest
    // on standard input for the final release check.
    const inherited = process.env.NODE_OPTIONS ?? '';
    // Keep operator runtime settings. A second reporter or test filter
    // could change which cases run or expose raw failure diagnostics.
    requireResults(!inherited.includes('--test'));
    const reporter = '--test-reporter=./scripts/release-test-reporter.mjs';
    const env = { ...process.env, NODE_OPTIONS: [inherited, reporter].filter(Boolean).join(' '),
      PLANNER_TEST_RESULTS: path };
    execFileSync(...npmCommand(args), { cwd: root, stdio: ['ignore', 'inherit', 'inherit'], env });
    return readFileSync(path, 'utf8').trimEnd().split('\n').map(line => JSON.parse(line));
  } catch {
    requireResults(false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function passed(summary) {
  requireResults(summary?.success === true && Number.isSafeInteger(summary.tests) && summary.tests > 0
    && summary.passed === summary.tests && summary.failed === 0 && summary.cancelled === 0
    && summary.skipped === 0 && summary.todo === 0);
}

export function verify(args, invoke) {
  const run = invoke ?? npm;
  const release = args.length === 1 && args[0] === '--release';
  if (args.length && !release && (args.length !== 2 || args[0] !== '--rollback' || !args[1])) {
    throw new Error('Use --release or --rollback with one trusted previous checkout.');
  }
  function suites(patterns, ...args) {
    if (!release) return run(...args);
    const expected = patterns.map(pattern => new Set(globSync(pattern, { cwd: root })));
    const reports = (invoke ?? releaseTests)(...args);
    requireResults(Array.isArray(reports) && reports.length === expected.length);
    for (const [index, missing] of expected.entries()) {
      const report = reports[index];
      passed(report);
      if (args[1] === 'test:without-examples') requireResults(report.withoutExamples === true);
      requireResults(Array.isArray(report.files) && report.files.length === missing.size);
      let count = 0;
      for (const result of report.files) {
        passed(result);
        requireResults(missing.delete(result.file));
        count += result.passed;
      }
      requireResults(!missing.size && count === report.passed);
    }
  }
  const unit = 'tests/*.test.mjs', browser = 'tests/browser/*.mjs';
  suites([unit], 'test');
  suites([browser], 'run', 'test:browser');
  suites([unit, browser], 'run', 'test:without-examples');
  const examples = existsSync(new URL('../examples/new-york/template.json', import.meta.url));
  // Both archives are required for a release. Ordinary verification
  // continues to support a checkout without optional examples.
  if (release) requireResults(examples);
  if (examples) {
    suites(['tests/examples/*.mjs'], 'run', 'test:example');
    run('run', 'build', '--', '--with-example');
    run('run', 'privacy', '--', 'dist');
  }
  run('run', 'build');
  run('run', 'privacy', '--', 'dist');
  if (release) {
    run('run', 'privacy', '--', '--metadata', 'dist');
    run('run', 'check:release');
  } else if (args.length) run('run', 'test:rollback', '--', resolve(args[1]));
}

if (import.meta.main ?? process.argv[1] === fileURLToPath(import.meta.url)) {
  const version = readFileSync(new URL('../.nvmrc', import.meta.url), 'utf8').trim();
  if (process.versions.node !== version) throw new Error('Use Node.js ' + version + ' for verification.');
  try {
    verify(process.argv.slice(2));
  } catch (error) {
    if (error.message !== incomplete) throw error;
    console.error(incomplete);
    process.exitCode = 1;
  }
}
