# Source and package review

Prepare candidate releases in an isolated workspace. Treat the existing product prototype,
fictional template and reconstructed development samples as reference material.
None is a runtime dependency. Keep the separate guide, its deployment and history intact.

## Extraction record

Only two small checks from the reviewed storage source were adapted in
[`validation.mjs`](../src/domain/validation.mjs). Stable record keys have a bounded
alphabet and reject unsafe object keys. Required text has a field-specific length limit
and cannot be blank. Errors contain no input values.

The rest of that source binds data to a fixed trip, day limit, payer list and currency
assumptions. Its backups, UI, map and pricing defaults are unsuitable for a general
planner. No data, assets, configuration, generator, tests or service bindings were imported.

## Before packaging

1. Review the diff and explicitly stage only intended source. Inspect file names, text,
   dependencies and defaults. Exclude personal tests, local paths, exports, documents,
   receipts, credentials, service settings, logs and generated copies. Ignore rules are
   only a convenience.
2. Run `node --test tests/privacy.test.mjs tests/validation.test.mjs`. Temporary repositories
   exercise invented addresses and booking codes, including a value removed from the tip.
3. Run `node scripts/privacy.mjs` from the full repository root. Pass extracted package
   directories as extra arguments to check **all** their contents, including untracked files.
   For example, run `node scripts/privacy.mjs dist` after a client build.
4. For publication, require a successful `node scripts/privacy.mjs --metadata dist`.
   The owner approved preserving the original author attribution of nine historical
   merges. The [review list](../scripts/audit-git.mjs) matches complete commit IDs.
   The audit reports those separately and checks their contents as usual. All other
   direct author addresses, direct committers and direct taggers block publication.
   A hosted merge can introduce its own author address. Explicitly select a verified
   private relay when merging and check the resulting commit. Never rewrite shared
   history to change old identities without the owner's approval.
5. Repeat on a clean clone. Stop on findings (exit 1) or incomplete inspection (exit 2).
   Review locally by scope and category. Never paste matches into reports or logs.
   Escalate historical findings privately before sharing or changing any history.

The check covers working copies of tracked files, the index, file versions and commit
messages reachable from all local refs. It checks names and text for common indicators,
rejects links and unapproved binaries, and prints counts and categories. Review author and
committer metadata separately, including the identity used for new commits. Use a
private relay address. Untracked source, unreachable objects, remote-only refs, compressed
contents, personal names and disguised values need separate review. Pattern matching
cannot prove absence of private data.

### Original Git objects

Run the audit at the root of a clean checkout with full local history.
A linked worktree is supported when its repository has its own complete
object store and activity can pause across all worktrees. Otherwise,
use an independent full clone with its own refs and object store.

Every audit command disables Git object replacement and ignores
legacy grafts. The scanner still walks the original commits and checks
their identities when it reports replacement references or grafts. These
findings block even a private distribution report. A locally substituted
view cannot remove the original content from a published branch.

Keep the normal object directory and index. A repository, graft,
replacement namespace or object directory override blocks the audit.
A symlink at the object directory or an alternate object store makes
the inspection incomplete. The distribution check repeats these safeguards
before and after comparing the staged client to the committed source.
Use a clean checkout to resolve a local overlay. Never modify shared refs
or rewrite history as part of this check.

### Commit message encodings

The scanner reads the original commit object. It separates the headers,
including any embedded annotated tag, from the message. A legacy author
name does not change how the message is decoded. The tag retains its
own UTF-8 bytes. The Git identity checks still apply independently.

An undeclared message must be UTF-8. The scanner also accepts a single
explicit encoding such as ISO-8859-1, ASCII, Windows-1252 or a supported
canonical Node decoder name with strict error handling. It does not
guess an encoding or trust a local Git display setting. If a legacy
message is also valid UTF-8, both readings are checked. UTF-16 and
user-defined mappings are unsupported. Ordinary files and packages
still require UTF-8 except for reviewed documentation captures.

A binary message, a malformed or repeated declaration, or an unsupported
encoding blocks distribution and publication. The diagnostic gives a
short commit ID and a fixed category. Inspect the original object only
in a private environment. Confirm the declared encoding and tool support
before rerunning. Keep unresolved findings private and do not rewrite
shared history to clear the check.

## Reviewed documentation captures

Only `docs/screenshots/start.png` and `docs/screenshots/day-plan.png` have a
binary exception in source. Each exact path must match its reviewed SHA-256
digest in [the scanner](../scripts/privacy.mjs). The rule applies to tracked
files, the index and reachable history. Only the history check also accepts
the earlier reviewed day view at its exact path. Copying a file elsewhere, replacing
one byte or appending metadata fails the check. Packages have no such
exception, even with identical paths and bytes.

To reproduce the images with the project's installed Chromium, run
`node scripts/screenshots.mjs` from the checkout. It creates a fresh offline
profile, builds the default client from local source, adds a fictional itinerary
and payment through the UI and reloads the saved trip. It rejects unexpected
resources and PNG chunks outside a short image and color list. Candidate files
and hashes appear under a new ignored `.private/screenshots-*` directory. The
script never changes tracked images or the reviewed digests.

