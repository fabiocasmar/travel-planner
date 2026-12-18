# Shared trip on two devices

The optional shared page lives at `/shared/` on the operator's authenticated host.
The normal file build still works without an account or server. The shared page
opens one explicitly migrated trip. It never enumerates trips or reads the
device's local planner database.

## Using the page

The header shows the current role, selected scenario and its revision, active
route version, visit revision and shared revision. Owners and editors can add
and rename activities, review a move or a delay, confirm a visit date and undo
the latest route change. Spending editors can also record reviewed expenses.
Viewers can follow the plan. To try the same proposed move on two devices,
open a local
version 1 [proposal file](proposals.md) containing a single `moveVisit`
operation on each.

- **Confirmed** means the server returned the plan. A route edit, visit
  confirmation or other shared record change has its own notification.
- **Pending** means the device has a request without an acknowledgement. It
  retries the same request and expense ID after reconnection, even if the
  earlier response was lost after commit.
- **Offline** shows the last confirmed plan while disconnected. The default
  page keeps one pending request and the open draft in memory only. Closing
  or reloading the page drops unsent changes. Wait for confirmation first.
- **Conflict** keeps the local draft visible with the latest plan. Compare
  before saving again. A stale proposed move requires a new preview. A stale
  undo cannot be redirected to a newer route.

On a dated day with a currency, choose **Add expense**. Check **Paid by**
even when your verified traveler is selected. Choose **Payer only**,
**Equal shares** or **Exact amounts**. Optionally name beneficiaries and
track reimbursements. Select **Review expense** and check the amounts before
**Save expense**. Recording an expense does not send money. A pending offline
payment is verified against the server before submission. The saved day
available after closing the page contains neither payments nor queued
expense drafts. Shared totals show payments before refunds. The forecast
adds route estimates. Confirm the balance with the owner before settling.
See [shared expenses](validation/r15.md) for examples.

A private trip save in the full planner ends the previous shared undo
for guests. The owner can still review the original undo. A guest can
undo an eligible shared edit only with their current permissions and
when the restored schedule passes the protected-stop and route checks.

Undo keeps later shared visit confirmations and payments. If someone records
a visit or expense while you have the undo dialog open, check the updated
counts and itinerary. Choose **Review latest records**, then **Confirm undo**.
Reviewing alone saves nothing. Each new record requires another review.
If someone changes the route, cancel the draft and inspect the new route.
Even another approved move has a different undo target.

Sign out to end the session and clear the view. Loss of access also
clears the page.

### Switch tabs or lock your screen

When the browser marks the shared page hidden, the page cancels its live
wait and pauses automatic retries. Returning to a visible tab checks the
current session and membership before showing the full trip or sending a
pending edit. The page keeps the open itinerary draft in memory during
this check. An intervening change may require comparison with the latest
plan. Owner tools stay hidden until access is verified. A successful
check preserves invitation fields and a selected private file when the
same role and features remain available. Chat also checks the trip revision.

If the page is offline on return, only an unexpired
[day saved on this device](offline-day.md) can appear. Editors can
queue one visit completion on that day. An open draft from the full
trip keeps its editing slot. Reconnect to resume it or choose **Discard
hidden draft** to free the slot for a completion. The contents of that
draft and the rest of the trip stay hidden until access is verified.

If the server rejects a refresh, the page shows **Access check failed**.
The trip stays hidden and any queued change remains unconfirmed. Choose
**Retry** to request another check before editing or replaying a change.
The check respects any existing retry deadline. An expired session or a
revoked membership clears the view and the optional saved day. Closing the
tab still discards in-memory changes.

The hosted server binds each session to the membership version. A role
change replaces that version. An old read or watch receives a denial
even if the same person still has view access through a new invitation.
The tab shows **Access ended** and clears its copy. Sign in again for
the new permissions. An interrupted edit never crosses this boundary.

For adapters that support a view-only downgrade within the same scope,
a pending edit shows **Change rejected**. The page removes the edit from the queue and
updates the saved day to view-only. Offline controls and permitted private files remain available. Check the latest plan to see whether
an earlier attempt reached the server.

### Reopen a move after the plan changes

Choose **Recompute proposal** in the draft, or reopen the file with
**Review proposal file** and recompute. Check the new before and after
order before approving. A file can specify a destination position with
`index`. The first position is `0` in the file and **Position 1** on the
page. The planner counts positions after removing the moving visit.

Recomputing keeps that position even for a move within the same day. If
another traveler already put the visit there, the draft reports that the
position matches. If the destination has become too short, the planner
blocks approval and explains which position is unavailable. Choose
**Cancel draft** and review a revised proposal. No visit moves automatically.

### Recover from a timeout or rate limit

Leave the page open. If a load, listener renewal or write receives HTTP 408
or 429, the client keeps the last confirmed view and retries automatically.
A pending write keeps its original revision, request key and payment ID.
The optional [offline day](offline-day.md) also keeps its queued visit if the
initial session check times out or is rate limited. Its expiry and account
checks still apply.

Retries start at one second and double up to 30 seconds. A longer
`Retry-After` value in whole seconds or standard GMT HTTP date format
extends that wait up to five minutes. The client checks the deadline in
intervals of at most 30 seconds. Disconnecting pauses retries. Coming back
online or selecting **Retry** resumes them without shortening the wait.
Choose **Retry** to restart a stalled access check or pending write.
Automatic reconnect events leave an active request alone.
Signing out, closing the page or receiving HTTP 401 or 403 ends this
client session. Validation errors and revision conflicts require review.
The client never automatically resubmits a rejected edit.

## Compare a delay on two devices

