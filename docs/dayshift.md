# DayShift · Recover a missed visit

The local planner supports missed visits and delay comparisons using saved travel times.
The examples here use fictional stops and costs. The separate roadmap prototype
displays the issue specifications and a scripted chat.

A traveler misses a bookshop visit. From the pending list, they select **Where else does it fit?** The planner shows the best verified opening, the extra walking and cost, and how much time remains before the next commitment. Protecting a break updates the preview. If every option fails, the visit stays pending and the traveler can still edit the day manually.

## One planning workflow

| Responsibility | Owner | Boundary |
| --- | --- | --- |
| Record what happened | [T09](../issues/T09.md) | Each visit has a stable ID. Two visits to one place are valid. An early completion frees only its own future slot. |
| Check a route | [T10](../issues/T10.md) | One JavaScript validator handles local time, travel, feasibility and map order for manual and assistant proposals. |
| Price the change | [T13](../issues/T13.md) | Recalculate the forecast for both days and the trip. Preserve paid amounts, commitments and personal allocations. |
| Find a slot in v0.1 | [T37](../issues/T37.md) | Search this trip’s remaining gaps. Return ranked choices and reasons for rejected gaps. |
| Review, apply and undo | [T24](../issues/T24.md) | Only the planner can commit an approved change. Each trip has one active route version. |
| Explain in chat | [T29](../issues/T29.md) | The optional [MCP workflow](assistant-workflow.md) can preview and submit validated choices with permission. |
| Compare delays in v0.2 | [T38](../issues/T38.md) | Compare two ways to finish the current day. Both reuse the slot search. |
| Sync a shared plan | [T18](../issues/T18.md) and [T19](../issues/T19.md) | The optional Firebase adapter implements the same guarded save and conflict rules. |
| Verify the workflow | [T04](../issues/T04.md) and [T16](../issues/T16.md) | Cover deterministic local cases first, then mobile usability and concurrent edits. |

The existing JavaScript domain layer owns the decisions. It takes a trip snapshot, a local clock and the traveler’s constraints. The existing storage interface supplies the snapshot and saves an approved revision. Saved inputs must support the manual flow with the network, cloud sync and assistant turned off. DayShift adds no database, separate deployment or required AI provider.

Use the active trip’s saved places to prioritize nearby stops. Inspect gaps on both sides and include the start and end of a day. A nearby pin can still be across a river. When transfer times are missing, ask for them and mark the comparison incomplete. Do not claim a global minimum while a potentially better gap remains unresolved. Respect time zones and day boundaries in multi-city trips. A title-only idea or relative day can keep a pending visit until its schedule is known.

A temporary route stays inside its trip. [T31](../issues/T31.md) still owns comparisons between trip scenarios. [T32](../issues/T32.md) still owns the reusable wishlist. A missed stop stays in its original trip unless the traveler explicitly saves it for another trip.

## What the preview must explain

- Compare the original and replacement legs in the same travel mode where applicable. Extra travel equals the two new leg times minus the removed leg time. Show walking separately for mixed modes. Include waits, the visit, protected breaks and downstream effects in the elapsed time.
- Check the next fixed start minus its mandatory entry buffer, opening times, accessibility, daily limits and the return journey. Zero minutes of slack is a tight fit. A negative value rules the option out.
- Among verified slots in each route, prefer the smallest detour. Break ties by traveler preference and then local time and visit ID. Show the neighboring stops on the numbered map and timeline.
- For a meal moved between days, carry its estimate once. For example, moving a USD 20 lunch and replacing a USD 3 estimated ride with two USD 3 rides changes the trip forecast by USD 3. If a fare is missing, show the known subtotal and flag the incomplete comparison. A route approval never posts a charge.

## Fictional acceptance cases

All times below are local to one fictional city. The visits are open during the indicated windows and the legs are walkable. Compute the results from saved inputs whenever the traveler changes a break, goal or time.

### Find another day for the bookshop

The bookshop takes 20 minutes. On Day 2, leave the café at 09:45. Museum entry at 11:00 requires a 33-minute buffer, so arrival is due by 10:27. The direct walk takes 12 minutes. On Day 3, start at 11:00. The hall requires arrival by 11:30 and the direct walk takes 10 minutes.