Before accepting new documentation images, inspect every pixel at full size
for personal data, account information, browser chrome and local paths. Have a
second reviewer check the files and the matching digest changes. Different
fonts and browser versions can affect rendering. Never approve an image based
on a path, generation script or filename alone. Keep prior reviewed digests
valid for historical versions. Review the historical scan if images change.

Run `node --test tests/privacy.test.mjs` to exercise working tree, staging,
history and package rejection. Use a full repository for the final audit.

## Private distribution audit

Prepare the exact standalone client in a clean checkout with full local history,
the pinned Node version and locked build tools. Use a separate clean checkout
of the same revision for each variant. A build replaces that checkout's dist
directory. Run only the selected variant there. Preserve each directory
in place until handoff. Keep its report in a separate private location.

For the standard client, run the following in the first checkout.

```sh
npm ci --no-audit --no-fund
npm run build
npm run audit:distribution
```

For the example client, run the following in the second checkout.

```sh
npm ci --no-audit --no-fund
npm run build -- --with-example
npm run audit:distribution -- --with-example
```

Pause Git activity across the entire shared repository during each
audit, including sibling worktrees and background fetches. Commits,
checkouts, tags and updates to the shared stash can change the history
or references under review. For example, a stash in a sibling worktree
can invalidate a run even when the client files have identical bytes.

The source check binds the package to the commit captured before the
history walk. The strict metadata and distribution checks compare that
commit, local refs and the original commit identity records again before
success. If an update interrupts an audit, wait for changes to finish
and rerun from the intended revision. No commit identities are printed.

At handoff rerun only the matching audit command in each checkout. Compare
each distribution digest and file list with that variant's original report.

The report includes the exact source commit, Node and esbuild versions and,
for the optional variant, all three reviewed example paths and SHA-256
digests in `examples`. The original New York digest also remains in
`exampleSha256`. The audit rejects a different Node or esbuild version,
a missing or changed example input and a dirty checkout. Review source
changes and the relevant digest together before updating a pin.
Every tracked file is compared directly with its Git object, including
entries with index flags that can hide edits from the usual status check.
The audit also verifies the path and bytes of each actual input against
the same commit. This covers the Node pin, license, both lockfiles,
dependency inventory, assets, bundled modules and any selected example.
Ignoring a previously tracked input cannot substitute a local copy.

The audit checks the first-party build and review tools too. It compares
the builder, distribution checker, Git audit, privacy CLI and rules,
template parser and validation helper with the same commit. A separate
operator checkout must supply byte-identical tools. Start with trusted
source and locked dependencies. Keep both checkouts unchanged throughout.
An audit cannot establish the trustworthiness of its own implementation
or a modified runtime. Review the scripts and installation independently.
Unrelated ignored files stay outside the package.

The audit reads the staged client directory without replacing any files.
It compares every byte to an independent in-memory build with the same
options, rejects unexpected entries, checks the project license and both
lockfiles, and reports the exact file list, byte counts and SHA-256
digests. Its distribution digest covers the UTF-8 JSON serialization
of that sorted list. The inventory digest identifies the reviewed license report. The JSON also
lists the excluded materials and counts commits and annotated tags with
identity advisories. It never includes the underlying names or addresses.
Use only a successful run. Keep the artifact unchanged and compare the digests
again at handoff. These digests describe the unpacked standalone files.
A private hosting package has its own separate digest and dependency inventory.

### Distribution exclusions

Only the listed client files belong in this distribution. The JSON report
records these exclusions.

- Git history
- Git metadata
- Hosting configuration
- Server dependencies
- Documentation images
- Credentials
- Issue and PR text
- Actions logs

Git metadata includes author addresses and tags. Documentation images
include screenshots. The owner's selected GitHub handle remains in the
MIT notice. The audit never rewrites history. The publication check rejects
unreviewed direct identities even when a standalone package is clean.

### Review before any visibility change

- Refresh the authorized refs and check that the checkout has complete history.
  The scanner includes local ref names, annotated tag messages, tagger names
  and raw tagger email policy. It checks the original tag embedded in a
  merge commit even after the corresponding tag ref is removed. A tag
  present in both locations contributes only one identity advisory.
  This scan does not validate cryptographic signatures. Review other
  nonstandard commit headers manually. It also scans files in direct tree refs and
  individual blob refs outside the commit graph. Review names
  and commit, branch and tag context manually too.
- Review repository settings, descriptions, topics, releases and assets, issue
  and PR bodies, comments, attachments, screenshots and discussions in the
  private repository. Inspect retained Actions output, artifacts and caches
  for identity or configuration exposure. Check external links and visibility.
  Record the reviewer, revision, reviewed surfaces, date and exclusions privately.
  Mark unavailable items unresolved and avoid collecting copies of private data.
- Resolve disclosure concerns and secure authorization before any public change.
  A clean package result never approves source publication or completes a
  manual review. Recheck after new activity. Keep all hosted resources private.
