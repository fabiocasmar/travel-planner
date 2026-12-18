import { createHash } from 'node:crypto';
import { registerHooks } from 'node:module';
import { relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function checked(files, name) {
  if (!Object.hasOwn(files, name)) throw new Error('Unverified runtime module.');
  return files[name].raw;
}

// Register before importing any release code. Check the loader's actual
// source before Node evaluates it, including dynamic and transitive imports.
export function watchRuntime(directory, files) {
  const loaded = new Set();
  const hook = registerHooks({
    load(url, context, nextLoad) {
      if (url.startsWith('node:')) return nextLoad(url, context);
      if (!url.startsWith('file:')) throw new Error('Unverified runtime URL.');
      const name = relative(directory, fileURLToPath(url)).split(sep).join('/');
      // Installed packages have an independent checkout-specific lock check.
      if (name.startsWith('cloud/node_modules/')) return nextLoad(url, context);
      const expected = checked(files, name);
      const result = nextLoad(url, context);
      if (result.source == null || sha256(result.source) !== expected) {
        throw new Error('Unverified runtime source.');
      }
      loaded.add(name);
      return result;
    },
  });
  return () => {
    hook.deregister();
    return [...loaded].sort();
  };
}

function fingerprint(files, loaded) {
  const entries = [...new Set(loaded)].sort().map(name => [name, checked(files, name)]);
  if (!entries.length) throw new Error('Missing runtime evidence.');
  return sha256(JSON.stringify(entries));
}

export function runtimeEvidence(beforeFiles, afterFiles, before, after) {
  const beforeRuntime = fingerprint(beforeFiles, before);
  const afterRuntime = fingerprint(afterFiles, after);
  // The older host and the candidate run different phases. A different set
  // of imports alone cannot prove a code change in either release.
  const changedModules = [...new Set([...before, ...after])].sort()
    .filter(name => beforeFiles[name]?.content !== afterFiles[name]?.content);
  if (!changedModules.length || beforeRuntime === afterRuntime) {
    throw new Error('Exercise different runtime modules in the two checkouts.');
  }
  return { beforeRuntime, afterRuntime, changedModules };
}
