import { createCloudTrips } from './plans.mjs';
import { createPrivateFileHandler } from './files.mjs';
import { createRemoteMcp } from './remote-mcp.mjs';
import { createSyncHandler } from './sync-handler.mjs';

// Trusted operator entry point. The host owns login, session storage, rate
// limits and HTTPS. Never initialize from a request body or a browser option.
export function createPrivateHost({
  enabled = false, access, origin, session, signOut, trustedTlsEdge = false,
  files = false, remote = {}, invitations, ownerChatOnly = false, hostedReader = false,
} = {}) {
  if (enabled !== true) return null;
  const site = new URL(origin);
  const demo = process.env.GCLOUD_PROJECT === 'demo-planner-test'
    && /^127\.0\.0\.1:\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST)
    && site.protocol === 'http:' && site.hostname === '127.0.0.1';
  if (site.origin !== origin || (!demo && site.protocol !== 'https:')
      || typeof session !== 'function' || typeof signOut !== 'function' || !access) {
    throw new TypeError('Configure a trusted private host.');
  }
  const plans = createCloudTrips(access);
  const privateFiles = createPrivateFileHandler({ enabled: files, access });
  const mcp = createRemoteMcp({
    ...remote, access, resource: origin + '/mcp', trustedTlsEdge,
  });
  const extensions = { privateFiles, remoteMcp: mcp?.extension, invitations };
  const shared = createSyncHandler({ origin, access, plans, session, signOut, extensions, ownerChatOnly, hostedReader });

  async function handler(req, res) {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.headers.host !== site.host || (!demo && !req.socket.encrypted && trustedTlsEdge !== true)) {
      res.writeHead(403).end();
      return;
    }
    if (req.url.startsWith('/shared/')) return shared(req, res);
    if (mcp && ['/mcp', '/.well-known/oauth-protected-resource/mcp'].includes(req.url)) {
      return mcp.nodeHandler(req, res);
    }
    res.writeHead(404).end();
  }

  return Object.freeze({ handler, plans, authorization: mcp?.authorization });
}
