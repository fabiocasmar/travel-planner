import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { buildSync } from 'esbuild';
import { privateCategories } from './privacy-rules.mjs';

export function buildGoogleLogin(root) {
  const entry = 'cloud/google-start.mjs';
  const path = join(realpathSync(root), entry);
  if (realpathSync(path) !== path || privateCategories(readFileSync(path, 'utf8')).length) {
    throw new Error('Invalid Google login entry.');
  }
  const result = buildSync({
    absWorkingDir: realpathSync(root), entryPoints: [entry], bundle: true, write: false, metafile: true,
    format: 'esm', platform: 'browser', target: 'es2022', minify: true, legalComments: 'eof',
  });
  for (const file of Object.keys(result.metafile.inputs)) {
    if (file === entry || file.startsWith('cloud/node_modules/')) continue;
    if (!['src/i18n/language.mjs', 'src/i18n/login.mjs'].includes(file)) throw new Error('Unlisted login input.');
    const source = join(realpathSync(root), file);
    if (realpathSync(source) !== source || privateCategories(readFileSync(source, 'utf8')).length) {
      throw new Error('Invalid language resource.');
    }
  }
  return result.outputFiles[0].text;
}
