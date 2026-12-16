import { fileURLToPath } from 'node:url';
import { realpathSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { startBridge } from './mcp-bridge.mjs';

const string = { type: 'string' };
const id = { ...string, description: 'Opaque identifier returned by this session.' };
const integer = { type: 'integer', minimum: 0 };
const object = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const tools = [
  {
    name: 'get_trip_context',
    description: 'Read only the traveler-approved trip fields. Keep the returned baseRevision and aliases for preview.',
    inputSchema: object({}),
  },
  {
    name: 'preview_trip_changes',
    description: 'Preview exactly one of brief, operations or recovery. Use only aliases from get_trip_context. No writes.',
    inputSchema: object({
      baseRevision: id,
      brief: object({ text: string, days: integer, refinement: string }, ['text']),
      operations: { type: 'array', minItems: 1, maxItems: 50, items: {
        type: 'object',
        description: 'Use moveVisit with visitId, dayId, optional index. Or postponeVisit with visitId, editVisit with visitId and changes, extendDays with count, addVisit with zero-based offset and visit. Visit fields include name, city, time, mode, durationMinutes, estimateMinor, meal and incoming travelMinutes, walkingMinutes, fareMinor or breakMinutes for additions.',
        properties: { type: { enum: ['moveVisit', 'postponeVisit', 'editVisit', 'extendDays', 'addVisit'] } },
        required: ['type'],
      } },
      recovery: object({ visitId: id, breakMinutes: integer, preference: { enum: ['earliest', 'walking', 'slack'] } }, ['visitId']),
    }, ['baseRevision']),
  },
  {
    name: 'submit_trip_proposal',
    description: 'Send one unchanged preview for review. The planner alone can approve or undo. Use a new idempotency key per proposal.',
    inputSchema: object({ baseRevision: id, candidateId: id, idempotencyKey: string }, ['baseRevision', 'candidateId', 'idempotencyKey']),
  },
];
const protocols = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const denied = { isError: true, content: [{ type: 'text', text: 'Request unavailable. Check access and review a fresh preview in the planner.' }] };

async function main() {
  const { values } = parseArgs({ options: {
    client: { type: 'string', default: 'local' }, port: { type: 'string', default: '43851' },
  } });
  if (!['local', 'codex', 'claude'].includes(values.client) || !/^\d{1,5}$/.test(values.port)) throw new Error();
  const root = realpathSync(fileURLToPath(new URL('../dist', import.meta.url)));
  const bridge = await startBridge({ root, port: Number(values.port), client: values.client });
  console.error('Open Travel Planner at ' + bridge.origin);
  let initialized = false, ready = false;
  function reply(id, payload) {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...payload }) + '\n');
  }
  async function handle(message) {
    const { method, params, id } = message ?? {};
    const error = (code, reason) => reply(id ?? null, { error: { code, message: reason } });
    const result = value => reply(id, { result: value });
    if (message?.jsonrpc !== '2.0' || typeof method !== 'string' ||
        (id !== undefined && !Number.isSafeInteger(id) && typeof id !== 'string')) {
      return reply(null, { error: { code: -32600, message: 'Invalid request' } });
    }
    if (id === undefined) {
      if (initialized && method === 'notifications/initialized') ready = true;
      if (method === 'notifications/cancelled') bridge.revoke();
      return;
    }
    if (method === 'ping') return result({});
    if (method === 'initialize' && !initialized) {
      initialized = true;
      return result({
        protocolVersion: protocols.includes(params?.protocolVersion) ? params.protocolVersion : protocols[0],
        capabilities: { tools: {} }, serverInfo: { name: 'travel-planner', version: '0.1.0' },
        instructions: 'The traveler must grant access to an active trip in the local planner. Never request account credentials.',
      });
    }
    if (!ready) return error(-32600, 'Initialize this session first');
    if (method === 'tools/list') return result({ tools });
    if (method !== 'tools/call') return error(-32601, 'Unknown method');
    if (!tools.some(tool => tool.name === params?.name)) return result(denied);
    const answer = await bridge.call({ name: params.name, args: params.arguments ?? {} });
    result(answer ? { content: [{ type: 'text', text: JSON.stringify(answer) }] } : denied);
  }

  // Bound each newline-delimited frame before parsing and never echo raw requests.
  process.stdin.setEncoding('utf8');
  let line = '';
  for await (const data of process.stdin) {
    const parts = data.split('\n');
    for (const [i, part] of parts.entries()) {
      if (line !== null) line = line.length + part.length <= 65536 ? line + part : null;
      if (i === parts.length - 1) continue;
      if (line !== '') {
        try {
          if (line === null) throw new Error();
          void handle(JSON.parse(line));
        } catch {
          reply(null, { error: { code: -32700, message: 'Invalid JSON frame' } });
        }
      }
      line = '';
    }
  }
  bridge.close();
}

main().catch(() => {
  console.error('Could not start the local planner. Check the client, build and port.');
  process.exitCode = 1;
});
