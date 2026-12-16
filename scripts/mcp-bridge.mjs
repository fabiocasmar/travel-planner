import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

const assets = new Map([
  ['index.html', 'text/html'], ['app.js', 'text/javascript'], ['example.js', 'text/javascript'],
  ['LICENSE', 'text/plain'], ['styles.css', 'text/css'], ['icon.svg', 'image/svg+xml'], ['landscape.svg', 'image/svg+xml'],
]);

function send(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data));
}

// Only stdio can enqueue work. The HTTP side serves the local planner and lets
// one consenting tab collect requests and return pre-filtered results.
export async function startBridge({ root, client, port, timeout = 10000 }) {
  const session = randomUUID();
  const queue = new Map();
  let grant, waiting, origin;

  function respond(message) {
    if (!waiting) return;
    clearTimeout(waiting.timer);
    send(waiting.res, 200, message);
    waiting = null;
  }
  function revoke() {
    if (grant) clearTimeout(grant.timer);
    grant = null;
    respond({ revoked: true });
    for (const job of queue.values()) job.finish(null);
  }
  function dispatch() {
    if (!waiting) return;
    for (const [id, job] of queue) {
      if (!job.sent) {
        job.sent = true;
        respond({ id, request: job.request, deadline: job.deadline });
        return;
      }
    }
  }
  function call(request) {
    if (!grant || queue.size >= 4) return null;
    return new Promise(resolve => {
      const id = randomUUID();
      const timer = setTimeout(revoke, timeout);
      queue.set(id, {
        request, deadline: Date.now() + timeout,
        finish(result) {
          clearTimeout(timer);
          queue.delete(id);
          resolve(result);
        },
      });
      dispatch();
    });
  }

  async function handle(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Referrer-Policy', 'no-referrer');
    const headers = req.headers;
    if (headers.host !== new URL(origin).host) return send(res, 403);
    if (req.method === 'GET') {
      const name = req.url === '/' ? 'index.html' : req.url.slice(1);
      if (!assets.has(name)) return send(res, 404);
      const path = join(root, name);
      if (realpathSync(path) !== path) return send(res, 404);
      let content = readFileSync(path, 'utf8');
      if (name === 'index.html') {
        content = content.replace("default-src 'none';", "default-src 'none'; connect-src 'self';")
          .replace('<head>', `<head><meta name="planner-session" content="${session}" data-client="${client}">`);
      }
      res.writeHead(200, { 'Content-Type': assets.get(name) + '; charset=utf-8' });
      return res.end(content);
    }
    if (req.method !== 'POST' || headers.origin !== origin || headers['x-planner-session'] !== session
        || headers['content-type'] !== 'application/json') return send(res, 403);
    const channel = headers['x-planner-channel'];
    if (typeof channel !== 'string' || !/^[a-f\d-]{36}$/.test(channel)) return send(res, 403);
    const chunks = [];
    let length = 0;
    for await (const chunk of req) {
      length += chunk.length;
      if (length > 256 * 1024) return send(res, 413);
      chunks.push(chunk);
    }
    const data = JSON.parse(Buffer.concat(chunks).toString());
    if (req.url === '/grant') {
      if (grant) return send(res, 409);
      grant = { channel };
    }
    if (grant?.channel !== channel) return send(res, 403);
    clearTimeout(grant.timer);
    grant.timer = setTimeout(revoke, timeout);
    if (req.url === '/revoke') revoke();
    else if (req.url === '/next') {
      if (waiting) return send(res, 409);
      waiting = { res, timer: setTimeout(() => respond({}), Math.min(3000, timeout / 2)) };
      dispatch();
      return;
    } else if (req.url === '/result') {
      const job = queue.get(data.id);
      if (!job?.sent || Date.now() > job.deadline) return send(res, 410);
      job.finish(data.answer);
    } else if (req.url !== '/grant' && req.url !== '/check') return send(res, 404);
    send(res, 200, {});
  }

  const server = createServer((req, res) => {
    handle(req, res).catch(() => send(res, 400));
  });
  server.requestTimeout = 10000;
  server.headersTimeout = 10000;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  origin = 'http://127.0.0.1:' + server.address().port;
  return {
    origin, call, revoke,
    close() {
      revoke();
      server.close();
      server.closeAllConnections();
    },
  };
}
