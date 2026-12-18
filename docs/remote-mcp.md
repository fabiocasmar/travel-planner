# Delegated chat for a shared trip

This optional server extension starts disabled. The file client, local MCP
process and local-only plans have no remote endpoint. Enabling trip sync alone
grants no chat access. Use the [local connector](local-mcp.md) for a trip that
should remain on the computer.

For the Google owner planner, follow the [guided setup](claude-pilot.md#traveler-steps).
Only the owner can grant access there. Each private connection uses a
pairing code tied to one active grant. The signed-in owner enters it in
the planner authorization form. The issuer receives opaque claims only.

## Traveler workflow for other shared hosts

1. Open a [shared trip](device-sync.md) in the operator's trusted planner.
   Choose **Remote chat** and select a registered client. Leave **Allow proposals**
   unchecked for read-only access. Viewers can only grant read access.
2. Select any extra fields, then **Preview chat access**. Inspect the exact
   outgoing context. Choose **Grant chat access** to start a session for that
   trip, client and member. A new grant replaces the previous one for this
   combination. Grants last at most 15 minutes and end on trip or role changes.
3. In an authenticated remote MCP client, use the operator's HTTPS resource
   address. Sign in through the operator's authorization page and choose the
   same trip and client. Never paste an ID token or a client credential into chat.
4. Ask to move a stop, suggest a plan from a brief or find a gap for an
   unvisited place. Only the [three local tools](local-mcp.md#exercise-the-three-tools)
   are available. A preview and submission require proposal access.
5. In the planner choose **Check for proposals** and **Review chat proposal**.
   Compare both routes and the price impact. Choose **Approve chat proposal**
   or **Decline chat proposal**. Another connected traveler sees a committed
   change through ordinary trip sync. The assistant has no approval, booking,
   payment or provider messaging tool.
6. Choose **Revoke chat access** for this client before closing settings if
   you want to end access immediately. Closing the panel leaves access active.
   Revocation cannot retract data a client already received. End any external
   client session separately.

If the endpoint fails, continue with the manual planner. Check the latest
confirmed revision before trying again. A changed trip requires a new grant and
preview. A candidate lasts at most two minutes, bounded by both the preview and
submission credentials. Only one proposal can be pending per grant.

If [shared planner sync](device-sync.md#recover-from-a-timeout-or-rate-limit)
is interrupted, the chat controls disappear until the trip is confirmed
again. Reopen **Remote chat** and select the same client. A still-valid
proposal is available through **Review chat proposal**. Recovery does not
repeat a chat submission, grant access, renew a token or approve a change.
If access expired, review the latest trip and start a fresh grant.

## When an approval reply is lost

**Approval unconfirmed** means the planner could not tell whether the
change was saved. Wait for shared sync to show **Confirmed** and check the
itinerary on both devices. If the change is there, no further approval is
needed. The planner never retries a chat approval automatically.

If the change is missing, choose **Check for proposals** or reopen **Remote
chat** and select the same client. If the proposal is still pending, review
the routes again before deciding whether to approve. A newer revision alone
cannot tell you who changed the plan.

If Firestore reports a closed approval transaction, the server checks once
for a receipt from a competing worker in a fresh read-only transaction.
It verifies the current editor or owner, membership version, client, exact
approval request and receipt expiry. A missing or revoked receipt cannot
confirm success. The server issues no second write in this recovery step.

## When the plan changes during review

If someone updates the shared trip while a proposal is pending, the planner
removes the old review and displays a notice next to **Remote chat**. Check
the latest itinerary before retrying, especially if an approval was in
progress. A confirmed approval ends that grant and does not prompt a retry.

For a new proposal, open **Remote chat** and select the same client. Choose
**Allow proposals** again, preview the fields and select **Grant chat access**
only if you agree. Reconnect the client, request a fresh proposal for the
current plan and review it before approving. You can keep planning manually
without reconnecting.

Both notices use a temporary marker for the current session, revision and
approval status. It contains no proposal details. Reloading, signing out or
losing trip access clears the marker. Reopening chat does not restore
permissions.

## Operator integration

For an isolated example with a dedicated issuer, see the
[Claude pilot guide](claude-pilot.md). This is an OAuth **protected resource**.
The operator supplies the HTTPS host,
an OAuth authorization server, registered clients, Firebase sign-in, a trusted
session and a dedicated shared project. None is provisioned by this repository.
Follow the [access](cloud-access.md) and [storage](shared-trips.md) setup first.
Use an authorization code flow with PKCE S256, strict registered redirects and
resource binding. Ensure every client asking for these scopes has explicit
approval. Keep client secrets, signing keys, access tokens and real issuer
configuration out of the browser, logs, repository and exported trip data.

1. Construct [the remote handler](../cloud/remote-mcp.mjs) on the trusted server
   with `createRemoteMcp({ enabled: true, access, issuer, resource, clients, jwks, bindingKey })`.
   Supply the verified trip access adapter, the HTTPS issuer, an exact resource
   of the form `https://planner.example/mcp`, registered client identifiers and
   pinned public ES256 or RS256 signing keys in JWKS format. Client identifiers
   use 1–100 letters, digits, underscores or hyphens. Load a dedicated 32-byte
   random binding key from a server secret manager. All instances must use the
   same key. Rotation invalidates existing tokens. Never provide signing keys
   to the resource server.
2. Register `remoteMcp: remote.extension` in the `extensions` map passed to
   `createSyncHandler`. Use the same access adapter. The app shows the extension
   only when selected. The browser calls the extension through its usual
   authenticated same-origin session. The server checks the current role,
   membership version, permissions and revision inside the transaction.
3. Mount `remote.handle(request)` with standard web Request and Response objects,
   or `remote.nodeHandler` on a Node HTTPS server for exactly `/mcp` and
   `/.well-known/oauth-protected-resource/mcp`. If HTTPS terminates at a trusted
   edge, enable `trustedTlsEdge: true` **only** on its isolated backend. Preserve
   the exact Host header and unmodified request bytes. Do not expose plaintext
   ingress. The endpoint supports stateless Streamable HTTP with JSON responses,
   POST requests up to 64 KiB and a same-origin or absent Origin header. It does
   not implement a GET event stream. Resource metadata and the Bearer challenge
   identify the configured issuer. Publish OAuth authorization server metadata
   and enforce access rate limits at the operator's boundary.
4. In the trusted authorization server, call
   `remote.authorization({ token, tripId, clientId })` after checking the signed-in
   traveler, requested resource, authorized trip selection and registered client.
   Use the native Firebase ID token from the operator's session for this call
   only. Keep this helper private. Use the returned `sub`, `binding`, `grant_id`,
   `client_id` and approved `scope` as signed access-token claims. A grant is
   required before issuance. Restrict scope to the intersection requested and
   approved, including `trip:read` and optionally `trip:propose`. The binding is
   authenticated ciphertext and the subject is client-specific. Neither the
   Firebase UID nor the trip ID belongs in the client-visible token.
5. Sign an `at+jwt` access token with the configured issuer, exact resource as
   its sole audience, a unique `jti`, current integer `iat` and integer `exp`
   at most 300 seconds later. Send it in the Authorization Bearer header only.
   Recheck consent on renewal. Never broaden scopes or roll an old refresh
   token into a new trip grant. Removing the member, revoking the grant or
   changing the trip invalidates access even before JWT expiry. An issuer-only
   logout does not recall an already signed token. Revoke the planner grant
   when ending a session that must stop immediately.

## Stored data and tests

The shared project's server-only `trips/{tripId}/assistantGrants` collection
stores one bounded record per member and client. Records include grant fields,
the owner UID, opaque IDs, a random alias seed, revisions, request hashes and
the validated request for the current offer. The request can include text the
traveler sent to chat. Use only public place descriptions. A native grant
preview expires after two minutes. The backend recomputes candidates from the
current shared plan, preserving the same shortlist of verified shortest detours
as local MCP. No raw chat credentials, profile, private file or trip copy is
stored in this collection.

Configure a Firestore TTL policy on `purgeAt` for this collection group.
Expired records are unusable immediately but physical deletion depends on
the operator's policy. Revocation and trip deletion remove grant records with
the corresponding transaction. Approval replaces the offer with a time-limited
receipt. The trip's request receipt and route version commit together. An
identical retry after a lost response does not create a second version.

Run `npm run test:cloud` after the [emulator setup](cloud-access.md#verify-without-an-account).
The [remote tests](../cloud/tests/remote-mcp.test.mjs) use synthetic signing keys,
a disposable emulator and two isolated 360-pixel Chromium contexts. They
exercise consent, expired credentials, conflicting edits, removal and readmission,
retries, cross-trip denial, the manual fallback and live arrival of an approved
change on another simulated device. The two-session checks also cover a
conflicting edit during review, explicit reauthorization and a rejected
approval. They drop a successful approval reply both before and after the
live update arrives and verify a single change on both screens. A separate
case interrupts the request before it reaches the server and requires a
fresh review before retrying.

**Unverified** · No hosted deployment, external OAuth login, live model or
physical phone was used. A Mac-off trial still needs an approved operator
deployment and a compatible client. Record the phone OS, client version and
grant scopes, turn the host computer off, submit a fictional move, approve it
in the planner and check that exactly one new revision reaches a second phone.
For a separate revocation check, grant read-only access, verify a read,
then revoke access and confirm the next read fails. Keep the evidence free
of tokens, account names and real travel details.
