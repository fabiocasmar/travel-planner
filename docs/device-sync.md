# Shared trip on two devices

The optional shared page lives at `/shared/` on the operator's authenticated host.
The normal file build still works without an account or server. The shared page
opens one explicitly migrated trip. It never enumerates trips or reads the
device's local planner database.

## Using the page

The header shows the current role, selected scenario and its revision, active
route version, visit revision and shared revision. Owners and editors can add
and rename activities, review a move, confirm an actual visit date, record an
expense for the first traveler and undo the latest route change. Viewers can
follow the plan. To try the same proposed move on two devices, open a local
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

Undo keeps later visit confirmations and payments. Sign out to end the
session and clear the view. Loss of access also clears the page.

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
  payments and visit dates without personal profiles, private notes, provider
  references or undo snapshots.
- Firestore listeners on the marker and membership document wake one waiting
  request per page. A 15-second timeout renews the session check. The listener
  sends only a change hint. A new authorized read returns the actual plan.
  Disconnecting cancels listeners and retries use bounded backoff.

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
mismatch. The client exposes `apply`, `preview`, `retry`, `signOut` and `close`.
A trusted extension can use `client.extension(name, input)`. Register its
handler in `extensions[name]` and explicitly allowlist any additional static
modules. The handler receives `{ token, tripId, input, access, plans }` and
returns JSON. It must verify its own permissions in the transaction and
filter the response. Trip membership never grants assistant or file access.

### Remote chat

The optional [remote MCP resource](remote-mcp.md) registers as `remoteMcp`.
Its controls load only for a confirmed shared trip with that feature enabled.
The extension checks native approval independently from chat authorization.
Unavailable chat leaves ordinary shared planning controls available.

## Local evidence

With Node from `.nvmrc`, Java 21, both dependency sets and the matching
Chromium installed, run `npm run test:cloud`. The [integration suite](../cloud/tests/sync.test.mjs)
uses separate 360-pixel Chromium contexts, disposable host sessions and
Firestore emulator transactions. It checks live changes, viewer restrictions,
conflicting drafts, concurrent approvals, an obsolete file, lost acknowledgements,
offline edits, undo and revocation. It needs no provider login. Physical phones,
external authentication and a hosted deployment remain unverified.
