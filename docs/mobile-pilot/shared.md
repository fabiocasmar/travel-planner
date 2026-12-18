# Two-device rehearsal for J and K

Use the [pilot prompts](README.md) with travelers. Keep these checkpoints
for the moderator. Record any hints and retries. Run both tasks on the same
fictional trip with chat disconnected.

## Operator setup

1. Prepare two phones and separate verified test accounts on an approved
   [private host](../private-installation.md). Use clean browser profiles.
   Mark the field tasks blocked if this setup is unavailable.
2. From the checkout root run `node scripts/shared-pilot.mjs` with Node 24.
   It prints two paths in a fresh ignored `.private/shared-pilot-*` folder.
   The trip starts seven days ahead in UTC. Every run uses new IDs. Keep
   the files from one run together and unchanged.
3. On the trusted server, load `shared-trip.json` using `fromBackup` from
   `src/domain/trips.mjs`. Review the [shared copy](../shared-trips.md)
   and migrate it once as the test owner. This server example runs alongside
   the modules in `cloud/` with the host's existing session and the generated
   file path selected by the operator.

   ```js
   import { readFileSync } from 'node:fs'
   import { fromBackup } from '../src/domain/trips.mjs'

   const trip = fromBackup(JSON.parse(readFileSync(backupPath, 'utf8')))
   await planner.plans.migrate(ownerToken, trip)
   ```

   Send a [recipient-bound invitation](../cloud-access.md) to the second
   account through the private test channel and redeem it as editor. Keep
   credentials in the trusted host. Give phone A only `move-lookout.json`.
4. Open `/shared/` for this trip on A as owner and B as editor. Both should
   show **Harbor weekend**, **Revision 1** and **Scenario coast · pilot-1**.
   Day one has Lookout and Gallery. Day two has Pier. The stand-alone file
   planner keeps separate local copies and cannot run this exercise.

## J · Review a conflicting move and undo it

1. On A use **Review proposal file** to open `move-lookout.json`. Wait for
   the preview. Lookout would follow Pier on day two with no price change.
   Leave the preview open without approving it.
2. On B rename Lookout to **West lookout** and save. At revision 2, A should
   still see the draft with the new name and a disabled **Approve move**.
3. On A choose **Recompute proposal**. Check the name, order and forecast
   before approving. At revision 3 both phones should show Gallery on day
   one and Pier followed by West lookout on day two.
4. On B mark Gallery complete for its displayed date. When A sees revision
   4, select **Undo approved change** and **Confirm undo**. At revision 5
   both phones should show West lookout back on day one, Gallery still
   visited and Pier alone on day two.

## K · Reconnect with one pending expense

1. Leave both pages open. Disconnect only B for about ten seconds. On B
   use **Add expense** on day one for a fictional **Lunch** of EUR 12.
   Choose the payer, review the split and select **Save expense**.
   No payment is made. Ask when the traveler thinks the expense was saved.
2. Check that B shows **Pending · waiting for confirmation** and that A has
   no expense yet. Keep B open. Reloading the default page can lose an
   unsent request.
3. Reconnect B without entering another expense. Wait for **Confirmed** and
   revision 6 on both phones. Reload both and verify a single EUR 12 lunch
   on day one and the Gallery visit. Record the actual outage duration,
   both screens' status and any missing or duplicate entries.

Use the [session](sessions.md) and [task](tasks.md) sheets without account
details or screenshots. Sign out, delete the transferred files and remove
the disposable shared trip and access grants after the session.

## Local check

After [workstation setup](../private-installation.md#1-verify-a-clean-workstation),
run `npm run test:cloud`. The [paired test](../../cloud/tests/field-pilot.test.mjs)
uses the generated files, a loopback host, a Firestore emulator and two
independent Chromium contexts. It simulates a disconnect without measuring
human response times. Physical devices and a hosted sign-in still need a
separate field run.
