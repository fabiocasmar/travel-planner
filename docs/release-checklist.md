# Private candidate checklist

This is the historical private installation contract. Its evidence files
stay with the operator. The repository retains the original Git history. For a source release use the
[public verification steps](versioning.md). A public tag grants no hosted access.

The original private review of **1.0.0-rc.1** recorded a separate
[decision](release-status.json) for the private installation, its Git
history and its evidence. That decision granted no publication rights.
The source release follows its own review and versioning procedure.

## Prepare and reproduce the private files

1. Use a full, clean, trusted checkout of the exact reviewed commit. Keep
   Git activity paused. Install the Node version in `.nvmrc`. Start from
   the [private installation guide](private-installation.md) for the
   hosted configuration, browser tools and rollback prerequisites. Keep
   the development server, optional sandbox and private host out of the
   standalone archives.
2. Run the following from the repository root. A prepared npm cache
   permits `npm ci --offline --no-audit --no-fund`.

```sh
npm ci --no-audit --no-fund
npm run build
npm run audit:distribution
npm run package:private
npm run check:package
```

3. Find the files in the ignored directory
   `.private/travel-planner-1.0.0-rc.1-<full-commit>/`. The packager
   refuses to overwrite an existing candidate. If a run stops partway,
   isolate the incomplete output and investigate before starting over.
   Keep the manifest outside both ZIP files.

| File | Private contents |
| --- | --- |
| `travel-planner-1.0.0-rc.1.zip` | Empty standalone client and MIT notice |
| `travel-planner-1.0.0-rc.1-example.zip` | Same client plus the three reviewed itinerary templates in one `example.js` |
| `manifest.json` | Commit, Git tree, private version, two archive hashes and byte counts, and the audit of every client file, tool version and license inventory |

