# Versioned shared trips

The optional server adapter runs beside [trip access](cloud-access.md). It has no
automatic connection to the browser's local library. The default application
imports neither the Admin SDK nor cloud credentials. Use Node.js 24.14.0,
Java 21 and the [local emulator checks](cloud-access.md#verify-without-an-account).

## Choose a copy to share

1. Keep a private local backup. For the first rehearsal, create a fictional
   trip and use that trip only. Never supply an entire local database.
2. Review the output of `sharedCopy(trip)` before granting access. The copy
   includes destinations, stop names and addresses, dates, participant names,
   expenses, budget allocations, visit status, route details, reservation terms
   and the selected scenario reference. Review every free-text label. A venue
   or payment description may itself contain personal information.
3. The copy omits provider codes, private notes, available cash, cutoff dates, receipt reconciliation details, wrap-up reflections, personal
   preparation tasks, prior undo snapshots and old proposal receipts. Private
   browser stores such as profiles, wishlists and shortlists are absent. An
   initial share resets the storage revision to one but preserves record IDs,
   route version, route revision and visit facts.
4. On the trusted server construct `createCloudTrips(access)` with the verified
   adapter. Call `migrate(token, reviewedTrip)`. Keep the same snapshot for a
   retry. Only the original owner can repeat it. A different initial snapshot
   cannot overwrite the saved trip. Invite verified recipients separately.

## Server calls

| Operation | Behavior |
| --- | --- |
| `load(token, tripId)` | Return a validated snapshot and the current role for one known trip. |
| `preview(token, tripId, proposal)` | Recalculate a review for an editor or owner using the shared domain engine. |
| `apply(token, tripId, { key, base, operation })` | Validate the role, request identity, parent version and all three counters in one transaction. Use a new stable key per intended change and `baseOf(trip)` from the last confirmed snapshot. |

Supported commands are `add`, `edit`, `move`, `complete`, `expense`, `approve` and
`undo`. The server accepts a bounded operation instead of an arbitrary client
replacement. An approval must include the reviewed impact. The domain engine
computes it again before a write, including any separate payment confirmation.
Duplicate submissions with an identical request key and body return the latest
snapshot. An actor cannot reuse a key with different input. On a stale write,
keep the local draft, fetch the current trip and request a fresh review.

The revision marker at `trips/{tripId}` contains no itinerary. Under that root,
`parts` stores the validated core and separate records for days, payments, facts,
reservation terms, route inputs, undo data and receipts. A move updates changed
records only. The server reads the complete trip for validation on each write.
Read cost grows with the trip. Version entries track parentage and request
receipts prevent duplicate submissions. Version entries are not historical
backups. The ordinary undo action only reverses the most recent eligible route
change and keeps subsequent charges and visit confirmations.

The adapter limits a part to 800,000 JSON bytes, and a transaction to 480
changed parts and 8,000,000 JSON bytes of changed data. Firestore also enforces
its own limits. A larger trip needs a different, staged migration strategy. No
record in a failed transaction is published.

## Recovery exercise

Run `npm run test:cloud` after installing the separate cloud dependencies. The
emulator tests migrate a fictional 30-day trip, repeat it, interrupt a move,
race two submissions and check that an unrelated day remains untouched.
The [same recovery exercise](../tests/shared-recovery.mjs) also runs against
in-memory storage.

For a failed migration keep the original local trip and confirm that neither
its shared marker nor its access registry was created. For a committed trial,
stop sharing, revoke any invitations and memberships, and reopen the original
local trip. Export a private copy of any newer shared data before arranging
deletion. Deleting a parent document alone leaves subcollections behind. Never
roll back an active trip by reimporting an earlier snapshot over later payments.
For a disposable rehearsal, stopping the emulator discards its data. These
checks do not demonstrate a hosted deployment or a production restore.
