import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { privateCategories } from './privacy-rules.mjs';
import { parseTemplate } from '../src/domain/template.mjs';

const modules = [
  'i18n/language.mjs', 'i18n/planner.mjs', 'i18n/domain.mjs',
  'app.mjs', 'integrations/browser-uuid.mjs', 'domain/validation.mjs', 'domain/money.mjs', 'domain/template.mjs', 'domain/library.mjs', 'ui/views.mjs',
  'storage/trips.mjs', 'integrations/templates.mjs', 'domain/trips.mjs',
  'domain/visits.mjs', 'ui/visits.mjs',
  'domain/calendar.mjs', 'ui/calendar.mjs', 'ui/print.mjs',
  'domain/weather.mjs', 'ui/weather.mjs', 'storage/weather.mjs',
  'domain/copy-template.mjs', 'ui/copy-template.mjs',
  'domain/geography.mjs', 'domain/land.mjs', 'ui/map-canvas.mjs', 'ui/geographic-map.mjs',
  'domain/route-data.mjs', 'domain/routes.mjs', 'ui/routes.mjs', 'domain/today.mjs', 'domain/today-plan.mjs', 'ui/today.mjs',
  'domain/recovery.mjs', 'ui/recovery.mjs',
  'domain/proposals.mjs',
  'domain/quotes.mjs', 'ui/quotes.mjs',
  'domain/delay.mjs', 'ui/delay.mjs',
  'domain/alternatives.mjs', 'ui/alternatives.mjs', 'domain/scenarios.mjs', 'storage/scenarios.mjs', 'ui/scenarios.mjs',
  'domain/mcp-grant.mjs', 'ui/mcp.mjs',
  'domain/shortlist.mjs', 'storage/shortlist.mjs', 'ui/shortlist.mjs',
  'domain/reserved-stops.mjs', 'domain/reservations.mjs', 'ui/reservations.mjs',
  'domain/provider-review.mjs', 'ui/provider-review.mjs',
  'domain/import-reservations.mjs', 'ui/import-reservations.mjs',
  'domain/brief.mjs', 'ui/brief.mjs',
  'domain/history.mjs', 'ui/history.mjs',
  'domain/exchange.mjs', 'domain/receipts.mjs', 'domain/reconciliation.mjs', 'ui/reconciliation.mjs',
  'domain/ledger.mjs', 'ui/ledger.mjs',
  'domain/overview.mjs', 'ui/overview.mjs',
  'domain/forecast.mjs', 'ui/forecast.mjs',
  'domain/wrap-up.mjs', 'ui/wrap-up.mjs',
  'domain/journal.mjs', 'domain/travel-stats.mjs', 'storage/journal.mjs', 'ui/journal.mjs', 'ui/journal-recap.mjs',
  'domain/checklist.mjs', 'ui/checklist.mjs',
  'domain/ideas.mjs', 'ui/ideas.mjs',
  'domain/wishlist.mjs', 'ui/wishlist.mjs', 'storage/wishlist.mjs',
  'ui/proposals.mjs',
  'domain/transport.mjs', 'ui/transport.mjs',
  'domain/preferences.mjs', 'ui/preferences.mjs', 'storage/preferences.mjs',
  'ui/controls.mjs', 'ui/trips.mjs', 'ui/site.mjs',
];
// Only a private host can request these inputs. The standalone entry point
// has no switch that can turn on the network adapter.
const hostedAliases = new Map([
  ['ui/site.mjs', 'ui/hosted.mjs'],
  ['storage/journal.mjs', 'storage/cloud-journal.mjs'],
  ['storage/scenarios.mjs', 'storage/cloud-options.mjs'],
  ['storage/shortlist.mjs', 'storage/cloud-options.mjs'],
  ['storage/preferences.mjs', 'storage/cloud-preferences.mjs'],
  ['storage/wishlist.mjs', 'storage/cloud-wishlist.mjs'],
]);
const hostedModules = new Set([
  'ui/street-map.mjs', 'i18n/shared.mjs', 'i18n/owner.mjs', 'ui/draft-fields.mjs',
  'domain/assistant.mjs', 'ui/owner-assistant.mjs', '../cloud/sync/client.mjs', '../cloud/sync/remote-chat.mjs',
  'storage/cloud-drafts.mjs', 'ui/drafts.mjs', 'ui/owner-conflicts.mjs', 'domain/owner-conflicts.mjs',
  'storage/cloud-usage.mjs', 'ui/cloud-usage.mjs', 'ui/cloud-trash.mjs', 'ui/itineraries.mjs', 'ui/hosted-weather.mjs', 'storage/cloud-cache.mjs',
  ...hostedAliases.values(), 'storage/cloud.mjs', 'storage/cloud-private.mjs',
  '../cloud/sync/offline.mjs',
  '../cloud/sync/activity.mjs', '../cloud/sync/polls.mjs', '../cloud/sync/invitations.mjs', '../cloud/sync/payments.mjs', '../cloud/sync/itinerary.mjs',
]);
const assets = ['index.html', 'icon.svg', 'landscape.svg', 'styles.css'];
// The first entry remains the named, priced example. No directory scan:
// every companion is explicitly allowed and pinned by the release audit.
export const examplePaths = Object.freeze([
  'examples/new-york/template.json',
  'examples/harbor/template.json',
  'examples/highlands/template.json',
]);

