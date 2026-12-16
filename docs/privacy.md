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
rejects binary files and links, and prints counts and categories. Review author and
committer metadata separately, including the identity used for new commits. Use a
private relay address. Untracked source, unreachable objects, remote-only refs, compressed
contents, personal names and disguised values need separate review. Pattern matching
cannot prove absence of private data.
