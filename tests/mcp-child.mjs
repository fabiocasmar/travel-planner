import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { mkdtempSync, rmSync, cpSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildClient } from '../scripts/build.mjs';

// Run a real stdio session against a fresh package without editing a user's dist.
export async function launchClient(t, client = 'codex') {
  const root = mkdtempSync(join(tmpdir(), 'planner-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ['src', 'scripts']) cpSync(dir, join(root, dir), { recursive: true });
  if (existsSync('LICENSE')) cpSync('LICENSE', join(root, 'LICENSE'));
  await buildClient(root);
  const child = spawn(process.execPath, ['scripts/mcp.mjs', '--port', '0', '--client', client], {
    cwd: root, stdio: ['pipe', 'pipe', 'pipe'],
  });
  const logs = [];
  const channel = createInterface({ input: child.stdout });
  const responses = channel[Symbol.asyncIterator]();
  const ready = new Promise((resolve, reject) => {
    child.once('exit', () => reject(new Error('Planner worker did not start.')));
    child.stderr.on('data', chunk => {
      logs.push(String(chunk));
      const match = logs.join('').match(/http:\/\/127\.0\.0\.1:\d+/);
      if (match) resolve(match[0]);
    });
  });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exit = once(child, 'exit');
      child.stdin.end();
      await exit;
    }
  });
  let id = 0;
  async function request(method, params = {}, notify = false) {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...(!notify && { id: ++id }), method, params }) + '\n');
    if (notify) return;
    const { value } = await responses.next();
    logs.push(value);
    const reply = JSON.parse(value);
    if (reply.id !== id || reply.jsonrpc !== '2.0') throw new Error('Unexpected stdio response.');
    return reply;
  }
  const origin = await ready;
  const init = await request('initialize', {
    protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'Local harness', version: '1.0' },
  });
  await request('notifications/initialized', {}, true);
  return {
    origin, logs, request, init,
    call: async (name, args = {}) => (await request('tools/call', { name, arguments: args })).result,
  };
}
