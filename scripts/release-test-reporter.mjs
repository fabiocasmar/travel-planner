// The strict verifier reads only runner events. A test's stdout, including
// text that resembles a passing summary, cannot fill in a missing result.
import { appendFileSync, existsSync } from 'node:fs';
import { relative, sep } from 'node:path';

export default async function* report(events) {
  const files = [];
  let total;
  let incomplete = process.execArgv.some(arg => /^--test-(?:only|name-pattern|skip-pattern|shard|rerun-failures)(?:=|$)/.test(arg));
  for await (const { type, data } of events) {
    if (type === 'test:fail' || data.skip || data.todo) incomplete = true;
    if (type !== 'test:summary') continue;
    const result = { success: data.success, ...data.counts };
    if (total) incomplete = true;
    if (!data.file) {
      total = result;
      continue;
    }
    const file = relative(process.cwd(), data.file);
    files.push({ file, ...result });
    if (!result.success || !result.tests || result.tests !== result.passed ||
        result.failed || result.skipped || result.todo || result.cancelled) {
      const path = file.split(sep).join('/');
      const label = /^tests\/(?:browser\/|examples\/)?[A-Za-z0-9_-]+(?:\.test)?\.mjs$/.test(path)
        ? path : 'Unrecognized test file';
      const mode = existsSync('examples') ? 'with examples' : 'without examples';
      yield `${label} (${mode}) — ${result.failed} failed, ${result.skipped} skipped, ` +
        `${result.cancelled} cancelled, ${result.todo} unfinished, ${result.tests} total.\n`;
    }
  }
  // Each nested Node runner appends its own result. Never store test names,
  // stdout, failure text, absolute paths or evidence in the report.
  const summary = { ...total, success: !incomplete && total?.success === true,
    withoutExamples: !existsSync('examples'), files };
  appendFileSync(process.env.PLANNER_TEST_RESULTS, JSON.stringify(summary) + '\n', { mode: 0o600 });
  yield `Recorded ${total?.passed ?? 0} passing tests out of ${total?.tests ?? 0} across ${files.length} files.\n`;
}
