# Versioning and release checks

## v1.0.0-rc.1

This is the first source candidate. Its [history](release-history.md) maps
the original work to task specifications and validation notes. Milestones
show when work was planned. A release tag identifies the actual source.
Each GitHub release uses the same version as the package with a leading
`v`. A release candidate is a prerelease and may still change.

## Verify a download

Download the chosen client ZIP and `SHA256SUMS` from the same release.
On macOS run `shasum -a 256 path/to/archive.zip`. On Linux use
`sha256sum path/to/archive.zip`. Compare the complete hexadecimal value
with the line for that filename. Stop on any difference. A checksum
detects corruption. Verify the source and release owner separately.

On a computer with a full clone, reproduce all three ZIPs from the selected
tag using the checks below. GitHub's automatically generated source
archives contain the project files. The client ZIPs contain runnable
browser files. Keep the ZIPs separate and extract each into a new folder.

## Reproduce a candidate

Use a fresh full checkout and the Node version in `.nvmrc`. Install
Java 21 and Poppler. Install the browser system libraries if needed.
The first run may need network access for the pinned tools and emulator.
Use fictional data. No cloud account or AI subscription is necessary.

```sh
npm ci --no-audit --no-fund
npm ci --prefix cloud --ignore-scripts --no-audit --no-fund
npx --no-install playwright-core install chromium webkit
pdftotext -v
npm run verify
npm run test:mobile
npm run test:cloud
node scripts/privacy.mjs --metadata dist
npm run package:private
npm run check:package
npm run build:demo
npm run audit:demo
```

Require each command to succeed with no failed, skipped or pending tests.
The packager writes to a new directory under `.private/` and refuses to
replace an existing package. Keep the manifest for local verification.
The release includes the standard planner, the example edition, the guided
demo and their checksums. Do not attach server files, internal records or hosting settings.
The package's `private` flag prevents accidental npm publication.

The [private candidate contract](release-checklist.md) describes the
original installation and its independently reviewed history. Its
`check:release` and `verify:release` commands require the original installation
revision and its private evidence. A standalone source checkout cannot recreate
those records. Never invent records or change that check to bypass it.

## Prepare the release assets

After `npm run check:package`, run this from the same clean checkout.
It checks the archives against the committed source again and stages just
the three ZIPs and a standard `SHA256SUMS` file in a **new** directory.
Keep `manifest.json` private. Adding files to the verified package
directory would invalidate its exact file list.

```sh
node --input-type=module <<'NODE'
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { demoArchive, privatePackages } from './scripts/release-packages.mjs';

const { manifest, directory } = await privatePackages(process.cwd());
const stem = 'travel-planner-' + manifest.version;
const names = [stem + '.zip', stem + '-example.zip'];
assert.deepEqual(manifest.packages.map(entry => entry.name), names);
const assets = manifest.packages.map(({ name, sha256 }) => {
  const bytes = readFileSync(join(directory, name));
  assert.equal(createHash('sha256').update(bytes).digest('hex'), sha256);
  return { name, sha256, bytes };
});
const demo = await demoArchive(process.cwd(), manifest.revision);
assets.push({ name: stem + '-demo.zip', bytes: demo,
  sha256: createHash('sha256').update(demo).digest('hex') });
const out = mkdtempSync(join('.private', 'assets-'));
const write = (name, bytes) =>
  writeFileSync(join(out, name), bytes, { flag: 'wx', mode: 0o600 });
for (const asset of assets) write(asset.name, asset.bytes);
write('SHA256SUMS', assets.map(a => a.sha256 + '  ' + a.name + '\n').join(''));
console.log(out);
NODE
```

Change into the printed directory and run `shasum -a 256 -c SHA256SUMS`
on macOS or `sha256sum -c SHA256SUMS` on Linux. All three files must pass.
Compare the two planner hashes with the independently reviewed manifest.
Compare the extracted demo files with the six audited files in `dist-demo`.
Upload only the three ZIPs and `SHA256SUMS`. After upload, download all
four to a different empty directory and repeat the checks against
the same trusted values. Keep the source tag and release assets unchanged.

## Track each future release

1. Choose a target milestone and add the relevant issues. For each change,
   link the PR to the issue. Use `Related to #N` during work. Use
   `Closes #N` once the issue meets all acceptance criteria.
2. Under **Unreleased** in the [changelog](../CHANGELOG.md), add the
   user-visible change and links to the issue and PR. If work slips,
   move the issue to the next milestone and leave the earlier release intact.
3. Review a release PR. Synchronize the package version, lockfile, release
   notes, support policy, packaging checks, version headings and fixtures.
   Retain historical entries. Keep a new version's checks separate from
   the original private contract. The initial archive builder is pinned to
   this candidate and requires a reviewed update for any new version.
4. Verify the reviewed commit and both packages. Complete the
   [privacy checklist](privacy.md) for source, Git metadata and GitHub
   surfaces. Record the exact commit and the independent review decision.
   Stop if any check is incomplete.
5. Create an annotated tag on that exact commit with a GitHub relay email.
   Inspect it and repeat the metadata scan on a fresh clone containing
   the tag. Never move a published tag. Publish the GitHub release against
   that tag with verified checksums, label candidates as prereleases and
   link the milestone. Verify public downloads before closing the milestone.
   Deployment and publication are separate decisions.

Use the [Semantic Versioning](https://semver.org/) conventions. Use the
next release candidate for another evaluation build. Promote to 1.0.0
after backup compatibility, installation, accessibility and supported
workflows are confirmed and remaining release blockers are resolved.
After 1.0.0, use patch versions for compatible fixes, minor versions for
compatible features and major versions for breaking changes to supported
interfaces. Never backdate tags to match a planning milestone.
