# One shared day offline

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