Use a dated trip with a saved starting location, a time zone, a flexible
visit before a fixed stop or reservation, and the required travel times.
Enter route details in the local planner before sharing. The
[mobile pilot](mobile-pilot/README.md) uses the fictional dinner trip.

1. As an owner or editor on a connected device, choose **Compare after a delay**
   on the affected day. Check the departure time and zone, enter the delay in
   minutes and choose **Compare options**. Use zero if the time already
   includes the delay.
2. Compare walking, travel, breaks, cost changes and the margin before the
   next commitment. Only verified routes offer a review button. Check the
   visits that would move to **Pending visits**. Choose **Decline** to leave
   the shared plan intact.
3. Review one option and select **Approve changes**. Wait for **Confirmed**.
   The other device should show the same route, revision and pending names.
   A competing edit requires **Recompute options** and a fresh review.
   **Undo approved change** restores the previous route while retaining
   payments and completed visits.

The server computes both alternatives with the same timing and reservation
checks as the local planner. Comparing and declining write nothing. Each
choice has an opaque identifier bound to the member, trip revision, timing
and displayed impact. Approval rebuilds the candidate in the write transaction.
An expired departure or replaced membership invalidates the choice. The
browser cannot submit a raw delay operation or choose a different result
for the same identifier.

This shared flow leaves skipped visits pending. It does not reschedule them,
change a booking or grant chat access. The local planner also offers a search
for another slot. Pending names and comparisons stay out of the optional
offline day copy.

## Host integration

The [private host](private-installation.md) mounts the shared page with
optional private files and remote chat. To wire up the page directly,
mount [the Node handler](../cloud/sync-handler.mjs) only for the shared page
and its assets and API. Provide the exact HTTPS origin, the [trip access
adapter](cloud-access.md), and trusted server callbacks. Plain HTTP is limited
to loopback development. Never derive the expected origin from request headers.

```js
import { createSyncHandler } from './cloud/sync-handler.mjs';

const shared = createSyncHandler({ origin, access, session, signOut });
```

- `session(req)` resolves the current host session to `{ token, tripId }` or
  returns no session. Use a fresh Firebase ID token from the host's trusted
  authentication flow. Store only an opaque, secure, HTTP-only, same-site
  session cookie in the browser. Keep tokens out of URLs, request logs and
  client storage.
- `signOut(req, res)` invalidates the session and expires its cookie before the
  handler ends the response. Without this callback the page reports that
  the operator's sign-out flow is still required.
- The handler accepts same-origin JSON POSTs at `/shared/api`. It binds an
  opaque scope to the verified user and trip, keeps responses uncached, and
  checks membership before dispatch. The plan service verifies the role and
  revisions again in the transaction. The server projects day details,
  payments, pending names and visit dates without personal profiles, private
  notes, provider references or undo snapshots.
- Firestore listeners on the marker and membership document wake one waiting
  request per page. A 15-second timeout renews the session check. Both
  authorization checks compare the revision already read from the marker,
  so a missed notification still yields a change hint at renewal. A new
  authorized read returns the actual plan.
  Disconnecting or hiding the page cancels the wait. A visible page resumes
  with one scoped read before any replay and a single listener. A pending
  request keeps its original key and base revision. Only its own response
  can confirm it.

## Optional hooks

The [entry module](../cloud/sync/start.mjs) calls `mountSharedTrip(options)`
once and receives the [client](../cloud/sync/client.mjs). Default startup
has no offline storage, file service or assistant grant.

| Hook | Data |
| --- | --- |
| `onChange(state)` | Current phase, trip, scope, role, change label and pending request |
| `onConfirmed(snapshot)` | Server-confirmed `{ scope, trip, role }` |
| `onPending(request, scope)` | Exact queued request, then null on acknowledgement or definite rejection |
| `onExit(reason, scope)` | `signedOut`, `denied` or `closed` after clearing the in-memory state |
| `mount(container, { client, state })` | Render optional controls on each trip update |

If a host supplies a saved `snapshot` and `pending` request on startup, verify
local consent, expiry and the intended user first. The server rejects a scope
mismatch. The client exposes `apply`, `preview`, `delay`, `retry`, `signOut` and `close`.
A trusted extension can use `client.extension(name, input)`. Register its
handler in `extensions[name]` and explicitly allowlist any additional static
modules. The handler receives `{ token, tripId, input, access, plans }` and
returns JSON. It must verify its own permissions in the transaction and
filter the response. Trip membership never grants assistant or file access.

### Remote chat

The optional [remote MCP resource](remote-mcp.md) registers as `remoteMcp`.
Its controls load only for a confirmed shared trip with that feature enabled.
The extension checks native approval independently from chat authorization.
Unavailable chat leaves ordinary shared planning controls available. After
reconnection, wait for **Confirmed** and reopen **Remote chat** to check
for an existing proposal. Reconnecting cannot extend a grant.

## Local evidence

With Node from `.nvmrc`, Java 21, both dependency sets and the matching
Chromium and WebKit installed, run `npm run test:cloud`. The [integration suite](../cloud/tests/sync.test.mjs)
uses separate 360-pixel Chromium contexts, disposable host sessions and
Firestore emulator transactions. It checks live changes, viewer restrictions,
conflicting drafts, concurrent approvals, an obsolete file, lost acknowledgements,
offline edits, undo and revocation. Both devices also compare the same delay.
Only one concurrent approval commits. Reload and undo preserve a separately
recorded expense. A separate exercise loses the first response after a payment
commits, then rate limits its retry. Both devices see one expense. Run
`node --test cloud/tests/sync-retry.test.mjs cloud/tests/offline.test.mjs`
to check retry timing and the saved day without starting Firestore.
The suite needs no provider login. Physical phones,
external authentication and a hosted deployment remain unverified.
