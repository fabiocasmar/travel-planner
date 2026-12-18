import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { checkPrivatePilot } from '../../scripts/check-private-pilot.mjs';
import { createPilotLogin } from '../pilot-login.mjs';

const origin = 'https://pilot.invalid';
const login = createPilotLogin('a'.repeat(36));
const headers = { 'Cache-Control': 'private, no-store' };
const assets = ['/shared/', '/shared/style.css', '/shared/start.mjs', '/shared/app.mjs',
  '/shared/client.mjs', '/shared/money.mjs', '/shared/payments.mjs', '/shared/activity.mjs', '/shared/polls.mjs', '/shared/itinerary.mjs', '/shared/transport.mjs', '/shared/offline-ui.mjs',
  '/shared/domain/today.mjs', '/shared/ui/today.mjs', '/shared/ui/print.mjs',
  '/shared/i18n/language.mjs', '/shared/i18n/shared.mjs', '/shared/i18n/domain.mjs'];
const missing = ['/mcp', '/shared/offline-worker.mjs', '/shared/integrations/private-files.mjs'];

function serve(path) {
  if (path === '/') return new Response(login.html, { headers: { ...headers, 'Content-Type': 'text/html' } });
  if (assets.includes(path)) return new Response(null, { status: 401, headers });
  if (path === '/shared/api') return Response.json({}, { status: 401, headers });
  return new Response('Unavailable', { status: 404 });
}

test('the operator checks the sign-in page and protected routes without a session or redirect', async () => {
  const paths = new Set();
  await checkPrivatePilot(origin, async (url, options) => {
    const request = new Request(url, options);
    const path = new URL(request.url).pathname;
    paths.add(path);
    assert.equal(new URL(request.url).origin, origin);
    assert.equal(request.credentials, 'omit');
    assert.equal(request.redirect, 'manual');
    assert.ok(options.signal instanceof AbortSignal);
    assert.ok(!request.headers.has('Authorization') && !request.headers.has('Cookie'));
    if (path === '/shared/api') {
      assert.equal(request.method, 'POST');
      assert.equal(request.headers.get('Origin'), origin);
      assert.equal(request.headers.get('Content-Type'), 'application/json');
      assert.deepEqual(await request.json(), { action: 'load' });
    } else assert.equal(request.method, 'GET');
    return serve(path);
  });
  for (const path of ['/', ...assets, '/shared/api', ...missing]) assert.ok(paths.has(path), path);
});

test('misrouted, failed, cached and exposed responses fail without printing remote content', async () => {
  for (const [path, bad] of [
    ['/', new Response('private-content', { status: 500 })],
    ['/', Response.redirect('https://other.invalid/private-content')],
    ['/', new Response('private-content', { headers: { ...headers, 'Content-Type': 'text/html' } })],
    ['/', new Response(login.html, { headers: { 'Content-Type': 'text/html' } })],
    ...[...assets, '/shared/api', ...missing].map(p => [p, new Response('private-content', { headers })]),
    ['/shared/api', new Response('private-content', { status: 401, headers })],
    ['/shared/', new Response(null, { status: 401 })],
    ['/shared/', new Response(null, { status: 401, headers: { 'Cache-Control': 'x-no-store' } })],
  ]) {
    await assert.rejects(checkPrivatePilot(origin, async url => url === origin + path ? bad : serve(new URL(url).pathname)),
      error => error.message.includes(path) && !error.message.includes('private-content'));
  }
});

test('a network failure reports the failed route without forwarding upstream diagnostics', async () => {
  await assert.rejects(checkPrivatePilot(origin, async url => {
    if (url.endsWith('/shared/api')) throw new Error('private-content');
    return serve(new URL(url).pathname);
  }), error => error.message.includes('/shared/api') && !error.message.includes('private-content'));
});

test('reject dirty origins before any network access and keep diagnostics free of supplied values', async () => {
  for (const value of [undefined, 'http://pilot.invalid', ['https://private-content', 'pilot.invalid'].join('@'),
    origin + '/', origin + '/shared/', origin + '?private-content', origin + '#private-content', 'bad']) {
    await assert.rejects(checkPrivatePilot(value, assert.fail), /^TypeError: .*HTTPS origin/);
  }
  const cli = fileURLToPath(new URL('../../scripts/check-private-pilot.mjs', import.meta.url));
  const failed = spawnSync(process.execPath, [cli, 'bad-private-content'], { encoding: 'utf8' });
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /HTTPS origin/);
  assert.doesNotMatch(failed.stderr, /private-content/);
});

test('an opted-in host requires a challenge and keeps the chat module private', async () => {
  const challenge = 'Bearer resource_metadata="' + origin + '/.well-known/oauth-protected-resource/mcp", scope="trip:read"';
  function remote(url, options) {
    const path = new URL(url).pathname;
    if (path === '/shared/remote-chat.mjs') return new Response(null, { status: 401, headers });
    if (path !== '/mcp') return serve(path);
    assert.equal(options.method, 'POST');
    assert.equal(options.credentials, 'omit');
    return new Response(null, { status: 401, headers: { ...headers, 'WWW-Authenticate': challenge } });
  }
  await checkPrivatePilot(origin, remote, { remote: true });
  for (const path of ['/mcp', '/shared/remote-chat.mjs']) {
    await assert.rejects(checkPrivatePilot(origin, (url, options) =>
      url === origin + path ? new Response(null, { status: 200 }) : remote(url, options),
    { remote: true }), /expected HTTP 401/);
  }
  await assert.rejects(checkPrivatePilot(origin, (url, options) =>
    url === origin + '/mcp' ? new Response(null, { status: 401, headers }) : remote(url, options),
  { remote: true }), /challenge/);
});

test('Google deployment fails verification on password fallback, missing script or public invitation module', async () => {
  const { createGoogleLogin } = await import('../google-login.mjs');
  const projectId = ['demo', crypto.randomUUID().slice(0, 8)].join('-');
  const page = createGoogleLogin({ apiKey: crypto.randomUUID(), projectId,
    authDomain: projectId + '.firebaseapp.com' });
  function signIn(url) {
    const { pathname } = new URL(url);
    if (pathname === '/') return new Response(page.html, { headers: { ...headers, 'Content-Type': 'text/html' } });
    if (pathname === '/google-start.mjs') return new Response('void 0', { headers: { ...headers, 'Content-Type': 'text/javascript' } });
    if (pathname === '/shared/invitations.mjs') return new Response(null, { status: 401, headers });
    return serve(pathname);
  }
  await checkPrivatePilot(origin, signIn, { google: true });
  for (const path of ['/', '/google-start.mjs', '/shared/invitations.mjs']) {
    await assert.rejects(checkPrivatePilot(origin, url => url === origin + path
      ? path === '/shared/invitations.mjs' ? new Response('internal') : serve(path)
      : signIn(url), { google: true }));
  }
});