| Candidate | Walk in + visit + walk out | Extra walking | Arrival | Time left | Result |
| --- | --- | --- | --- | --- | --- |
| Day 2 | 8 + 20 + 9 min | 5 min | 10:22 | 5 min | Recommend |
| Day 2 with a protected 10-minute rest | 8 + 20 + 9 min plus rest | 5 min | 10:32 | −5 min | Keep pending |
| Day 3 | 12 + 20 + 12 min | 14 min | 11:44 | −14 min | Reject |

Day 2 adds 25 minutes to the original leg. With the break protected, neither day fits. If the café is flexible, unvisited and can spare five minutes, offer departure at 09:40. Keep all ten minutes of rest. Show the resulting 10:27 arrival as tight and wait for consent. Otherwise leave the visit pending. Turning the break off restores the first option.

In a **separate test**, change the hall deadline to 11:50. Day 3 then has six minutes to spare. It wins only when the shorter Day 2 detour is unavailable.

### Compare routes after a delay

On a dated day, record completed activities first. Save your current starting
location under **Route settings**, along with the time zone and directed travel
times to the possible next stops. Set a fixed time or confirm a reservation.
Choose **Compare after a delay**. Enter the local departure time directly or
add a delay to the time shown. Switching goals, closing the comparison or
viewing another day in the same trip snapshot keeps these inputs in memory.
Reloading discards unapproved inputs.

The comparison keeps the order of the remaining stops. The first option skips
flexible visits before the next commitment. The second keeps one of them.
Visits with a protected rest stay on both routes. Later commitments,
accessibility rules and the return trip still have to pass validation.
A slower saved walking pace or **I’m tired** favors less walking by default.
Choose an explicit goal to override that preference. Family mode can prioritize
a stop you select among the feasible alternatives.

For each skipped visit, the planner offers the shortest verified detour it
finds after this commitment or on a later day. Missing times can affect that
ranking. Pick up to one optional move with the route. Other skipped visits
stay pending for separate review. Both affected days, pending stops and costs
appear before approval. A late departure requires a fresh comparison.
**Undo approved change** cannot displace a newly confirmed reservation.

A 50-minute delay after the gallery moves the clock from 17:20 to 18:10. A dinner fixed at 19:30 requires arrival by 19:20. The traveler has 70 minutes. Switching between previews must never apply the delay twice.

| Choice | Walk and visit times in minutes | Duration | Time left | Latest start |
| --- | --- | --- | --- | --- |
| Original route via lookout and bookshop | 15 + 25 + 10 + 20 + 15 | 85 min | −15 min | 17:55 |
| Walk less | 10 | 10 min | 60 min | 19:10 |
| Keep one more stop via the lookout | 15 + 25 + 20 | 60 min | 10 min | 18:20 |

Prefer the traveler’s explicit goal. With no preference, suggest the direct option to a tired traveler. Each choice can offer the bookshop once through the same search. If the lookout is skipped, it stays pending. Protect dinner in both options.

Run `node --test tests/delay.test.mjs tests/browser/delay.mjs` after installing
the [development tools](../README.md#verify-locally). The offline browser check
covers a 360-pixel screen, dismissal, approval, reload and undo. The domain
cases include the table above, ambiguous clocks, booking changes and costs
for both days. No weather or transport provider supplies live times.

## Approval and recovery after a save

1. A preview references its trip, parent version, route revision and visit-facts revision. Recheck access and detect an identical retry before attempting a new write. Reject reuse of the same key with a different payload.
2. Apply only when the parent matches `currentVersionId` and both `routeRevision` and `factsRevision` still match. Recheck time, feasibility and the forecast. If the impact changes, ask for a fresh review.
3. Save both days as one change. Derive the schedule, pending list, meals, map and forecast from the committed version. A failed save or dismissal leaves the current state intact.
4. Each route edit, approval or route undo advances `routeRevision` once. A visit confirmation advances only `factsRevision`. After reload, keep the latest actual visit date and note.
5. Guard route undo with the active version ID and route revision. A newer route edit blocks it. A later visit record alone permits it. Overlay current visit records and payments, including expenses recorded after approval. Reusing a discarded option starts a fresh preview.
