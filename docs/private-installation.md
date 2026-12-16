# Private installation rehearsal

Start with a full checkout and a disposable project owned by your group. Use
fictional people and trips throughout the rehearsal. You can verify the
software on loopback before creating any real project. Keep the stand-alone
[file client](../README.md#open-the-local-client) as the fallback.

The repository provides a shared page, a Node request handler and an optional
MCP resource. You supply the HTTPS host, account sign-in, session lifecycle,
private invitation channel and, if needed, an OAuth authorization server.
None of these services is provisioned by installation or testing.

## 1. Verify a clean workstation

Use Git, the Node version in `.nvmrc`, npm and Java 21. Keep the tracked source
clean. From the repository root run

```sh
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
in [the mobile setup guide](product-tests.md#mobile-runner). The initial install needs
the npm packages, matching browsers and a checksum-verified Firestore emulator.
A prepared cache can be reused with `npm ci --offline` for both installs.
The emulator tests require no project login and reject skipped cases. They use
a dedicated demo project in a temporary process. Stopping it discards the data.

Expect the default build in `dist/`, an unchanged checkout and zero test failures.
The [installation test](../cloud/tests/installation.test.mjs) exercises the real
request handler with simulated verified identities. It checks two granted
sessions and a denied third session, switches the optional file service on
and off, preserves a newer visit on rollback and checks revocation. A
separate loopback check simulates an HTTPS edge for remote authorization. This
rehearsal covers configuration rollback on the same schema. It cannot establish
that an arbitrary older application reads a newer database.

For any public release use `npm run verify:release` separately. It additionally
blocks on unreviewed Git identity metadata. A successful private installation
does not clear that requirement.

### Rehearse a rollback between two commits

For an application-only rollback, use two **trusted, reviewed** checkouts.
The command executes server code from both. Never run it against a fork
or unknown directory. Install locked dependencies in each checkout and
keep their runtime files clean. The regular emulator suite needs only one
checkout. An independent maintainer can repeat the following from a full
clone after step 1.

```sh
previous=../planner-before
git worktree add --detach "$previous" 6901df5633effc90a8a9ffc28017d3e6127a3f0f
npm ci --prefix "$previous/cloud" --ignore-scripts --no-audit --no-fund
npm run test:rollback -- "$previous"
```

The example uses a reviewed baseline from before shared delay approval and
rate-limit recovery. For an actual upgrade, use the exact previous revision
that the operator intends to restore. Use a fresh directory for the worktree
or pass an existing clean checkout directly to the last command. The
preflight rejects identical commits, missing cloud dependencies and
different Firestore rules. A rules change needs a separate migration trial.

Record both printed commit IDs. Expect three successful phases and zero
skips. The [driver](../cloud/rehearsal/verify.mjs) starts a fresh Node
process and loopback HTTP handler per phase. Each uses the selected
checkout's host, adapter and dependencies against one temporary emulator.

1. **Seed** — the previous server creates a fictional itinerary and admits
   one editor. Anonymous and uninvited reads fail.
2. **Upgrade** — the candidate records one completed visit and one EUR 12
   purchase, then saves an owner recovery copy. Verify the owner can read
   it, the editor cannot download it and there is no public file URL.
3. **Rollback** — the previous server reads the candidate's revision, visit
   and expense IDs, dates and total. It validates the recovery copy and
   retries the original payment request without a second charge. Revoking
   the editor and signing out the owner must end access.

Stop on any failure. Inspect the reported phase using synthetic data.
The emulator is discarded at exit. This check changes no live traffic,
copies no production data and uses no provider credentials. A pass covers
these operations and the chosen revisions only. Keep the independent
installation, real account and phone results in the field checklist below.

## 2. Prepare an operator-owned environment

1. Create an isolated Firebase project for this test with no connection to a
   personal or production guide. Choose the data location and retention policy
   with your group. Create the default Firestore database in native mode.
2. Select a sign-in provider that can verify email addresses. Set the precise
   trusted sign-in origins and return URLs. Use dedicated owner, editor and
   uninvited test accounts. The server rejects anonymous, unverified, revoked
   and tenant-scoped identities. See [trip access](cloud-access.md).
3. Review [the rules](../cloud/firestore.rules) and install them on the
   disposable database before connecting a browser. Use the Firebase console
   Rules tab or the group's existing reviewed deployment pipeline. Record the
   previous rules and project identifier privately and verify the target again
   before applying changes. See the
   [official Firestore rules guide](https://firebase.google.com/docs/firestore/security/get-started).
4. Give the server a dedicated runtime identity with only the Firestore data
   and Firebase Authentication access it requires. Admin libraries bypass
   client rules. Keep the membership and validation checks on the server.
   Use [Application Default Credentials](https://firebase.google.com/docs/admin/setup)
   from the hosting platform. Keep private keys out of the client and repository.
   The production adapter refuses emulator settings.
5. Review [Firestore pricing](https://firebase.google.com/docs/firestore/pricing).
   Account for record reads, writes, deletes, storage and listener reconnects.
   Each full validation reads the trip parts. There are also hosting, network,
   identity provider, observability and optional OAuth costs. Monitor usage,
   set quotas where supported and configure
   [budget alerts](https://firebase.google.com/docs/projects/billing/avoid-surprise-bills)
   before tests. An alert alone does not cap spend. No fixed monthly cost is
   guaranteed.

## 3. Connect the trusted host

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
   and rules version. If private files are enabled and the backup fits the
   256 KiB limit, download an [owner recovery copy](private-files.md) and
   verify it in a fresh local profile. Otherwise verify the operator's private
   database backup in isolation before switching versions. Preserve any
   required private files separately. Keep backups out of the software.
2. While the controls are still available, revoke each planner chat grant
   and end external client sessions. Sign out of the shared page. Invalidate
   any remaining sessions directly at the host, including accounts that
   have already lost trip access. Disable the affected extension. Removing
   a member also removes that person's private files. Check retention
   obligations before removing test memberships.
3. Send traffic to the previous **schema-compatible** immutable application
   revision. With Cloud Run, see the
   [traffic rollback procedure](https://cloud.google.com/run/docs/rollouts-rollbacks-traffic-migration).
   Use the matching reviewed rules only if they preserve access restrictions.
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
