// The trusted planner can authorize only a grant the traveler already approved.
// The separate issuer receives opaque claims, never a Firebase token or UID.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { requireFields } from '../src/domain/validation.mjs';

const client = 'claude-pilot';
const callback = 'https://claude.ai/api/mcp/auth_callback';
const limit = 16 * 1024;
const hash = (value, encoding = 'hex') => createHash('sha256').update(value).digest(encoding);
const base64url32 = value => typeof value === 'string' && value.length === 43
  && Buffer.from(value, 'base64url').toString('base64url') === value;
const fields = ['response_type', 'client_id', 'redirect_uri', 'resource', 'state',
  'code_challenge', 'code_challenge_method', 'scope'];

class Rejected extends Error {
  constructor(status) {
    super('Request rejected.');
    this.status = status;
  }
}

function check(valid, status = 400) {
  if (!valid) throw new Rejected(status);
}

async function read(req, type) {
  check(req.headers['content-type']?.split(';')[0] === type, 415);
  const chunks = [];
  let size = 0;
  for await (const chunk of req.rawBody ? [req.rawBody] : req) {
    size += chunk.length;
    check(size <= limit, 413);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function checkClient(data, resource) {
  check(data.client_id === client && data.redirect_uri === callback && data.resource === resource);
}

function parameters(raw, resource, submit, guided) {
  check(raw.length <= limit, 413);
  const params = new URLSearchParams(raw);
  check(params.size === new Set(params.keys()).size);
  const data = Object.fromEntries(params);
  checkClient(data, resource);
  check(data.response_type === 'code' && (!params.has('response_mode') || data.response_mode === 'query'));
  check(data.code_challenge_method === 'S256' && base64url32(data.code_challenge));
  check(typeof data.state === 'string' && /^[ -~]{1,2048}$/.test(data.state));
  if (params.has('scope')) {
    const scopes = data.scope.split(' ');
    check(scopes.includes('trip:read') && scopes.every(scope => scope === 'trip:read' || scope === 'trip:propose'));
  }
  check(submit ? data.confirm === 'allow' : !params.has('confirm'));
  if (submit && guided) {
    check(typeof data.pairing === 'string' && /^[0-9a-f]{8}$/i.test(data.pairing));
    data.pairing = data.pairing.toUpperCase();
  } else check(!params.has('pairing'));
  return data;
}

const style = `
body { background: #f7f5ef; color: #173b35; font: 17px/1.5 system-ui, sans-serif; margin: 0; }
main { background: white; border: 1px solid #dcded5; border-radius: 20px; max-width: 28rem;
  margin: 6vh auto; padding: clamp(20px, 6vw, 36px); }
h1 { font: 38px/1.1 Georgia, serif; }
a { color: #12594e; }
input { box-sizing: border-box; padding: 12px; font: inherit; width: 100%; margin: 6px 0 18px; }
button { padding: 14px; border: 0; border-radius: 10px; background: #12594e; color: white;
  font: inherit; font-weight: bold; cursor: pointer; width: 100%; }
:focus-visible { outline: 3px solid #b85b2e; outline-offset: 3px; }`;

// The planner language can differ from the browser sending this request.
// Show the literal button names without passing any planner state to OAuth.
function setupNames(spanish, html = false) {
  const labels = { en: 'Assistant setup', es: 'Configurar asistente' };
  const languages = spanish ? ['es', 'en'] : ['en', 'es'];
  return languages.map(lang => html ? `<span lang="${lang}">${labels[lang]}</span>` : labels[lang]).join(' / ');
}

function page(res, data, guided, spanish) {
  // A Strict session cookie may be absent on the cross-site GET. Only the
  // same-origin form submission can use it and issue a code.
  const inputs = fields.filter(name => Object.hasOwn(data, name)).map(name => {
    const value = data[name].replaceAll('&', '&amp;').replaceAll('"', '&quot;')
      .replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    return '<input type="hidden" name="' + name + '" value="' + value + '">';
  });
  const label = spanish ? 'Conectar Claude' : 'Connect Claude';
  const setup = guided ? setupNames(spanish, true)
    : (spanish ? 'Chat remoto' : 'Remote chat');
  const link = '<a href="/" target="_blank" rel="noopener noreferrer">'
    + (spanish ? 'Abre el planificador' : 'Open the planner') + '</a>';
  const access = data.scope === 'trip:read'
    ? (spanish ? 'Claude puede leer los datos que elegiste.' : 'Claude can read the details you chose.')
    : (spanish ? 'Claude puede leer los datos que elegiste y proponer cambios si se lo permitiste.'
      : 'Claude can read the details you chose and propose changes if you allowed them.');
  const pair = guided ? `<label>${spanish ? 'Código de vinculación del viaje' : 'Trip pairing code'}
<input name="pairing" required minlength="8" maxlength="8" pattern="[0-9a-fA-F]{8}" autocomplete="off" spellcheck="false"></label>` : '';
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy', "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; "
    + "form-action 'self' " + callback + "; style-src 'sha256-" + hash(style, 'base64') + "'");
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.writeHead(200).end(`<!doctype html>
<html lang="${spanish ? 'es' : 'en'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${label} · Travel Planner</title><style>${style}</style></head>
<body><main><strong>Travel Planner · ${spanish ? 'Piloto privado' : 'Private pilot'}</strong>
<h1>${spanish ? '¿' : ''}${label}?</h1>
<p>${link} ${spanish ? 'en este navegador. Inicia sesión y abre el viaje que quieres compartir. Elige' :
    'in this browser. Sign in and open the trip you want to share. Choose'} <strong>${setup}</strong>.
${spanish ? 'Concede el acceso y vuelve aquí.' : 'Grant access and return here.'}</p>
<p>${access} ${spanish ? 'Solo tú puedes aprobar cambios en el planificador. Claude puede conservar los datos que reciba.'
    : 'Only you can approve changes in the planner. Claude may keep information it receives.'}</p>
<p>${spanish ? 'Continúa solo si iniciaste esta solicitud desde tu cuenta de Claude. Para cancelar, cierra esta pestaña.'
    : 'Continue only if you started this request in your own Claude account. To cancel, close this tab.'}</p>
<form method="post" action="/oauth/authorize">${inputs.join('')}${pair}
<button type="submit" name="confirm" value="allow">${label}</button></form></main></body></html>`);
}

export function createPilotConsent({ origin, db, session, authorization, exchangeKey, guided = false, now = Date.now }) {
  const site = new URL(origin);
  if (site.protocol !== 'https:' || origin !== site.origin || !base64url32(exchangeKey)
      || [session, authorization, now].some(fn => typeof fn !== 'function')) {
    throw new TypeError('Invalid pilot authorization configuration.');
  }
  const resource = origin + '/mcp';
  const expected = Buffer.from('Bearer ' + exchangeKey);
  const records = db.collection('pilotCodes');

  async function authorize(req, res) {
    check(req.headers.origin === origin, 403);
    const data = parameters(await read(req, 'application/x-www-form-urlencoded'), resource, true, guided);
    const member = await session(req);
    check(member?.token && member.expiresAt > now(), 403);
    let grant;
    try {
      grant = await authorization({ token: member.token, tripId: member.tripId, clientId: client,
        ...(guided && { pairing: data.pairing }) });
    } catch { throw new Rejected(403); }
    const { sub, binding, grant_id, client_id } = grant;
    check(client_id === client && ['trip:read', 'trip:read trip:propose'].includes(grant.scope), 403);
    const scope = !data.scope || data.scope.split(' ').includes('trip:propose') ? grant.scope : 'trip:read';
    const code = randomBytes(32).toString('base64url');
    const expired = await records.where('purgeAt', '<=', new Date(now())).limit(16).select().get();
    const batch = db.batch();
    for (const doc of expired.docs) batch.delete(doc.ref);
    const current = now();
    check(member.expiresAt > current, 403);
    batch.create(records.doc(hash(code)), {
      challenge: data.code_challenge, claims: { sub, binding, grant_id, client_id, scope },
      purgeAt: new Date(Math.min(current + 90000, member.expiresAt)),
    });
    await batch.commit();
    const redirect = new URL(callback);
    redirect.searchParams.set('code', code);
    redirect.searchParams.set('state', data.state);
    res.writeHead(303, { Location: redirect.href }).end();
  }

  async function redeem(req, res) {
    const provided = Buffer.from(req.headers.authorization ?? '');
    check(provided.length === expected.length && timingSafeEqual(provided, expected), 401);
    const raw = await read(req, 'application/json');
    let data;
    try {
      data = JSON.parse(raw);
      requireFields(data, ['code', 'code_verifier', 'client_id', 'redirect_uri', 'resource']);
    } catch { throw new Rejected(400); }
    // The private issuer sends a flat JSON object with plain ASCII strings.
    // Reject duplicate keys, including escaped spellings, before consumption.
    check(raw.replace(/\s/g, '') === JSON.stringify(data));
    checkClient(data, resource);
    const { code, code_verifier: verifier } = data;
    check(base64url32(code) && typeof verifier === 'string' && /^[\w.~\-]{43,128}$/.test(verifier));
    const ref = records.doc(hash(code));
    const claims = await db.runTransaction(async tx => {
      const record = (await tx.get(ref)).data();
      check(record?.purgeAt?.toMillis() > now() && record.challenge === hash(verifier, 'base64url'));
      tx.delete(ref);
      return record.claims;
    });
    res.writeHead(200).end(JSON.stringify(claims));
  }

  return async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const spanish = /^es(?:\b|[-,;])/i.test(req.headers['accept-language'] ?? '');
    const internal = req.url === '/oauth/redeem';
    const form = req.method === 'POST' && req.url === '/oauth/authorize';
    if (internal) res.setHeader('Content-Type', 'application/json; charset=utf-8');
    try {
      check(req.headers.host === site.host, 403);
      if (req.method === 'GET' && req.url.startsWith('/oauth/authorize?')) {
        return page(res, parameters(req.url.slice('/oauth/authorize?'.length), resource, false, guided), guided, spanish);
      }
      if (form) return await authorize(req, res);
      if (internal && req.method === 'POST') return await redeem(req, res);
      throw new Rejected(404);
    } catch (error) {
      const status = error instanceof Rejected ? error.status : 503;
      if (internal) return res.writeHead(status).end(JSON.stringify({ error: 'invalid_grant' }));
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      if (guided && form && status === 403) return res.writeHead(status).end(spanish
        ? `Inicia sesión en el planificador. Abre el viaje que quieres compartir y elige ${setupNames(spanish)}. Revisa el código de vinculación y vuelve a empezar desde Claude.`
        : `Sign in to the planner. Open the trip you want to share and choose ${setupNames(spanish)}. Check the pairing code and restart the connection from Claude.`);
      if (spanish) return res.writeHead(status).end(form && status === 403
        ? 'Inicia sesión y comprueba el acceso al viaje en el planificador. Vuelve a empezar desde Claude.'
        : 'No se pudo conectar Claude. Vuelve a empezar desde Claude.');
      res.writeHead(status).end(form && status === 403
        ? 'Sign in and grant access in the planner, then restart the connection from Claude.'
        : 'Could not connect Claude. Restart the connection from Claude.');
    }
  };
}
