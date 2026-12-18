# Optional trip access

The local planner requires no Firebase project. A clone starts with cloud access
disabled. The separate [server adapter](../cloud/access.mjs) returns `null`
unless the operator explicitly enables it. It is absent from the browser build.

## Verify without an account

Use the Node version in `.nvmrc` and Java 21. From the repository root run

```sh
npm ci --no-audit --no-fund
npx --no-install playwright-core install chromium webkit
npm ci --prefix cloud --ignore-scripts --no-audit --no-fund
npm run test:cloud
```

The [runner](../cloud/test.mjs) starts a disposable Firestore emulator on
loopback with a demo project ID. The initial install needs the locked packages
and the checksum-verified emulator archive, either cached or downloaded.
No account, project login, administrative key or sent invitation is required.

The [access suite](../cloud/tests/access.test.mjs) exercises the actual
[Firestore rules](../cloud/firestore.rules) with simulated auth claims and
executes server transactions against that emulator. It checks trip isolation,
denied queries and writes, private fields, membership removal, concurrent
redemption, expiration, stale codes, atomic creation and owner-only retries.
The test verifier simulates Firebase Authentication responses and checks that
revocation verification is requested. It is restricted to the local test
environment. Live sign-in, provider revocation, hosting and real-device behavior
remain unverified.

## Operator boundary

For a future deployment, use a dedicated Firebase project controlled by the
operator. Enable a sign-in method with verified email and a Firestore database.
Review and install the rules in that project before exposing any client.
Initialize Firebase Admin in the trusted server with an explicit project ID and
server-managed credentials. Keep credentials, ID tokens and invitation codes
out of the repository, URLs, logs, local exports and assistant context.

Pass the initialized Admin app and the same explicit project ID to
`createTripAccess({ enabled: true, app, projectId })`. The production factory
rejects emulator settings. Each request verifies the Firebase ID token with
revocation checking and requires a verified, non-anonymous, single-tenant
identity. This adapter accepts UIDs of up to 128 letters, digits, underscores or
hyphens, excluding reserved double-underscore names. A token role claim never
confers trip membership.

| Role | Trusted server capability for that trip |
| --- | --- |
| Owner | Read and edit the plan, issue invitations and remove another member |
| Editor | Read and edit the plan |
| Viewer | Read only |

Trip membership grants no assistant permission, access to other trips, personal
profile, wishlist, attachments or private backups. Check separate grants for
any additional capability. Never expose the Admin SDK or let a request choose
a transaction callback, arbitrary document path or required permission.

## Server contract

- `createTrip(token, tripId, work?, workExisting?)` creates the ownership
  registry and member in the same transaction as the first plan. Without
  `work` it writes a marker containing only the trip ID. A custom `work`
  must create the marker at `trip` and validate the initial documents.
  Only the same verified owner can use an explicit `workExisting` to check
  a repeated migration. Missing or inconsistent ownership records and
  orphaned memberships or invitations prevent a new claim.
- `withTrip(token, tripId, permission, work)` reads the marker, owner and
  current member in the transaction that executes the operation. Use
  `read` for a read-only transaction, `edit` for a validated plan edit,
  `owner` for administration and `consent` only to manage a member's own
  server-side chat grant. All callbacks receive
  `{ db, tx, trip, uid, role }`. Use `tx` for every read and write, scope
  paths to `trip` and keep callbacks free of external side effects because
  Firestore can retry them.
- `issueInvitation(token, tripId, { recipientUid, role, ttlMs })` returns
  a one-use code and expiry time to the owner. Choose `editor` or `viewer`.
  The optional lifetime defaults to one day and cannot exceed seven days.
  Deliver the code privately to the verified recipient through a trusted
  channel. The adapter sends nothing. Only a recipient-bound digest, role and
  expiry are stored. A replacement supersedes the previous code.
- `redeemInvitation(token, tripId, code)` checks the signed-in recipient,
  trip, expiry and digest, then sets the role and consumes the invitation
  together. Changing an existing role by invitation takes effect on redemption.
- `revoke(token, tripId, recipientUid)` removes both the membership and any
  outstanding invitation. Revocation blocks subsequent server requests and
  marker reads. Previously downloaded copies cannot be recalled.

The [remote chat adapter](remote-mcp.md) binds its OAuth verifier to
`access.delegated` inside the trusted server. Never expose this binder, its
callbacks or an arbitrary permission selector as a request parameter.
Each request rechecks membership in the database transaction. Approval is
reserved for the separate authenticated planner extension. Membership removal
also deletes that member's private files and chat grants.

Only verified current members can get a single `trips/{tripId}` revision
marker. Its field list excludes the itinerary, names, financial data and
reservation references. Unknown fields block the entire read. All lists,
client writes, nested documents and `tripAccess/{tripId}` administration
records are denied to clients. Admin bypasses these rules, so the trusted
server must check both the member role and each operation's domain constraints.