4. Record the three SHA-256 digests separately. Inspect both ZIPs with
   `unzip -t`. Extract each into a separate empty directory. Keep the files
   together, disconnect the network and open each `index.html`. The
   [walkthroughs](../README.md#try-the-walkthroughs) work in both languages.
   The standard client must start empty without examples. Check the three
   source paths and digests in the optional package's `distribution.examples`
   against the [reviewed catalog](community-templates.md). Opening a preview
   must not create a trip without confirmation. The isolated demo lives
   outside both ZIPs.
5. Install the locked build tools in a second full checkout at the same
   commit. Copy only the two ZIPs and manifest into its corresponding
   ignored candidate directory. Run `npm run check:package` there. Compare
   all three hashes to the independent record. The checker rebuilds twice
   per variant in private temporary storage and compares all package bytes
   without repairing the originals. A changed, missing, extra, linked or
   mismatched file blocks handoff. The MIT notice is pinned by the
   [distribution audit](privacy.md#private-distribution-audit). No Git data,
   user files, host configuration, tickets or credentials belong in a ZIP.

On Windows, use the pinned Node installation with npm. Verification
runs npm's JavaScript entry point through Node. If you start the verifier
directly outside an npm script, it looks for the bundled
`node_modules/npm/bin/npm-cli.js` next to `node.exe`.

## Collect independent evidence

Each predecessor has its own [roadmap entry](superpowers/plans/2026-12-17-travel-planner-v1.md).
Require all 37 plus the final candidate. Review private issue and PR links,
reviewer reports, command output, CI and hosting receipts independently.
Check the actual serving identity and rollback target. Use an isolated
private deployment with only synthetic records. Deployment needs separate
authorization. Record failures and skips honestly and rerun the failed
stage. Never turn a deferred decision into a passed gate.

For #150 repeat these four workflows on the exact reviewed candidate.

- **Owner** — sign in, create and reopen a dated trip, add a visit and one
  expense, reconcile a concurrent edit and confirm one saved payment.
- **Guest** — open the link as an invited editor, confirm a change on both
  devices, reduce access, revoke it and verify denials from an old session,
  an uninvited login and a signed-out browser.
- **Offline** — verify both packages after a clean install and exercise the
  English and Spanish walkthroughs with no network. Restore one synthetic
  backup into a separate empty browser profile and compare the ledger.
- **Rollback** — run the [two-checkout rehearsal](private-installation.md#rehearse-a-rollback-between-two-commits)
  with an earlier compatible server. Keep both commit and tree IDs, the
  loaded module counts for each build, the distinct runtime SHA-256
  fingerprints and the list of changed runtime modules in the private
  rehearsal report. Verify that both backup readers reject unsupported
  and corrupt records. Confirm the valid backup recovers one payment per
  original entry and preserves the expected access denials. Keep this
  report separate from the JSON contract below.

  Follow the [rollback guide](private-installation.md#5-roll-back-and-clean-up)
  before switching traffic. Pause writes and restore the operator’s private
  database backup in isolation. Compare the hosted records, including
  membership, revoked access, revisions, request receipts and Trash.
  Stop if the restore fails, the backup is unavailable or any records
  disagree. Keep the current revision in place. Owner exports omit
  hosted-only state. After restoring the earlier build, repeat the recovery
  and permission checks on the isolated private deployment before marking
  the live rollback as passed.

A different Git tree is necessary for rollback. Check the changed runtime
modules and live recovery evidence separately. Changes limited to tests
or documentation cannot establish that the previous server ran.

### Input contract

Use the ignored file `.private/release-evidence.json`, readable only by the
operator (mode 0600 on Unix). Serialize a single JSON object as UTF-8 using `JSON.stringify`
without indentation, followed by one LF. Unknown fields, duplicate keys,
owner identifiers, credentials, raw logs and personal paths do not belong
in this record. The maximum size is 1 MiB. A reviewer should verify the
sanitized records against their original sources and deliver the SHA-256
of those exact bytes independently. The offline checker cannot contact a
reviewer, issue tracker or hosting service to authenticate a claim.

The top-level fields are `schema` (number 1), `version`, `revision` and
`tree` from the package manifest, `manifest` (the SHA-256 of the exact
manifest bytes), `publication` (the string `withheld`) and `records`.
Use full lowercase 40-character Git IDs and 64-character SHA-256 digests.
Do not substitute labels, branch names or zeroes.

Use an ordered array of 38 records. Each has exactly `id` (R01–R38),
`issue` (113–150 in order), `revision` (the reviewed PR head), `tree`
(the approved Git tree), `merge` (the verified merge commit) and `gates`.
The candidate merge and tree must be exactly the packaged source. The
checkout must contain the reviewed commits and every merge in its history.
Prepare this history independently. The verifier never fetches objects.

The `gates` object needs all ten fields below. Strings and property names
are case-sensitive. IDs for PRs, CI runs and evidence comments are unique
positive integers. Use the IDs from this repository. The 38 roadmap issues
were opened before the delivery PRs. PR numbers must be greater than 150
to exclude earlier work and the issue numbers themselves. For issue 150,
follow its linked pull request, checks and evidence comment. Never copy
the test fixtures into a release record.

| Field | Required evidence |
| --- | --- |
| `acceptance` | `criteria` is `complete`, `documented` is true and `failures` is `passed`. Confirm all acceptance and failure cases. |
| `unit` | Suite result plus `boundaries` set to `passed`. |
| `integration` | Suite result plus `failures` set to `passed`. |
| `endToEnd` | Suite result plus `workflow`, `edges` and `recovery` each set to `passed`. |
| `regression` | `verify`, `mobile` and `cloud` suite results using exactly `npm run verify`, `npm run test:mobile` and `npm run test:cloud` respectively. |
| `review` | `model` is `Claude Opus 5.5`, `result` is `clean`, `findings` is zero and both `revision` and `tree` match the reviewed source. Repeat after changes. |
| `pullRequest` | `number` greater than 150, linked `issue`, `head` and `approved` matching the reviewed revision, `merged` matching the merge commit, `mergeTree` matching the approved tree, `state` set to `merged`, CI `run` and `checks`. The checks object has `planner`, `mobile` and `firestore`, each `success`. |
| `deployment` | `environment` is `private`, `result` is `ready`, `revision` is the merge commit and `tree` is its reviewed tree. `artifact` and `serving` are independently confirmed matching SHA-256 digests of the private build. `rollback` is an earlier compatible commit on the merge’s first-parent chain with a different Git tree. |
| `live` | `workflow` and `regression` are `passed`. `revision` and `serving` match deployment. R38 alone also requires `owner`, `guest`, `offline` and `rollback`, each `passed`. |
| `closure` | The matching `issue`, `state` set to `completed`, verified evidence `comment`, `sanitized` set to true, and zero `findings` and `openGates`. |

Each suite result records the actual `command`, positive integer `passed`
count and integer zero for each of `failed`, `skipped`, `todo` and
`cancelled`. Use `node --test` with optional `--test-concurrency=1` and relative
`.mjs` paths under `tests/` or `cloud/tests/`, `npm test`, `npm run verify`
or one of the browser, mobile, cloud, example or without-examples test
scripts. Use at most 256 characters. The checker treats command strings only as data.
Keep raw evidence privately with the independent reviewer.

## Release and publication decisions

The owner accepted two live tabs plus independent browser clients for
device checks. The owner also accepted live Google owner and invitation
checks plus independent guest sessions on the verified private package.
The separate screen-reader requirement in [R12](validation/r12.md) uses
real TalkBack in an isolated Android environment. The narrow live owner
journey and the assistive technology checks have separate records.
There is no claim of physical handset or iPhone VoiceOver certification.

The private candidate includes the change to prevent repeated live
access results. Repeat these checks on the exact new package. A missing
or repeated result, a focus regression or a mismatch between the reviewed
build and the serving build stops acceptance.
The blocker list is an additional stop. An empty list cannot substitute
for any gate or grant public approval. Rebuild the private packages on
the final reviewed merge. Repeat the owner, guest, offline and recovery
checks on that build and verify the complete evidence record before handoff.

After all applicable reviews and deployments, place the independently
reviewed digest in a separate protected file containing only the hexadecimal
digest and an optional newline. The first command checks the private record
and the packages. It also verifies the built default `dist/` and scans full
local history. The strict release command additionally runs ordinary
verification and blocks on unresolved Git identity metadata.

Strict test reports show relative file names and counts for failures,
skips and unfinished tests. The report identifies the run with or
without examples. Keep detailed failure diagnostics local. Reproduce
an affected test under the pinned Node version and use
`npm run test:without-examples` for the reduced build. Keep test runner
flags out of `NODE_OPTIONS` for strict verification. The verifier supplies
its own reporter and retains ordinary runtime options.

```sh
npm run check:release < "${trusted_digest_file:?}"
npm run verify:release < "${trusted_digest_file:?}"
```

Keep the [source release decision](versioning.md#track-each-future-release)
separate. No command changes visibility, grants permission, creates a tag,
publishes a package or releases a hosted service. An error leaves the
release blocked. Never bypass a gate by editing local results.
