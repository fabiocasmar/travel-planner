# Selected days offline

Use this feature only on a **personal device**. It requires HTTPS or a
loopback test origin, service workers, browser storage and Web Locks.
The installed shortcut alone saves no trip. Someone with access to this
browser profile can read the saved itinerary without your password.
**Revocation cannot reach a disconnected device.** Access is checked
online after a successful sign-in. Reconnecting with an expired session
does not establish whether membership changed. The selection may remain
visible until the original 24-hour deadline, even after revocation.
Clearing site data also removes any unsent changes.

## Choose the days

1. Connect and open **Open shared view** in the owner planner, or open
   an invited trip. Expand **Keep days on this device**. Check between
   one and fourteen dated days from one trip. A trip without dates does
   not offer this control.
2. Choose **Save selected days**. Wait for the count, age and expiry,
   then open **Open saved days**. Replacing a selection requires another
   explicit save and a current connection. Resolve queued visits first.
3. Reopen the installed Google planner or the shared page when offline.
   The separate self-hosted reader opens from the shared page. A link
   for another trip cannot open this copy. The language menu is available
   in the reader. English and Spanish labels leave your place names intact.
4. Owners and editors can check the actual date and choose **Complete**
   for a stop. Up to thirty distinct visits can wait together. A viewer
   can read saved visits. **Waiting to sync** means this browser has the
   record and the server has not confirmed it.
5. Reconnect in the reader or choose **Sync now**. Reopening the Google
   planner online also checks pending work for the active trip. The
   service verifies the current membership and trip revision. All queued
   visits commit together. If the access check fails before sending,
   you can still add visits to the unsent batch. Once the device sends
   a batch, you cannot record more visits on any saved day until the
   server confirms it or you resolve a conflict. Reconnect and choose
   **Sync now**. The reader retries with the same key and visits, even
   after a reload. Check the live trip before recording an uncertain
   visit again. If sign-in expires, use the original account to sync.
   When online, the server redirects an expired session to sign-in,
   including a direct link to the saved reader. Sign in again to open it.
   The sign-in page shows no trip details. While disconnected, the cached
   reader can still show the chosen days within their original lifetime.
   A reachable server and an unavailable Google sign-in still require
   authentication. The local queue stays on the device until expiry,
   removal, sign-out or a confirmed loss of access.
   When a different trip is active,
   choose **Open saved days** and **Return to saved trip**. A verified
   account change, role loss or replaced invitation clears the old
   record. An explicit sign-out discards the queue. If the owner changes
   only spending or reservation visibility while keeping you an editor,
   sign in again and review your saved visits against the live trip.
   A queued batch cannot automatically use the new permissions.
   A viewer with uninterrupted access can keep a read-only copy after
   the same visibility changes. Signing in again does not reset expiry.
   If the host verified that your original access continues, the reader
   remains usable without a connection after a trip switch or permission
   change. New visits can join an unsent queue. The check must succeed
   again on the saved trip before a visit can sync. An unverified account
   switch or a link to a different trip keeps the selection hidden.
6. When a conflict appears, open the live trip to check the latest facts.
   The reader does not silently apply visits to a different revision.
   For unsent visits that still match, check the dates and use
   **Confirm visits on revision** to approve the latest version. A
   conflicting stop or uncertain delivery still needs manual review.
   If an edit won the race and the server verified that your request
   never committed, choose **Check latest trip** and explicitly confirm
   the matching stops on the new revision.
   **Discard queued visits** and **Confirm discard** keep the saved
   days when they are still available. **Remove saved days** removes
   the entire local copy. If a queue exists, choose **Confirm removal**
   or **Cancel**. A changed queue requires a new decision.
   A request that already reached the server may still have committed.
   If a retry confirms the visits after the dates changed, the message
   reports both confirmation and removal of the outdated local copy.
   The same applies when a name or location in the latest version is
   too long to keep offline. If access ends before the response arrives,
   sent visits may already be saved. Ask someone with access to check
   the live trip before trying to record them again.
7. After **Visits confirmed**, check the live trip and choose **Remove
   saved days**. Signing out also removes the copy. When visits are
   pending, cancel the sign-out to keep them or confirm to discard them.
   If the browser says a request was sent, check the live trip before
   recording those visits again. If a second tab changed the queue while
   you were deciding, review its latest state and choose again.
   If the check fails with no pending visits, try **Sync now** when
   connected. No visit needs to be resubmitted for that warning.
   If disconnected, sign out again when connected to end the host session. The reader still
   offers **Sign out** if the saved trip changed or the copy expired.

## What stays on the device

