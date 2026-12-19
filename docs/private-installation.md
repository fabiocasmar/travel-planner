# Install Travel Planner on free personal accounts

For a single device, use the [standalone file client](../README.md#open-the-local-client).
It needs no sign-in or hosting. The optional hosted owner planner uses one
personal Google login, a private Firebase Spark project and a personal,
non-commercial Vercel Hobby project. A separate chat issuer is optional.
Use fictional people and trips for installation and recovery tests.

**Stop if a step requires billing, a paid trial or an upgrade.** Check the
current [Firebase plans](https://firebase.google.com/pricing) and
[Vercel Hobby terms](https://vercel.com/docs/plans/hobby) before proceeding.
Free quotas can interrupt service. No check can promise future availability
or cost. Keep the offline package and an owner backup in separate private
locations. Never upload a backup with an application build.

## 1. Verify a clean workstation

Start from a full clean checkout of the reviewed commit. Match the exact
Node version in `.nvmrc`. From its root, prepare the default offline build.

```sh
git status --short
node --version
npm ci --no-audit --no-fund
npm run build
node scripts/preflight-private.mjs
npm run audit:distribution
```

The preflight checks the clean source bytes, tool versions, license inventory
and default `dist/` against a fresh in-memory build. It does not repair files.
The separate [distribution audit](privacy.md#private-distribution-audit)
adds history and reference checks. Open `dist/index.html` offline, create a
fictional trip and reopen it. Stop here for offline-only use. Keep the whole
directory together. A standalone `npm run build` replaces `dist/`, so retain
the checked package elsewhere before building another standalone variant.
The private packaging command below leaves `dist/` in place.

### Prepare the primary checkout for hosted use

Stay in the checkout that contains the verified `dist/`. Use this primary
checkout for the hosted preflight and packaging in step 3. Install the
locked cloud dependencies here and record the commit ID. Require empty
output from `git status --short`.

```sh
git rev-parse HEAD
npm ci --prefix cloud --ignore-scripts --no-audit --no-fund
git status --short
```

The hosted preflight reads `cloud/node_modules/` in this checkout. The
private builder installs a separate copy inside its staging directory.
That copy cannot supply the preflight dependencies.

### Run the tests in a disposable checkout

Use a separate clean checkout at the recorded commit. Install Java 21
and select the Node version in `.nvmrc`. From the disposable checkout's
root, check that the first command prints the same commit ID before
continuing. Install both dependency sets in this copy.

```sh
git rev-parse HEAD
node --version
java --version
npm ci --no-audit --no-fund
npm ci --prefix cloud --ignore-scripts --no-audit --no-fund
npx --no-install playwright-core install chromium webkit
npm run verify
npm run test:mobile
npm run test:cloud
git status --short
```

On a Linux test runner, install the Playwright system dependencies as described
in [the mobile setup guide](product-tests.md#mobile-and-firestore-runners). The initial install needs
the npm packages, matching browsers and a checksum-verified Firestore emulator.
A prepared cache can be reused with `npm ci --offline` for both installs.
The emulator tests require no project login and reject skipped cases. They use
a dedicated demo project in a temporary process. Stopping it discards the data.

Expect the default build in the disposable checkout's `dist/`, an empty
status and zero test failures. Return to the primary checkout after the
tests. Keep its verified `dist/` and both dependency sets in place.
The [installation test](../cloud/tests/installation.test.mjs) exercises the real
request handler with simulated verified identities. It checks two granted
sessions and a denied third session, switches the optional file service on
and off, preserves a newer visit on rollback and checks revocation. A
separate loopback check simulates an HTTPS edge for remote authorization. This
rehearsal covers configuration rollback on the same schema. It cannot establish
that an arbitrary older application reads a newer database.

For a public source release, follow the [versioning guide](versioning.md).
The historical `npm run verify:release` additionally requires original
private review records and source history. A hosted deployment does
not grant permission to share its data or access settings.

### Rehearse a rollback between two commits

Run this trial before a release. Choose two **trusted, reviewed** checkouts.
Both will execute server code. Never accept a path from a web request, a
fork or untrusted automation. Install both locked cloud dependency sets.
Use the pinned Node version, Java 21 and the checksum-verified emulator
cache from the cloud tests in step 1. The rehearsal will stop if that cache
is absent. It has no URL, credentials, backup path or live project input.

The example uses the R21 server, before group polls and the newer shared
day projection. For a release substitute the exact known-good revision.
Start from the candidate root. Use an unused private directory for the
earlier checkout or pass an existing clean checkout to the last command.

```sh
previous=../planner-before
git worktree add --detach "$previous" a57ac92951a8b72b821b3129d49e9923c198d0d7
npm ci --prefix "$previous/cloud" --ignore-scripts --no-audit --no-fund
npm run test:rollback -- "$previous"
```

To include the ordinary package and browser verification first, use
`npm run verify -- --rollback "$previous"`. Without that option the regular
verification never chooses a previous release. The rehearsal requires
different commits and Git trees, clean runtime files and identical Firestore
rules. A rules change needs a separate migration and permissions trial.
In each checkout it compares installed cloud package paths, names and
versions to that checkout's lock, including scoped and nested packages.
Install the entire lock, including development and optional dependencies.
The comparison does not authenticate package contents. Start from trusted
installs and keep both checkouts unchanged during the trial.

The [source check](../cloud/rehearsal/sources.mjs) compares the index and
files under `cloud`, `src` and `scripts` plus the root `.gitattributes`
against the commit, including files skipped by Git status. It accepts
Git's LF-to-CRLF checkout conversion for text when enabled by the applicable
Git settings or attributes. Reversing that conversion must recover the
exact committed bytes. Both releases must still have identical committed
Firestore rules.

If the runner asks for a clean checkout without custom filters, check
`git config --get core.autocrlf` and the applicable text and line ending
attributes in both checkouts. A clean Git status alone is insufficient.
The runner rejects mixed conversions, custom filters, encoding conversions
and keyword expansion. It never invokes clean or smudge filters to validate
files. Preserve any local work and use fresh, trusted copies with the
committed line endings and no custom conversions if in doubt. Keep the
standalone distribution audit separate. It still requires byte-for-byte
agreement with its committed inputs.

A [loader hook](../cloud/rehearsal/runtime.mjs) verifies the raw source
bytes of every imported application module before Node runs it, including
indirect and dynamic imports. Built-ins, installed packages and rehearsal
tools are outside the application fingerprint. For each release the driver
combines its phases' loaded modules and computes SHA-256 over sorted paths
and raw file digests. A different line ending can change that fingerprint.
At least one loaded module must differ after treating CRLF and LF alike.
Different phase coverage, documentation, unused code, tests and rehearsal
changes alone cannot establish a distinct runtime.
Inspect the reported changes for meaningful behavior. Loading a module
does not prove every branch executed, and a fingerprint cannot tell a
behavior change from an edited comment.

Record both commit IDs, both tree IDs, the two module counts and runtime
fingerprints, and the changed module names. Require both backup reader
checks, five successful phases, zero skips and a successful exit.
The [driver](../cloud/rehearsal/verify.mjs) starts a new Node process and
HTTP server on loopback for each phase. The selected checkout supplies the
actual host, library, access adapter, backup reader, serializer, validators
and dependencies. All phases use one disposable Firestore emulator, an
isolated home directory, simulated verified identities and synthetic
records. No live authentication or hosting is tested.

| Phase | Required evidence |
| --- | --- |
| Seed | The previous build creates a pilot and two other owner trips. An invited editor has explicit access. Anonymous and uninvited pilot reads fail. |
| Upgrade | The candidate completes a visit, records one EUR 12 payment, restores a prior itinerary and leaves the new stop pending. The owner applies a poll choice as a new stop. Only the owner can undo it. The editor cannot read the private recovery file. The owner backs up both other trips through the version 1 format. |
| Interrupt | Truncated bytes fail integrity checks. The candidate reader rejects a newer schema and a corrupt trip directly and inside batches with matching checksums. The test deletes and purges **only its own two synthetic sources**. The first restore commits without using the response. An exception aborts the second transaction before commit. Exactly one restored trip exists. Its former editor loses access in the same session. After checking the recovered record, the owner grants viewer access. |
| Restore | A fresh candidate process checks the first trip, inserts only the missing one and rejects duplicate inserts and stale writes. Old access and pending invitations fail. Only the new restricted viewer scope works for the former editor on the first trip. |
| Rollback | The earlier build independently rejects the same incompatible and corrupt fixtures, opens the recovered library, verifies trip contents, refunds, settlement and access, and reads the candidate's pilot changes. Retrying the exact pilot payment returns its original receipt. The editor loses pilot access on revocation. Owner sign-out ends access. |

A failure blocks rollback. Investigate the reported phase with disposable
data. Do not print child-process output or archive contents. The runner
passes synthetic state in memory through private pipes and discards the
emulator at exit. The source trees are checked again before success. Keep
the independent installation, account and device trials separate.

### Choose the recovery source

| Source | What comes back | Limits and losses |
| --- | --- | --- |
| **Trip → Download backup** | One saved trip with stable IDs, days, visits and completion facts, private notes and tasks, expenses, allocations, refunds, settlements and supported reservation fields | Unencrypted JSON. Provider references and cancellation intentions are omitted. Import resets the storage revision and normalizes travel modes. |
| **My trips → Trash → Restore trip** | An eligible hosted deletion, including retained trip settings and comparisons | Recovery expires after 30 days or immediate permanent removal. It is not an independent backup. A matching active ID blocks recovery. |
| [Private recovery file](private-files.md) | The saved shared plan and its supported financial records | At most 256 KiB. Private notes, checklists and other owner-only fields are excluded. Download it before deleting the trip. |

A portable trip backup excludes unsaved work, browser drafts, account
settings, profile, preferences, comparisons, weather, operator settings,
wishlist, private uploads, server history, receipt records for shared API
requests and access grants. Keep separate copies of any required excluded
material. Confirm cancellations with the provider independently. Do not
infer provider action from restored planning data.

The [fixture archive](../cloud/rehearsal/archive.mjs) groups ordinary trip
backups only for this test. It is capped at 1,000,000 bytes and checks each
trip against a separate ordered record of IDs, revisions and the full
archive's SHA-256 digest. This detects accidental damage. A replaced
archive and replaced digest cannot establish authenticity. The grouped
format is never an application import or a database snapshot.

### Restore an owner's trips safely

1. Pause writes and reconcile pending edits and payments. Confirm the
   owner, source release and destination independently. Download **one
   backup per saved trip**. Record each ID, revision, currency, payment
   count and total in a protected inventory. Keep the inventory and
   digests separately from the backups. For an individual file, run
   `shasum -a 256 < "$private_backup"` privately and compare the result
   before opening the file. Use only trusted, protected originals.
2. Keep the originals intact. Use a fresh isolated planner profile or an
   empty, separately authorized owner installation. Preserve the pilot
   anchor and its owner binding. Never purge a source to make room for a
   restore. Validate every file in isolation through **My trips → Restore
   backup** before moving a library. An unknown schema, missing trip,
   checksum mismatch or invalid amount is a stop. Recover a verified copy
   or use a compatible build. Do not edit the schema number.
3. Restore one trip at a time. If interrupted, reopen the destination and
   compare every ID and payment with the inventory before continuing.
   Check dates, pending and completed visits, allocations, refunds,
   settlements and attached tasks. Reconcile any differences separately.
   Leave matching copies in place and restore only missing records. A
   duplicate ID must not overwrite an active trip. Never replay a payment
   based only on a missing response.
4. Keep restored trips owner-only. Verify that old links, pending codes,
   sessions and chat grants fail in the recovered installation. Retire
   access at the old installation separately. A backup cannot revoke it.
   Reinvite approved people explicitly with the minimum necessary scope.
   Start new sessions and recheck denials before resuming edits.
5. For an application rollback, keep the current data and follow
   [the rollback procedure](#5-roll-back-and-clean-up). Keep the service
   read-only if the previous release cannot read any current record.

## 2. Prepare the personal projects

Run hosted checks on macOS, Linux or WSL. In WSL install the Linux builds
of Node, Git, the Google Cloud CLI and the Vercel CLI. Sign in to the
personal accounts inside that same environment. Native Windows command
wrappers need a shell, so the hosted preflight stops before reading the
private settings on Windows. The offline check has no such restriction.

These are operator actions. The preflight never creates projects, enables
APIs, signs in, writes Firestore data, sets variables, links repositories
or changes traffic. Start with the planner alone.

1. In an isolated Firebase project, choose an ID consisting of
   `travel-planner-qa-` plus six lowercase letters or digits. Record the
   project number privately. Leave Cloud Billing unlinked. Create the
   default Standard Firestore database in Native mode, confirm its free
   allocation and keep point-in-time recovery, TTL, scheduled backups
   and paid extensions off. Review and install [the rules](../cloud/firestore.rules)
   before connecting clients. Record the deployed rules and reviewed revision.
   Confirm the [Cloud Resource Manager API](https://docs.cloud.google.com/resource-manager/reference/rest)
   (`cloudresourcemanager.googleapis.com`), `identitytoolkit.googleapis.com` and
   `firestore.googleapis.com` are enabled on the selected project. If
   necessary, have an authorized operator enable the required APIs while
   keeping billing unlinked. Stop if any step requires billing. The
   [read-only billing check](https://cloud.google.com/sdk/gcloud/reference/billing/projects/describe)
   uses the selected gcloud profile to describe the exact project. It stops
   if the command fails, the project differs, billing is not explicitly off
   or a billing account is linked. The
   [quota project](https://docs.cloud.google.com/docs/quotas/set-quota-project)
   must grant the operator `serviceusage.services.use` in addition to the
   permissions for the metadata and masked reads described in step 3.
2. In an isolated personal Vercel Hobby team, reserve a planner project and
   exact production HTTPS alias. Leave Git integration off, use Node 24
   and keep development, preview and custom environments empty.
   In Firebase Authentication, authorize the planner hostname alongside
   [Firebase's project defaults](https://firebase.google.com/docs/auth/faq-and-troubleshooting).
   The planner uses `PROJECT_ID.firebaseapp.com` as its sign-in domain.
   The preflight also accepts `PROJECT_ID.web.app` for that same project.
   Reject all other entries, including `localhost`, wildcards, preview sites
   and the optional issuer. Enable Google and disable anonymous and password
   sign-in. Check the OAuth return address. In the [account settings](https://docs.cloud.google.com/identity-platform/docs/reference/rest/v2/Config),
   disable self-registration and account deletion by end users, and use
   one user per email.
3. Follow [Google owner enrollment](google-sign-in.md#configure-an-isolated-installation).
   Verify the actual Google subject, then bind that verified identity to
   one Firebase UID. Have the trusted operator seed a fictional pilot
   itinerary through the [shared trip migration](shared-trips.md). Verify
   the owner field on its private registry and the corresponding owner
   membership. Existing test installations need an explicit membership
   review. Never assign ownership based on the first browser sign-in.
4. Bind the dedicated `planner-qa` runtime with the
   [restricted workload identity](private-pilot.md#bind-the-runtime-to-one-project).
   Match the exact team, planner project, immutable IDs, production subject,
   audience and issuer. Permit the minimal Firestore data and Firebase
   user lookup and invitation operations. Admin libraries bypass client
   rules. Never upload a service account key or share the identity with
   the optional issuer.
5. Configure production variables in the dashboard. Keep values out of
   Git, shell arguments, screenshots and build directories. The following
   table and the selected chat settings below are the complete list for
   each project. Use each required name once, with only the production
   target and no branch or custom environment. An unrelated entry, even
   in preview or development, stops the check. Review unexpected entries
   with the project owner before making changes. Check hidden values
   against the trusted installation record.

| Planner variables | Operator check |
| --- | --- |
| `PILOT_ORIGIN` | Exact HTTPS planner origin without path or trailing slash |
| `PILOT_PROJECT_ID`, `PILOT_PROJECT_NUMBER` | Same Firebase project ID and numeric project number |
| `PILOT_AUTH`, `PILOT_UIDS`, `PILOT_TRIP_ID` | `google`, one verified owner UID and the seeded trip ID |
| `PILOT_WEB_KEY` | Web app key for this project only, with the intended API restrictions |
| `PILOT_SESSION_KEY`, `CRON_SECRET` | Two independent random 32-byte unpadded base64url values, each marked Sensitive |
| `NODE_OPTIONS` | `--experimental-require-module` for the locked planner runtime |

Check the [daily cleanup](validation/r05.md#daily-cleanup) schedule after
deployment. Changing environment settings requires a new deployment.

### Optional remote chat

Leave every chat-specific variable absent on a planner-only installation.
No issuer account or chat login is needed in that mode. For an approved
opt-in, use a second isolated Hobby project in the same personal team with
its own origin and rollback target. Give it no Google access. Follow the
[issuer configuration](claude-pilot.md#operator-setup) and verify the
binding and exchange keys are independent of all other secrets.

- Both projects use the same `PILOT_ORIGIN`, `PILOT_ISSUER` and Sensitive
  `PILOT_EXCHANGE_KEY`.
- Only the planner has `PILOT_REMOTE` set to `claude`, `PILOT_PUBLIC_JWK`
  and the Sensitive `PILOT_BINDING_KEY`.
- Only the issuer has the Sensitive `PILOT_SIGNING_JWK`. Independently
  verify its public counterpart and any key ID. Use the traveler's own
  account and quota. Enabling the endpoint does not grant trip access.

## 3. Check a new or existing installation before changing traffic

Run the hosted commands from the primary checkout prepared in step 1.
Confirm the commit still matches the tested revision and the checkout
contains the verified `dist/` and both dependency sets.

Use personal, previously authenticated gcloud and Vercel CLI profiles on
a trusted workstation. Select the intended gcloud account and project
before running. Use a Vercel CLI with `api`, `--raw` and `--global-config`
support. Do not run an on-demand installer with credentials. Keep shell
tracing off. Use an approved private file outside the checkout, accessible
only to its owner. For a site awaiting its first deployment, omit its
`rollbackId` field entirely. Replace each remaining null in this example
with a quoted string. The gcloud account is the operator's sign-in email.
The Firebase UID belongs to the planner owner. They are checked independently.
Set `private_settings` to the private file path.

```json
{
  "google": {
    "account": null, "projectId": null, "projectNumber": null,
    "ownerUid": null, "tripId": null
  },
  "vercel": {
    "userId": null, "teamId": null,
    "planner": { "projectId": null, "origin": null, "rollbackId": null }
  }
}
```

Use the immutable personal user ID and Vercel IDs beginning with `team_`,
`prj_` and `dpl_`. The rollback ID identifies the **current known-good
production deployment** serving the alias before the candidate rollout.
For chat, supply both `--with-remote` and an `issuer` object alongside
`planner` with the same fields for the second project. For the planner
alone, omit the flag and the entire `issuer` field. A null, false or empty
value still counts as a supplied field. The preflight rejects mismatched
modes before calling either provider. Never supply credentials, keys or
access tokens.

**Before a first deployment**, run the initial check. It still checks the
accounts, billing, variables, authentication, database and seeded owner.
For each site without a rollback ID it uses two team-scoped GET requests.
[Vercel's alias list](https://vercel.com/docs/rest-api/aliases/list-aliases)
uses `/v4/aliases` with `domain`, `limit=2` and `teamId`.
[The deployment list](https://vercel.com/docs/rest-api/deployments/list-deployments)
uses `/v7/deployments` with `projectId`, `target=production`, `limit=1` and
`teamId`. A single production deployment is enough to rule out a new site.
The alias must be absent or explicitly unassigned to a deployment in the
expected project. A redirect, incomplete response, failed lookup or existing
production deployment stops the check. Separately confirm domain ownership
and availability outside that team. For a new issuer alongside an existing
planner, keep the planner's rollback ID and add `--with-remote`.

```sh
node scripts/preflight-private.mjs --hosted --initial < "${private_settings:?}"
```

**For established sites**, include every rollback ID and omit `--initial`.

```sh
node scripts/preflight-private.mjs --hosted < "${private_settings:?}"
```

The command passes `CLOUDSDK_CONFIG` only to gcloud. If you omit
`--global-config`, the command passes a nonempty `XDG_DATA_HOME` only to
Vercel. It resolves both directories to absolute paths before starting the
tools. An explicit `--global-config` selects the Vercel profile even when
`XDG_DATA_HOME` is set. Use the same profile you authenticated earlier.

For separate profiles, set the following shell variables to absolute paths.
Omit `--with-remote` and the issuer section for the planner alone. Omit
`--vercel-cli` if `vercel` is already on the trusted executable path.

```sh
CLOUDSDK_CONFIG="${google_profile:?}" node scripts/preflight-private.mjs \
  --hosted --with-remote --global-config "${vercel_profile:?}" \
  --vercel-cli "${vercel_binary:?}" < "${private_settings:?}"
```

The hosted check repeats the offline audit and checks the names and locked
versions of `firebase-admin`, `firebase` and `jose` in `cloud/node_modules/`
before reading settings. It keeps a short-lived gcloud credential in memory.
It checks the verified operator email at Google's
[OpenID Connect user information endpoint](https://developers.google.com/identity/openid-connect/openid-connect)
and sends `X-Goog-User-Project` only for project-scoped Cloud requests. The Vercel CLI performs
GET requests using its own profile. The checks compare both accounts,
project and billing metadata, team ownership, Node runtime, production
aliases, ready rollback deployments on established sites and production-only
[variable metadata](https://vercel.com/docs/rest-api/projects/retrieve-the-environment-variables-of-a-project-by-id-or-name).
Only after those checks does the script inspect Firestore and Firebase Auth.
It checks the full domain list, account restrictions, Google sign-in and the
owner identity through an account lookup. Two masked Firestore reads check
the pilot registry and owner role. This uses provider quotas and can refresh
local CLI sessions. It does not enumerate people or download itinerary data.

**On STOP, do not deploy.** For a checkout or dependency failure, return
to the [primary checkout setup](#prepare-the-primary-checkout-for-hosted-use).
Check the revision, Node version and default build. Repeat
`npm ci --prefix cloud --ignore-scripts --no-audit --no-fund` in that
checkout if its cloud packages are missing or stale. Confirm a clean
status before repeating the hosted check.

For other failures, check the indicated stage privately. Correct missing
settings, renew the intended personal login, or obtain
read access to the named metadata. A disabled API needs a separate check
of the quota project's API settings and permissions in step 2. Never enable
billing or print tokens to diagnose a failure. If the CLI or a provider
returns an unknown shape, keep the change blocked until the adapter and
fixtures are checked.

**A pass still needs manual review.** Encrypted and Sensitive values are
never decrypted. Verify their actual values, independent randomness and
production deployment binding in the trusted provisioning records. Check
the OAuth subject, private access list, IAM policies, Firestore rules,
quota and add-on settings, and old/new data compatibility separately.
The preflight can check a serving rollback target but cannot prove that it
reads the new data. Rehearse the rollback between commits first.

On the very first installation there is no rollback target. Keep the
installation isolated with only its synthetic owner. Complete the manual
checks and initial preflight before an authorized deployment. Establish a
known-good baseline using the checks below, record its deployment ID, and
rerun the hosted preflight **without** `--initial` before inviting another
person or upgrading.

### Recover from a failed first installation

A production attempt in `ERROR` or `CANCELED` state still counts as history.
It cannot be a rollback target. An assigned alias or a production target
also blocks `--initial`. Preserve the deployment records. Never delete
history, bypass an alias check or invent a rollback ID to force a pass.

1. Stop the rollout, block access to the failed site and keep invitations
   off. Inspect the exact team, project, alias, deployment history and
   failure privately. If there is a verified, known-good serving baseline,
   follow [the rollback procedure](#5-roll-back-and-clean-up) and the established
   site checks. If any deployment might have served traffic, a deployment
   is still in progress or the history is uncertain, stop and have the
   operator investigate before continuing.
2. Only for a confirmed failed first attempt that never served traffic,
   correct the cause and repeat the local checks. Obtain authorization for
   a **new isolated project** in the approved personal team with a fresh
   project ID, a new unassigned HTTPS alias and no deployment history.
   Leave the failed project isolated, revoke its runtime access and rotate
   affected secrets. Do not copy its environment or move a serving alias.
3. Repeat the project setup in step 2 for the replacement. Record the new
   `projectId` and `origin` privately. For a planner, replace the failed
   project's workload identity binding and authorized planner hostname,
   then recheck the Google sign-in configuration and existing owner.
   Keep the issuer isolated from Google. With chat, verify both origins,
   keys and counterpart settings in the coordinated rollout. Preserve the
   known-good rollback ID for any established companion site.
4. Omit `rollbackId` only for a new site. Repeat the offline check and
   the hosted `--initial` check, including `--with-remote` for chat.
   Require separate deployment approval. Once the replacement passes its
   live checks, record its serving deployment and rerun the hosted
   preflight without `--initial` before granting access.

### Package and verify the authorized candidate

Build from the same primary checkout that passed the hosted preflight.
Run **one** of the following blocks.
In both modes the post-packaging `preflight-private.mjs` command runs
offline and accepts no flags. Use `--with-remote` on a preflight only
when also using `--hosted` as described above.

**Planner without chat**

```sh
node scripts/build-private-pilot.mjs --with-google --with-planner
node scripts/preflight-private.mjs
```

**Planner with chat and its separate issuer**

```sh
node scripts/build-private-pilot.mjs --with-google --with-planner --with-remote
node scripts/build-pilot-issuer.mjs
node scripts/preflight-private.mjs
```

The hosted planner is built in memory and staged separately. If the offline
package is missing or stale, check the source revision, rebuild the default
package with `npm run build` and repeat the offline preflight before continuing.

Inspect each new directory under `.private/`. It must contain only the
prebuilt output, without source control metadata, operator settings,
credentials, backups or a static copy of the planner. Use
[prebuilt deployment](private-pilot.md#build-deploy-and-check) only with
explicit authorization and the already checked personal account, project
and team. Link only the printed staging directory for each site. Decline
environment downloads. Never upload the repository root. Confirm each
alias actually serves the recorded candidate. Verify the issuer first
when enabled.

After deployment, run the anonymous check matching the packaged planner.

**Without chat**

```sh
node scripts/check-private-pilot.mjs "${pilot_origin:?}" --with-google --with-planner
```

**With chat**

```sh
node scripts/check-private-pilot.mjs "${pilot_origin:?}" --with-google --with-planner --with-remote
```

Expect the Google sign-in page and denial of anonymous planner, guest
and shared data requests. With chat off, the MCP route must be absent.
With chat on, verify the anonymous challenge and issuer discovery. In a
fresh browser, sign in as the approved owner, create a fictional trip,
close it and reopen it from **My trips**. Compare the saved dates and
payment count. Sign out and repeat the denial checks. Keep results private.
Do not attach the expectation file or provider payloads to the report.

### Alternative integration for an existing self-managed host

The following adapter notes apply only if you maintain your own server.
The packaged personal planner already supplies its host and session code.

Use the server source from the pinned revision. The Node runtime needs
`cloud/` with its locked production dependencies, `src/` and
`scripts/mcp-tools.mjs`. Serve requests through the handler only. Mount it before middleware that consumes
or rewrites request bodies. Never
serve the repository, server directory, saved files or project root as static
content. Run the host under a process supervisor or managed service with
HTTPS and enough request time for a 15-second listener renewal.

The following integration belongs in server code alongside `cloud/` modules.
`settings` is a server-owned configuration object. `session` and `signOut`
belong to your authenticated host.

```js
import { initializeApp } from 'firebase-admin/app';
import { createTripAccess } from './access.mjs';
import { createPrivateHost } from './private-host.mjs';

const app = initializeApp({ projectId: settings.project });
const access = createTripAccess({ enabled: true, app, projectId: settings.project });
const planner = createPrivateHost({
  enabled: true, origin: settings.origin, access, session, signOut,
  files: false, trustedTlsEdge: false,
});
// Mount planner.handler on the private HTTPS server.
```

- The origin is the exact HTTPS origin with no path or trailing slash. Terminate
  TLS on the application or explicitly choose a trusted, isolated TLS edge
  that preserves the expected Host header and prevents direct plaintext
  access. Never infer this choice from forwarded request headers.
- Resolve an opaque, secure, HTTP-only, same-site session cookie to a trusted
  trip selection and a current Firebase ID token. The server callback
  `session(req)` returns `{ tripId, token }` or no session. Verify the signed-in
  account, protect session creation against cross-site requests and rotate
  sessions when changing accounts. See
  [verifying Firebase ID tokens](https://firebase.google.com/docs/auth/admin/verify-id-tokens).
- Implement `signOut(req, res)` to invalidate the server session and expire its
  cookie. Disable request-body and credential logging. Never paste a token
  into a URL, issue, support request or chat. Use rate and request-size limits.
- On the trusted server call `planner.plans.migrate(token, trip)` for one
  explicitly reviewed [fictional copy](shared-trips.md). Distribute a
  recipient-bound invitation through the private channel and redeem it as the
  intended user. Never send the owner's credentials. No migration script
  reads a browser library automatically.
- Open `/shared/`. Shared data needs an authenticated session. The page shell
  alone contains no trip. Verify [sync and sign-out](device-sync.md) first.
  Enabling [private files](private-files.md) requires a separate `files: true`
  setting. Optional [offline storage](offline-day.md) is intended for personal
  devices.
- Only enable remote chat after the [delegated authorization checks](remote-mcp.md).
  Pass `remote: { enabled: true, issuer, clients, jwks, bindingKey }` to the host.
  It binds the resource to the same origin at `/mcp`. The authorization server
  uses `planner.authorization` through a private server channel. The public
  resource never issues tokens. Confirm issuer, resource audience, revocation,
  consent, identifier privacy and expiry in the disposable environment.

## 4. Record an independent trial

Record only aliases, software versions and results. Keep all cells empty until
the named check is actually observed. Use the [mobile protocol](mobile-pilot/README.md)
for accessibility, task times and the traveler workflows.

| Check | Expected result | Operator result and version |
| --- | --- | --- |
| Fresh install by another maintainer | Clean builds, isolated emulator tests and no untracked files | |
| Owner and editor on separate phones | One approved move appears once on both phones | |
| Uninvited user and signed-out browser | No readable trip, attachment, proposal or recovery file | |
| Viewer and revoked editor | Viewer cannot edit or approve. Removed member cannot load the trip | |
| Interrupt and reconnect | One payment, preserved conflict draft and no duplicate approval | |
| Owner recovery | Private backup restores into a clean browser. No file or provider code in shareable output | |
| Computer off | On an independently hosted service, use a compatible phone client to sign in, read only the approved context, propose and approve a move, then verify the second phone | |
| Rollback | Previous compatible service can read the newer visit and all pending writes are accounted for | |

## 5. Roll back and clean up

1. Pause edits and reconcile any pending work. Record the deployed revision
   and rules version. Verify the [owner backups and loss inventory](#choose-the-recovery-source)
   in isolation before switching versions. Preserve required private files
   separately. Keep backups out of the software.

   **Stop and stay read-only** until the operator has created a current
   private database backup or export and verified that it can be restored.
   Restore it into an isolated, access-restricted environment with no
   live traffic or outbound integrations. Compare the trip registry,
   membership and access grants, active revisions, saved itinerary versions,
   history, request receipts and Trash against the paused source. Include
   account settings, preferences, comparisons and wishlist records. Check
   representative payments and refunds, denied reads and revoked access.
   Keep verification results private. Protect the copy under the approved
   retention plan. Never use restored credentials or re-enable old grants.
   If an approved backup or isolated restore is unavailable, keep traffic
   on the current revision. The owner files and the synthetic rehearsal
   cannot recover hosted-only state.
2. While the controls are still available, revoke each planner chat grant
   and end external client sessions. Sign out of the shared page. Invalidate
   any remaining sessions directly at the host, including accounts that
   have already lost trip access. Disable the affected extension. Removing
   a member also removes that person's private files. Check retention
   obligations before removing test memberships.
3. Send traffic to the previous **schema-compatible** immutable application
   revision. For the personal installation follow the
   [Vercel rollback procedure](private-pilot.md#rehearse-a-traffic-rollback)
   for the recorded deployment. Verify the serving alias and repeat the
   anonymous checks with that revision's script and flags. Keep password
   sign-in disabled. If chat was enabled, verify the separate issuer and
   grant revocation before restoring access. Use the matching reviewed
   rules only if they preserve access restrictions.
   If compatibility is unknown, stay read-only and rehearse against an isolated
   copy. Never replace a newer ledger with an older backup.
4. Check owner, editor, revoked and uninvited access in fresh sessions. Compare active
   revision, visit facts, unique payment IDs and totals. Confirm retries do
   not duplicate operations before allowing writes.
5. Sign out on every device and remove downloaded files and offline copies.
   Remove remaining test memberships. Purge expired documents and grants using the approved retention plan.
   Retire only the authorized disposable resources after preserving required
   records. Recheck usage and outstanding charges. Record any failures privately.

The local checks do not establish live sign-in, provider policy, operating
costs, independent onboarding, real device compatibility or phone access
while the owner's computer is off.
