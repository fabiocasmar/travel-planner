import { createHmac, hkdfSync } from 'node:crypto';
import { CompactEncrypt, compactDecrypt, createLocalJWKSet, jwtVerify } from 'jose';
import { tools, protocols } from '../scripts/mcp-tools.mjs';
import { validateId } from '../src/domain/validation.mjs';
import { delegatedCall, travelerActions } from './remote-grants.mjs';

const scopes = ['trip:read', 'trip:propose'];
const versions = protocols.filter(value => value >= '2025-03-26');
const maximum = 65536;

function check(ok) {
  if (!ok) throw new Error('Remote MCP unavailable.');
}

function response(status, data, headers = {}) {
  return new Response(data === undefined ? null : JSON.stringify(data), { status, headers: {
    'cache-control': 'no-store', 'content-type': 'application/json', 'x-content-type-options': 'nosniff', ...headers,
  } });
}

async function payload(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request.body) {
    size += chunk.byteLength;
    check(size <= maximum);
    chunks.push(chunk);
  }
  const message = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  check(message?.jsonrpc === '2.0' && typeof message.method === 'string');
  check(message.id === undefined || Number.isSafeInteger(message.id) ||
    (typeof message.id === 'string' && message.id.length <= 128));
  return message;
}

// Signed OAuth access tokens are visible to their client. Bind a pseudonymous
// subject to an encrypted, client-specific lookup instead of exposing record IDs.
function subject(key, issuer, client, uid) {
  const subjectKey = hkdfSync('sha256', key, issuer, 'planner-subject', 32);
  return createHmac('sha256', subjectKey).update(JSON.stringify([issuer, client, uid])).digest('base64url');
}

function verifier({ resource, issuer, jwks, clients, bindingKey }) {
  check(Array.isArray(jwks?.keys) && jwks.keys.length && jwks.keys.every(key =>
    ['EC', 'RSA'].includes(key.kty) && !('d' in key)));
  const keys = createLocalJWKSet(jwks);
  return async token => {
    const { payload: claims } = await jwtVerify(token, keys, {
      issuer, audience: resource, typ: 'at+jwt', algorithms: ['ES256', 'RS256'],
      requiredClaims: ['sub', 'iat', 'exp', 'jti', 'client_id', 'binding', 'grant_id', 'scope'],
    });
    const { sub, iat, exp, jti, scope } = claims;
    check(typeof sub === 'string' && typeof jti === 'string' && jti && claims.aud === resource);
    check(Number.isSafeInteger(iat) && Number.isSafeInteger(exp) && iat <= Date.now() / 1000 && exp - iat <= 300);
    check(clients.includes(claims.client_id));
    check(!Object.hasOwn(claims, 'trip_id'));
    const { plaintext } = await compactDecrypt(claims.binding, bindingKey, {
      keyManagementAlgorithms: ['dir'], contentEncryptionAlgorithms: ['A256GCM'],
    });
    const { uid, trip, client, grant } = JSON.parse(new TextDecoder().decode(plaintext));
    check(client === claims.client_id && grant === claims.grant_id && sub === subject(bindingKey, issuer, client, uid));
    validateId(trip);
    validateId(claims.grant_id);
    const permissions = scope.split(' ');
    check(permissions.includes(scopes[0]) && permissions.every(name => scopes.includes(name)));
    return { ...claims, sub: uid, trip_id: trip };
  };
}

