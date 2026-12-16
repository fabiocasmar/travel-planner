import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const sample = {
  schemaVersion: 1, kind: 'itinerary-template', exampleOnly: true,
  title: 'One afternoon', currency: 'JPY',
  days: [{ offset: 0, area: 'Waterfront', stops: [
    { kind: 'visit', name: 'Harbor', estimateMinor: 50 },
    { kind: 'meal', name: 'Snack', estimateMinor: 0 },
  ] }],
};

export function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), 'planner-client-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(new URL('../LICENSE', import.meta.url), join(root, 'LICENSE'));
  cpSync(new URL('../src', import.meta.url), join(root, 'src'), { recursive: true });
  const example = join(root, 'examples/new-york/template.json');
  function putExample(value) {
    mkdirSync(join(root, 'examples/new-york'), { recursive: true });
    writeFileSync(example, JSON.stringify(value));
  }
  return { root, dist: join(root, 'dist'), example, putExample };
}