// Review new literals here and in the final bundle, before writing anything.
function checkCore(text) {
  const fixedValues = [
    /\b(?:new[ _-]?york|nyc|central park|brooklyn bridge|midtown|bryant park)\b/i,
    /\b(?:city|destination|placeName|latitude|longitude|timeZone|account(?:Id)?|userId|email|projectId|apiKey)["']?\s*[:=]\s*["'`\d-]/i,
    /\b\d{4}[-/]\d{1,2}[-/]\d{1,2}\b/,
  ];
  if (privateCategories(text).length || fixedValues.some(pattern => pattern.test(text))) {
    throw new Error('Hardcoded destination, account or date in client.');
  }
  return text;
}

export async function buildClient(directory, { withExample = false, hosted = false, write = true, verifyInput } = {}) {
  if (hosted && withExample) throw new Error('Hosted builds exclude examples.');
  const root = realpathSync(directory);
  const src = join(root, 'src');
  function read(name) {
    const path = join(root, name);
    if (realpathSync(path) !== path) throw new Error('Linked build input.');
    const bytes = readFileSync(path);
    verifyInput?.(relative(root, path).split(sep).join('/'), bytes);
    return bytes.toString('utf8');
  }
  const files = new Map();
  files.set('LICENSE', checkCore(read('LICENSE')));
  for (const name of assets) files.set(name, checkCore(read('src/ui/' + name)));

  const result = await build({
    absWorkingDir: root, entryPoints: ['src/app.mjs'], bundle: true, write: false,
    inject: ['src/integrations/browser-uuid.mjs'], tsconfigRaw: {},
    format: 'iife', platform: 'browser', logLevel: 'silent', target: 'es2022',
    plugins: [{
      name: 'client-inputs',
      setup(builder) {
        if (hosted) builder.onResolve({ filter: /\.mjs$/ }, ({ importer, path, resolveDir }) => {
          // The shared endpoint serves this allowlisted module at /shared/transport.mjs.
          if (importer === join(root, 'cloud/sync/itinerary.mjs') && path === './transport.mjs') {
            return { path: join(src, 'domain/transport.mjs') };
          }
          // The shared controls also run under the shared host, which
          // mounts the same language module at /shared/i18n/language.mjs.
          if (path === './i18n/language.mjs' &&
              ['invitations', 'payments', 'activity', 'polls', 'itinerary', 'remote-chat'].some(name => importer === join(root, 'cloud/sync/' + name + '.mjs'))) {
            return { path: join(src, 'i18n/language.mjs') };
          }
          if (!importer || (!relative(src, importer).split(sep).join('/').startsWith('ui/') && importer !== join(src, 'app.mjs'))) return;
          const replacement = hostedAliases.get(relative(src, join(resolveDir, path)).split(sep).join('/'));
          if (replacement) return { path: join(src, replacement) };
        });
        // Resolve the remaining relative imports directly. Ambient package
        // aliases and compiler settings must not change the reviewed graph.
        builder.onResolve({ filter: /.*/ }, ({ importer, path, resolveDir }) => {
          if (importer && !path.startsWith('./') && !path.startsWith('../')) throw new Error('Unlisted client module.');
          return { path: resolve(resolveDir, path) };
        });
        builder.onLoad({ filter: /.*/ }, ({ path }) => {
          const name = relative(src, path).split(sep).join('/');
          if (!modules.includes(name) && !(hosted && hostedModules.has(name))) throw new Error('Unlisted client module.');
          return { contents: checkCore(read('src/' + name)), loader: 'js' };
        });
      },
    }],
  });
  files.set('app.js', checkCore(result.outputFiles[0].text));

  const included = withExample && existsSync(join(root, examplePaths[0]));
  if (included) {
    const templates = [];
    for (const path of examplePaths) {
      if (!existsSync(join(root, path))) continue;
      const text = read(path);
      if (Buffer.byteLength(text) > 1024 * 1024 || privateCategories(text).length) {
        throw new Error('Private data or oversized example.');
      }
      const data = parseTemplate(text);
      if (data.schemaVersion !== (path === examplePaths[0] ? 1 : 3)) throw new Error('Unexpected example version.');
      templates.push(data);
    }
    // Classic scripts load from disk without a server or cross-origin fetch.
    // JSON escapes can hide a private label in the input. Check the exact
    // script after decoding every example and before changing the output.
    const script = 'document.currentScript.templates = ' + JSON.stringify(templates) + ';\n';
    if (privateCategories(script).length) throw new Error('Private data in a decoded example.');
    files.set('example.js', script);
  }
  files.set('index.html', files.get('index.html')
    .replace('{{example}}', String(included))
    .replace('{{exampleLabel}}', included ? 'View New York example' : ''));

  if (hosted) {
    files.set('index.html', files.get('index.html')
      .replace('data-storage="local"', 'data-storage="cloud"')
      .replace("default-src 'none';", "default-src 'none'; manifest-src 'self'; worker-src 'self'; connect-src 'self' https://tile.openstreetmap.org https://api.open-meteo.com/v1/forecast;")
      .replace('Local mode', 'Cloud'));
    files.set('styles.css', files.get('styles.css') + '\n' + checkCore(read('src/ui/hosted.css')));
    return files;
  }
  if (!write) return files;
  const output = join(root, 'dist');
  rmSync(output, { force: true, recursive: true });
  mkdirSync(output);
  for (const [name, content] of files) writeFileSync(join(output, name), content);
  return included;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length && args[0] !== '--with-example')) {
    console.error('Unsupported configuration. Use npm run build [-- --with-example].');
    process.exitCode = 1;
  } else {
    try {
      const included = await buildClient(fileURLToPath(new URL('../', import.meta.url)), {
        withExample: args.length === 1,
      });
      if (args.length && !included) console.warn('Example unavailable. Built the empty client.');
      console.log('Open dist/index.html' + (included ? ' with optional preview.' : '.'));
    } catch {
      console.error('Build failed. Check allowed inputs, fixed values and the template format.');
      process.exitCode = 1;
    }
  }
}