// Stateless Streamable HTTP with JSON replies. The operator supplies a trusted
// OAuth issuer and its pinned public signing keys. Never follow token URLs.
export function createRemoteMcp({ enabled = false, issuer, resource, access, jwks, bindingKey, clients = [], trustedTlsEdge = false } = {}) {
  if (enabled !== true) return null;
  const endpoint = new URL(resource);
  const provider = new URL(issuer);
  check(endpoint.protocol === 'https:' && resource === endpoint.origin + '/mcp');
  check(provider.protocol === 'https:' && !provider.username && !provider.password && !provider.search && !provider.hash);
  check(clients.length && Array.isArray(clients) && clients.every(id => validateId(id)));
  clients = [...new Set(clients)];
  check(bindingKey instanceof Uint8Array && bindingKey.length === 32);
  bindingKey = Buffer.from(bindingKey);
  const authorize = access.delegated(verifier({ resource, issuer, jwks, clients, bindingKey }));
  const traveler = travelerActions(access, clients);
  async function authorization(input) {
    const { sub: uid, trip_id: trip, grant_id: grant, client_id: client, scope } = await traveler.authorization(input);
    const binding = await new CompactEncrypt(Buffer.from(JSON.stringify({ uid, trip, client, grant })))
      .setProtectedHeader({ alg: 'dir', enc: 'A256GCM' }).encrypt(bindingKey);
    return { scope, client_id: client, sub: subject(bindingKey, issuer, client, uid), grant_id: grant, binding };
  }
  const metadata = endpoint.origin + '/.well-known/oauth-protected-resource/mcp';
  const challenge = { 'www-authenticate': 'Bearer resource_metadata="' + metadata + '", scope="trip:read"' };

  async function handle(request) {
    const headers = request.headers;
    if (request.url === metadata && request.method === 'GET') {
      return response(200, {
        resource, authorization_servers: [issuer], scopes_supported: scopes, bearer_methods_supported: ['header'],
      });
    }
    if (request.url !== resource) return response(404);
    if (headers.has('origin') && headers.get('origin') !== endpoint.origin) return response(403);
    if (request.method !== 'POST') return response(405, undefined, { allow: 'POST' });
    const token = headers.get('authorization')?.match(/^Bearer ([\w.-]{1,8192})$/i)?.[1];
    if (!token) return response(401, undefined, challenge);
    if (headers.get('content-type')?.split(';')[0] !== 'application/json') return response(415);
    if (headers.has('mcp-protocol-version') && !versions.includes(headers.get('mcp-protocol-version'))) {
      return response(400);
    }
    if (Number(headers.get('content-length')) > maximum) return response(413);
    let message;
    try { message = await payload(request); } catch { return response(400); }
    const { method, params, id } = message;
    const result = value => response(200, { jsonrpc: '2.0', id, result: value });
    const error = (code, text) => response(200, { jsonrpc: '2.0', id, error: { code, message: text } });
    try {
      return await authorize(token, async (scope, claims) => {
        const call = method === 'tools/call' && id !== undefined;
        const answer = await delegatedCall(scope, claims, call ? { name: params?.name, args: params?.arguments ?? {} } : null);
        if (id === undefined) return response(202);
        if (method === 'initialize') return result({
          protocolVersion: versions.includes(params?.protocolVersion) ? params.protocolVersion : versions[0],
          capabilities: { tools: {} }, serverInfo: { name: 'travel-planner', version: '0.1.0' },
          instructions: 'Use only the granted trip. The traveler reviews all changes separately in the planner.',
        });
        if (method === 'tools/list') return result({ tools });
        if (method === 'ping') return result({});
        if (!call) return error(-32601, 'Unknown method');
        return result({ content: [{ type: 'text', text: JSON.stringify(answer) }] });
      });
    } catch (failure) {
      if (failure.code === 'scope') return response(403, undefined, {
        'www-authenticate': 'Bearer error="insufficient_scope", scope="trip:read trip:propose", resource_metadata="' + metadata + '"',
      });
      if (failure.code === 'tool') return result({ isError: true, content: [
        { type: 'text', text: 'Request unavailable. Check your consent and preview again.' },
      ] });
      // Keep private labels, delegation identifiers and validation errors local.
      return response(401, undefined, challenge);
    }
  }

  async function nodeHandler(req, res) {
    res.setHeader('cache-control', 'no-store');
    if ((!req.socket.encrypted && trustedTlsEdge !== true) || req.headers.host !== endpoint.host) {
      res.writeHead(403).end();
      return;
    }
    if (![endpoint.pathname, new URL(metadata).pathname].includes(req.url)) {
      res.writeHead(404).end();
      return;
    }
    try {
      const request = new Request(endpoint.origin + req.url, {
        method: req.method, headers: req.headers,
        ...(req.method === 'POST' && { body: req.rawBody ?? req, duplex: 'half' }),
      });
      const reply = await handle(request);
      const body = Buffer.from(await reply.arrayBuffer());
      res.writeHead(reply.status, Object.fromEntries(reply.headers)).end(body);
    } catch {
      if (!res.headersSent) res.writeHead(400).end();
    }
  }

  return { handle, nodeHandler, authorization, extension: traveler.extension };
}
