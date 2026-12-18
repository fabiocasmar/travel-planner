// Offline is the default. Only an explicit hosted run can import the CLI
// adapter. Diagnostics contain fixed instructions, never provider output.
import { readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';

function options(args) {
  const flags = new Map();
  for (let i = 0; i < args.length; i++) {
    const key = args[i];
    if (flags.has(key)) throw new Error();
    if (['--hosted', '--initial', '--with-remote'].includes(key)) flags.set(key, true);
    else if (['--global-config', '--vercel-cli'].includes(key) && isAbsolute(args[i + 1])) flags.set(key, args[++i]);
    else throw new Error();
  }
  const hosted = flags.has('--hosted');
  if (!hosted && flags.size) throw new Error();
  return { hosted, initial: flags.has('--initial'), remote: flags.has('--with-remote'), globalConfig: flags.get('--global-config'),
    vercel: flags.get('--vercel-cli') ?? 'vercel' };
}

async function audit(hosted) {
  const root = realpathSync(process.cwd());
  if (root !== realpathSync(fileURLToPath(new URL('../', import.meta.url)))) throw new Error();
  const { auditDistribution } = await import('./distribution.mjs');
  await auditDistribution(root, false);
  if (hosted) {
    const manifest = name => JSON.parse(readFileSync(join(root, 'cloud', name), 'utf8'));
    const lock = manifest('package-lock.json');
    for (const name of ['firebase-admin', 'firebase', 'jose']) {
      const pkg = 'node_modules/' + name;
      const installed = manifest(pkg + '/package.json');
      const pinned = lock.packages[pkg]?.version;
      if (typeof pinned !== 'string' || installed.name !== name || installed.version !== pinned) throw new Error();
    }
  }
}

async function read() {
  if (process.stdin.isTTY) throw new Error();
  let value = '';
  for await (const chunk of process.stdin.setEncoding('utf8')) {
    value += chunk;
    if (value.length > 16384) throw new Error();
  }
  return value;
}

export async function preflight(args, adapters = {}) {
  let stage = 'Choose offline mode with no options or use --hosted with the documented flags.';
  const checking = message => { stage = message; };
  try {
    const flags = options(args);
    checking('Check the clean checkout, pinned Node version, locked dependencies and default offline package in dist.');
    await (adapters.audit ?? audit)(flags.hosted);
    const offline = 'Offline distribution matches the clean checkout.';
    if (!flags.hosted) return { ok: true, report: offline + ' Hosted services not checked.' };

    // Native Windows CLI wrappers require shell execution. Keep direct
    // process invocation and stop before reading any private settings.
    if ((adapters.platform ?? process.platform) === 'win32') {
      return { ok: false, report: 'STOP. Run hosted checks on macOS, Linux or WSL using native tools in that environment.' };
    }
    checking('Supply the private expectation document on standard input. Check all identifiers, origins and chat settings.');
    const expected = JSON.parse(await (adapters.read ?? read)());
    const { verifyProviders } = await import('./installation-providers.mjs');
    await verifyProviders(expected, flags, checking, adapters);
    const scope = flags.remote ? 'Planner and separate issuer metadata checked.' : 'Planner metadata checked. Chat disabled.';
    const deployments = flags.initial
      ? 'Initial check. No rollback target for new sites. Record a baseline and repeat without --initial after deployment.'
      : 'Production aliases and ready rollback targets checked.';
    return { ok: true, report: [offline, 'Google identity, unlinked billing, Firestore, sign-in and owner binding checked.',
      'Vercel personal account, Hobby plan and variable metadata checked.', scope, deployments,
      'Manual checks remain for hidden values, identity policies, rules, quota, rollback compatibility and live access.'].join('\n') };
  } catch {
    return { ok: false, report: 'STOP. ' + stage };
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { ok, report } = await preflight(process.argv.slice(2));
  if (ok) console.log(report);
  else {
    console.error(report);
    process.exitCode = 1;
  }
}