The copy is unencrypted. It includes the trip title, day positions and
dates, activity names, locations, times, explicit stop time zones, fixed
status, visit dates, record identifiers, the revision, opaque trip
membership identifiers, local age and any pending completion request.
It excludes unselected days, notes, participant details, payment and
booking records, attachments, chat, account credentials and access tokens.
The worker keeps a fixed set of reader interface files after opt-in.
It never caches an API response or a personalized page. No background
service sends visits while the reader and planner are closed.

Today uses saved times and travel duration for an itinerary estimate.
Only owners and guests with permission to see reservations receive
estimates that include an entry buffer. Check live booking times before
leaving.
The copy contains no departure origin, fare or reservation record.
The browser keeps timing estimates in a separate, unencrypted entry so
an older reader can still open the original visit queue. The one-day
reader uses `travel-planner:single-day:v1:approach`. The multi-day
reader uses `travel-planner:selected-days:v2:approach`. This optional
entry holds approach durations of up to one day, validated route time
zones, the revision and a local selection identifier or save time.
When a trip is complete, the entry also records that fact so Today
stops suggesting visits. It omits other planning details. Older copies
or devices that lose the optional entry may still show the next stop
until the copy refreshes online.
It contains no trip or stop names, street addresses or coordinates.
A missing or unreadable estimate never deletes a pending visit or
blocks review of a route-only edit. Open the live trip for directions.

Removing, revoking or expiring a copy in the current reader also removes
its estimates. A previous cached reader or an older open tab can remove
the selection without recognizing those estimates. In that case they
remain until you open the current sign-in page, planner, shared trip or
reader. Clear site data before lending the device if you cannot return
to the updated app.

A late stop remains available for two hours after its scheduled start
if the local date changes. **Yesterday** identifies the previous date.
Marking that stop visited uses the current date at the stop. The payment
summary always uses today's date where the traveler has access.

The expiry window starts with explicit saving. Opening the copy or
reconciling visits cannot extend it. The browser purges expired records
and the reader cache when it next checks them. The self-hosted one-day
option can then be used again. A device with a closed browser can
retain stored bytes beyond expiry. Remove the copy or clear site data
before lending the device to someone else.

Keep automatic time settings enabled. The reader and sign-in page
compare device time against the save time and the latest observed time.
The device keeps just these two timestamps alongside the copy. A reversal
of more than five minutes from a recorded observation removes the copy
and unsent visits. Transmitted visits might already be on the trip.
The 24-hour deadline relies on device time. A change while the browser
is closed cannot be detected unless the new time precedes a recorded
observation. A full store can limit recent observations to the current
reader. This local check cannot defend against someone who controls
the device clock or edits its storage.

## Earlier self-hosted one-day option

The earlier **Offline access** control is still available on the separate
self-hosted shared page. It uses an independent format. Finish its pending
completion and remove that copy before choosing multiple days. Upgrading
does not silently copy other days or translate an existing request.
The following instructions apply to that one-day option.

The file planner already works offline. This option is for the separate [shared page](device-sync.md).
It requires HTTPS or a loopback test origin, browser storage and a service worker.
Offline saving is disabled until someone chooses a day on this device.

1. On a **personal device**, open **Offline access** while connected. Select the dated day and **Save day offline**.
2. Check the saved revision, save time, age in minutes and expiry. Closing and reopening the shared page without connectivity shows the saved day. A confirmed refresh updates the copy. It expires 24 hours after the last confirmed save.
3. You can mark one visit on that day complete. The app stores its ID, actual date, request key and expected revision so the same operation can retry after a restart. Other pending changes in a normal connected session only live in memory. Wait for **Confirmed** before closing the page after other edits.
4. Reconnect to check the server revision. The server verifies membership again and refuses stale changes. A stale completion stays visible for review when the day changes. A replaced membership or a missing copy invalidates its pending request. Use **Remove offline copy** to forget the saved day.
5. Sign out to discard the copy and any queued completion. If disconnected, also sign out of the hosting application when back online. Clearing browser data removes this device's copy.

The day is unencrypted. People using this browser profile could see the trip title, stop names,
times, locations and visit status. Server revocation cannot reach a disconnected device until it
reconnects. An explicit denial clears the copy. The browser stores only the chosen day in local
storage. The service worker caches a fixed list of public interface files. It never caches the
session API, ledger, attachments, private notes, access tokens or receipts. The public interface
may remain available after sign-out without trip data.

The emulator suite opens a separate Chromium page with requests disconnected, saves one
completion, closes that page, reconnects and checks the stored facts and sign-out. It also
tests revocation, expiry and malformed local records. No background sync or notification
service runs while the page is closed.
