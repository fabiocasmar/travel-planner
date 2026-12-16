# Source and package review

Keep this repository private during preparation. Treat the existing product prototype,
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
   The normal source check also reports how many commits have an author or committer
   outside the GitHub relay domains. The publication check fails on those records.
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
