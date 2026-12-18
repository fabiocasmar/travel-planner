// Local demonstration only. Serve the exact inspected bytes from memory,
// never a directory tree, the planner host or a shared API.
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';

const types = new Map([
  ['index.html', 'text/html'], ['app.js', 'text/javascript'], ['styles.css', 'text/css'],
  ['icon.svg', 'image/svg+xml'], ['landscape.svg', 'image/svg+xml'], ['LICENSE', 'text/plain'],
]);
const host = '127.0.0.1';

export async function serveDemo(root) {
  const { verifiedDemo } = await import('./distribution.mjs');
  const { files } = await verifiedDemo(root);
  const prefix = '/' + randomBytes(18).toString('base64url') + '/';
  let address;
  const server = createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'none'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'");
    const site = req.headers['sec-fetch-site'];
    const name = req.url === prefix ? 'index.html' : req.url.slice(prefix.length);
    if (req.headers.host !== address || (req.headers.origin && req.headers.origin !== 'http://' + address)
        || (site && !['none', 'same-origin'].includes(site)) || !['HEAD', 'GET'].includes(req.method)
        || !req.url.startsWith(prefix) || !types.has(name) || !files.has(name)) {
      res.writeHead(404).end();
      return;
    }
    res.setHeader('Content-Type', types.get(name) + '; charset=utf-8');
    res.end(req.method === 'HEAD' ? undefined : files.get(name));
  });
  server.listen(0, host);
  await once(server, 'listening');
  address = host + ':' + server.address().port;
  return {
    url: 'http://' + address + prefix,
    async close() {
      const closed = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await closed;
    },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 2) {
    console.error('The demo accepts no command-line options. Run npm run serve:demo.');
    process.exitCode = 1;
  } else {
    let outputHelp = '';
    try {
      outputHelp = (await import('./build.mjs')).demoOutputHelp;
      const demo = await serveDemo(fileURLToPath(new URL('../', import.meta.url)));
      console.log('Open this private demo on this machine. Press Ctrl+C to stop.');
      console.log(demo.url);
      process.once('SIGINT', demo.close);
      process.once('SIGTERM', demo.close);
    } catch {
      console.error('Demo server could not start. Restore any missing tools from the reviewed checkout.',
        outputHelp, 'If the package is ready, check loopback access.');
      process.exitCode = 1;
    }
  }
}
