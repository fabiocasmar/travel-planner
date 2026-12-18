// An operator runs this against the dedicated QA alias after a traffic change.
// Never send a session, follow redirects, or include remote data in diagnostics.
import { fileURLToPath } from 'node:url';

const shared = ['/shared/', '/shared/style.css', '/shared/start.mjs', '/shared/app.mjs',
  '/shared/client.mjs', '/shared/money.mjs', '/shared/payments.mjs', '/shared/activity.mjs', '/shared/polls.mjs', '/shared/itinerary.mjs', '/shared/transport.mjs', '/shared/offline-ui.mjs',
  '/shared/domain/today.mjs', '/shared/ui/today.mjs', '/shared/ui/print.mjs',
  '/shared/i18n/language.mjs', '/shared/i18n/shared.mjs', '/shared/i18n/domain.mjs', '/shared/api'];
const unavailable = ['/shared/offline-worker.mjs', '/shared/integrations/private-files.mjs'];

export async function checkPrivatePilot(origin, request = fetch, { remote = false, google = false, planner = false } = {}) {
  const url = URL.parse(origin);
  if (url?.protocol !== 'https:' || origin !== url.origin) {
    throw new TypeError('Provide the pilot HTTPS origin without a trailing slash.');
  }

  async function check(path, status) {
    const api = path === '/shared/api' || path === '/planner/api', chat = remote && path === '/mcp';
    const options = { credentials: 'omit', redirect: 'manual', signal: AbortSignal.timeout(20000) };
    if (api || chat) Object.assign(options, {
      method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify(chat ? { jsonrpc: '2.0', id: 1, method: 'ping' } : { action: 'load' }),
    });
    let response, body;
    try {
      response = await request(origin + path, options);
      body = await response.text();
    } catch {
      throw new Error('Request failed for ' + path);
    }
    if (response.status !== status) {
      throw new Error(path + ' expected HTTP ' + status + ', received ' + response.status);
    }
    if (status === 404) return;
    if (!/(?:^|,)\s*no-store\s*(?:,|$)/i.test(response.headers.get('Cache-Control'))) {
      throw new Error('Missing no-store on ' + path);
    }
    if (status === 401) {
      if (chat && !response.headers.get('WWW-Authenticate')?.startsWith(
        'Bearer resource_metadata="' + origin + '/.well-known/oauth-protected-resource/mcp"')) {
        throw new Error('Missing pilot Bearer challenge on /mcp');
      }
      if (body !== (api ? '{}' : '')) throw new Error('Unexpected response body on ' + path);
    } else if (path === '/google-start.mjs') {
      if (!/^text\/javascript\b/i.test(response.headers.get('Content-Type')) || !body.trim()) {
        throw new Error('Missing Google sign-in script.');
      }
    } else {
      const match = google ? body.includes('Continue with Google') && body.includes('src="/google-start.mjs"')
        && !body.includes('type="password"') : body.includes('Travel Planner private pilot') && body.includes('type="password"');
      if (!/^text\/html\b/i.test(response.headers.get('Content-Type')) || !match) throw new Error('Missing pilot sign-in form on /');
    }
  }

  await check('/', 200);
  if (google) {
    await check('/google-start.mjs', 200);
    await check('/shared/invitations.mjs', 401);
  }
  if (planner) {
    for (const name of ['', 'app.js', 'styles.css', 'landscape.svg', 'icon.svg', 'guest.js', 'api']) {
      await check('/planner/' + name, 401);
    }
    for (const name of ['device-days.mjs', 'offline.mjs', 'saved.html', 'saved.mjs']) await check('/shared/' + name, 401);
    await check('/planner/example.js', 404);
  }
  for (const path of shared) await check(path, 401);
  if (remote) await check('/shared/remote-chat.mjs', 401);
  await check('/mcp', remote ? 401 : 404);
  for (const path of unavailable) await check(path, 404);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const [origin, ...options] = process.argv.slice(2);
    if (options.some(opt => !['--with-remote', '--with-google', '--with-planner'].includes(opt))) throw new Error('Invalid pilot mode.');
    await checkPrivatePilot(origin, fetch, {
      planner: options.includes('--with-planner'),
      remote: options.includes('--with-remote'), google: options.includes('--with-google'),
    });
    console.log('Pilot sign-in page available. Anonymous access checks passed.');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
