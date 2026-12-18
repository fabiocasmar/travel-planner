import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildClient } from './build.mjs';
import { pilotCases } from './pilot-fixtures.mjs';
import { privateCategories } from './privacy-rules.mjs';
import { toBackup } from '../src/domain/trips.mjs';

const digest = text => "'sha256-" + createHash('sha256').update(text).digest('base64') + "'";
const panel = `<aside id="route-check" class="wrap" data-result="loading" aria-live="polite">
  <span class="eyebrow">Waterfront walk · Phone check</span>
  <h2>Checking the route…</h2>
  <strong></strong><p>Keep this page open. No directions will be sent.</p>
  <button type="button" hidden>Check again after reload</button>
  <details hidden><summary>Show walking links</summary><ol></ol></details>
</aside>`;
const css = `
body > #route-check ~ main { visibility: hidden; }
#route-check { padding-block: 14px; scroll-margin-top: 64px; }
#route-check h2 { font-size: 26px; margin-block: 6px; }
#route-check p { margin: 6px 0 10px; font-size: 15px; }
#route-check li { font-size: 15px; padding-block: 6px; }
#route-check[data-result="failed"] { color: #872f21; }
#day-map + small { margin-bottom: 12px; }
.agenda #route-check { width: 100%; }
a { -webkit-touch-callout: none; }
`;

// Keep this one-file rehearsal separate from dist and the runtime allowlist.
// Inline only the default client, its reviewed icons and one synthetic backup.
export async function buildRouteCheck(root) {
  await buildClient(root);
  const read = name => readFileSync(join(root, 'dist', name), 'utf8');
  const trial = readFileSync(new URL('./route-check.browser.js', import.meta.url), 'utf8');
  const fixture = JSON.stringify(toBackup(pilotCases()['long-route'])).replaceAll('<', '\\u003c');
  const script = read('app.js') + '\n;\n' + trial + '\nrunRouteCheck(' + fixture + ');';
  const styles = read('styles.css') + css;
  if (/<\/script/i.test(script) || /<\/style/i.test(styles)) throw new Error('Unsupported inline content.');
  const policy = "default-src 'none'; img-src data:; script-src " + digest(script)
    + '; style-src ' + digest(styles) + "; base-uri 'none'; form-action 'none'";
  let html = read('index.html')
    .replace(/content="default-src [^"]+"/, 'content="' + policy + '"')
    .replace('<title>My trips · Travel Planner</title>', '<title>Waterfront walk · Phone check</title>')
    .replace('<link rel="stylesheet" href="./styles.css">', () => '<style>' + styles + '</style>')
    .replace('<script defer src="./app.js"></script>', '<meta http-equiv="x-dns-prefetch-control" content="off">')
    .replace(/<body\b[^>]*>/, tag => tag + panel);
  for (const icon of ['icon.svg', 'landscape.svg']) {
    html = html.replaceAll('./' + icon, 'data:image/svg+xml;base64,' + Buffer.from(read(icon)).toString('base64'));
  }
  // Keep substitutions out of the script so its content still matches the policy hash.
  html = html.replace('</body>', () => '<script>' + script + '</script>\n</body>');
  if (!html.includes(panel) || privateCategories(html).length || !html.includes(policy)) throw new Error('Check the trial package.');
  const parent = join(root, '.private');
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  const output = join(mkdtempSync(join(parent, 'phone-route-')), 'route-check.html');
  writeFileSync(output, html, { mode: 0o600, flag: 'wx' });
  return output;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('../', import.meta.url));
  console.log(relative(root, await buildRouteCheck(root)));
}
