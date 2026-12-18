import { isUtf8 } from 'node:buffer';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { sha256 } from './runtime.mjs';

const roots = ['cloud', 'src', 'scripts', '.gitattributes'];
const blob = (algorithm, bytes) => createHash(algorithm).update('blob ' + bytes.length + '\0').update(bytes).digest('hex');

// Do not run status, diff or hash-object with filters. Compare the index
// directly to HEAD, then check every working file, including skipped entries.
function trackedFiles(git) {
  const index = git('ls-files', '-z', '--stage', '--others', '--exclude-standard', '--', ...roots);
  const pending = new Set(index.split('\0').filter(Boolean));
  const files = new Map();
  for (const entry of git('ls-tree', '-rz', 'HEAD', '--', ...roots).split('\0').filter(Boolean)) {
    const tab = entry.indexOf('\t');
    const [mode, kind, oid] = entry.slice(0, tab).split(' ');
    const name = entry.slice(tab + 1);
    if (kind !== 'blob' || !mode.startsWith('100') || !pending.delete(mode + ' ' + oid + ' 0\t' + name)) {
      throw new Error();
    }
    files.set(name, { mode, oid });
  }
  if (pending.size || !files.has('cloud/private-host.mjs') || !files.has('cloud/firestore.rules')) throw new Error();
  return files;
}

function checkoutPolicy(git, files) {
  const attributes = ['text', 'eol', 'crlf', 'filter', 'ident', 'working-tree-encoding'];
  const values = git('check-attr', '--cached', '-z', ...attributes, '--', ...files.keys()).split('\0');
  for (let i = 0; i < values.length - 1; i += 3) files.get(values[i])[values[i + 1]] = values[i + 2];
  const auto = git('config', '--get', '--default', 'false', 'core.autocrlf').toLowerCase();
  const eol = git('config', '--get', '--default', 'native', 'core.eol').toLowerCase();
  const crlf = eol === 'crlf' || (eol === 'native' && process.platform === 'win32');
  return file => {
    if (file.text === 'unset' || file.crlf !== 'unspecified') return false;
    if (file.eol !== 'unspecified') return file.eol === 'crlf';
    if (['true', 'yes', 'on', '1'].includes(auto)) return true;
    return auto !== 'input' && crlf && ['set', 'auto'].includes(file.text);
  };
}

function verifyBytes(bytes, algorithm, file, permitsCRLF) {
  for (const attr of ['filter', 'ident', 'working-tree-encoding']) {
    if (!['unset', 'unspecified'].includes(file[attr])) throw new Error();
  }
  const raw = sha256(bytes);
  const lf = bytes.includes('\r\n') ? Buffer.from(bytes.toString('latin1').replaceAll('\r\n', '\n'), 'latin1') : bytes;
  const exact = blob(algorithm, bytes) === file.oid;
  if (!exact) {
    // Only reverse a complete LF-to-CRLF checkout of ordinary text. A lone
    // CR, mixed endings, custom transformation or changed byte must fail.
    if (!permitsCRLF(file) || lf === bytes || !isUtf8(bytes) || bytes.includes(0) || lf.includes(13)
        || !Buffer.from(lf.toString('latin1').replaceAll('\n', '\r\n'), 'latin1').equals(bytes)
        || blob(algorithm, lf) !== file.oid) throw new Error();
  }
  const content = lf === bytes ? raw : sha256(lf);
  return { raw, content, committed: exact ? raw : content };
}

export function runtimeFiles(directory, git) {
  const tracked = trackedFiles(git);
  const permitsCRLF = checkoutPolicy(git, tracked);
  const algorithm = git('rev-parse', '--show-object-format');
  const modes = git('config', '--bool', '--get', '--default', 'true', 'core.filemode') === 'true';
  const files = {};
  let rules;
  for (const [name, file] of tracked) {
    const path = join(directory, name);
    const stat = lstatSync(path);
    if (!stat.isFile() || realpathSync(path) !== path) throw new Error();
    if (modes && Boolean(stat.mode & 0o100) !== (file.mode === '100755')) throw new Error();
    const { raw, content, committed } = verifyBytes(readFileSync(path), algorithm, file, permitsCRLF);
    if (name === 'cloud/firestore.rules') rules = committed;
    if (!name.endsWith('.mjs') || /^cloud\/(?:tests\/|rehearsal\/|test\.mjs$)/.test(name)) continue;
    if (!/^(?:cloud|src|scripts)\/[a-zA-Z0-9_./-]+\.mjs$/.test(name)) throw new Error();
    files[name] = { raw, content };
  }
  return { files, rules };
}
