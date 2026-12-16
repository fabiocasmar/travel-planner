# Reviewing a change

A planner preview is local. Select **Where else does it fit?** for a pending stop,
then **Review this option**. Compare the original and proposed days, extra travel,
warnings and spending impact. Declining closes the review without writing. Approving
commits one change. A shortfall or changed revision requires another review.

The trip settings also accept a local proposal JSON file up to 1 MiB through
**Review proposal file**. Treat files as untrusted. Inspect the changes and
confirm the active trip before approving. Do not send trip backups to a chat.
A proposal file is neither a backup nor permission to edit the trip.

## Version 1

[The domain module](../src/domain/proposals.mjs) owns the runtime field lists.
`makeProposal(trip, operations, idempotencyKey)` binds a request to `tripId`,
`parentVersionId`, `routeRevision`, `factsRevision` and `schemaVersion` 1.
A single review accepts up to 200 operations and a relative-day extension to
366 days. Larger itineraries remain editable manually. Choose a new stable key
for a changed request. Repeating an approved payload with
the same key has no effect. A different payload with that key is rejected.

| Operation | Review boundary |
| --- | --- |
| `extendDays` | Set a longer relative plan before dates are known. |
| `addVisit` | Add an activity at a zero-based offset with an optional duration, cost and protected break. |
| `editVisit`, `moveVisit`, `postponeVisit` | Reference one visit by ID. Do not alter fixed commitments or completed occurrences. |
| `recoverVisit` | Use one locally calculated candidate. Recheck the clock, route and costs. Confirm any shorter visit separately. |
| `delayChoice` | Review one day, an absolute local start time, the optional retained visit and at most one verified move together. |
| `recordExpense` | Review one actual purchase, possible duplicates, currency, payer and budget owner. Require a separate payment confirmation. |

For `delayChoice`, the planner uses `dayId`, `startTime` in local HH:MM,
`keepId` (a flexible visit ID or null) and `move` (null or a skipped
`visitId`, target `dayId` and zero-based gap `index`). It recomputes the route,
slot and costs from the current saved inputs. The delay is applied once
before creating the operation. No booking reference enters the review.

Use `previewProposal` for a read-only comparison. Only the planner calls
`approveProposal` after review and checks the latest local snapshot. The storage
revision protects the interval between review and commit. A rejected operation or
failed save leaves the previous snapshot untouched. Approval never contacts a provider.

**Undo approved change** restores the previous route if the current version
and route revision still match. Actual visits and payments persist. Use the expense
editor to correct a recorded purchase. Reusing an old selection after a new route
edit requires a fresh proposal.
