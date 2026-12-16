# Planning in your own chat

The [optional local MCP server](local-mcp.md) supports scoped reads and traveler-reviewed proposals. The setup guide records the [two live CLI trials](local-mcp.md#live-local-conversations) and the limits of those checks. The separate interactive prototype uses scripted fictional data.

## A trip can start as a question

> We have about two weeks in September. We like local food, need rest stops, and want to stay under USD 6,000 for the group. We haven’t decided where to go.

Save a title-only idea. The traveler chooses which preferences to use and grants a compatible client access to that idea only. If a departure city would materially change the estimate, the assistant can ask for it. Dates, passenger identities, and booking documents are unnecessary at this point.

If the traveler chooses a region, the assistant can sketch relative days, surface constraints, and separate known estimates from unknown costs. Without a destination it can help refine the brief. Comparing multiple destinations on the same assumptions comes in the next phase.

> Keep the museum at 2 pm and move the outdoor walk to another day. What would we save?

The planner computes the impact from the current trip revision. It shows both affected days, the fixed visit, changed route legs, and the difference in estimated costs. An incomplete price stays unknown. Approving the change preserves actual charges and fixed commitments. The traveler can also decline it or ask for a revision.

## Connection model

| Phase | Connection | Test before claiming support |
| --- | --- | --- |
| v0.1 | Optional local Model Context Protocol (MCP) server | Try one compatible Codex client and one compatible Claude client. Keep planner cloud sync off. Verify each client independently. |
| v0.2 | [Optional remote MCP resource](remote-mcp.md) in the owner’s cloud deployment | With the host computer off, submit a proposal from a supported phone client. Verify approval and synchronization on a second device. |

Manual planning remains available without an assistant. Travelers authenticate in their chosen client. A connection must never require pasting a chat password, session cookie, or model API key into the planner. Provider access, subscription coverage, external hosting costs, and mobile support require separate verification.

## Local tool boundaries

| Tool | Input | Result |
| --- | --- | --- |
| `get_trip_context` | Empty object with a current grant | Opaque revision, day and visit aliases, fixed status and selected dates, times or estimates |
| `preview_trip_changes` | A brief, operations or a recovery query and base revision | Scoped candidate IDs, proposed order, status and selected impact data |
| `submit_trip_proposal` | A scoped candidate ID, revision and idempotency key | A pending change for the traveler to review in the planner |

A read grant allows the selected context only. Preview and submission require proposal access. The planner owns approval, application, and undo. The assistant has no direct write access to the itinerary or ledger. Booking, canceling, paying, and messaging providers are outside these tools.

## Recover a missed visit

“Can we still visit the bookshop and keep our museum entry time?” is a request to preview a change. The [DayShift workflow](dayshift.md) uses the same three tools and trip permissions as other edits.

1. With proposal access, request a search through `preview_trip_changes` for one pending visit. The local planner returns scoped candidate IDs, relevant neighboring stops, selected timing and forecast changes, and whether information is missing.
2. Chat may explain the ranking or select among tied best fits. The planner verifies the selection. If no slot fits, keep the visit pending and explain the limiting constraint. A suggested change to a flexible stop needs its own consent.
3. Use `submit_trip_proposal` to send the chosen candidate for review. Its base revision identifies the parent route and the route and visit-fact revisions. The planner checks all three again at approval. Expired choices require a new preview.
4. If the assistant fails, retain the current plan. Allow a retry with valid permission or continue the same search manually. A new visit confirmation invalidates an earlier preview but still permits undo of an approved route when the route itself has not changed.

## Trust and recovery

1. Authorize one client, one trip, selected fields, and an access level. Show the outbound context before sharing. Exclude attachments, credentials, personal identifiers, exact bank records, and private notes.
2. Validate proposed operations against the schema and selected trip. Treat external notes and links as data. Reject unknown actions, foreign IDs, and stale revisions.
3. Show the change in local time and base currency. The local MCP tools exclude purchases. Separate expense reviews in the planner require a distinct confirmation showing the payer, budget and any duplicate candidates.
4. Recheck permissions and the revision at approval. Apply all changes together or preserve the original plan. A repeated request must have the same result.
5. Allow undo for an accepted revision. Do not overwrite later independent edits. Revoke the connection immediately on request and invalidate its pending proposals. Revocation cannot retract data already sent to an external client.

## Evidence for a release

Record client name, version, connection type, test date, granted scopes, observed result, and any limitations. Use fictional trips and sanitized logs. Test a denied request, a stale proposal, a duplicate retry, and a revoked grant as well as a successful change. Leave unsupported clients explicitly marked as unverified.

## Related issues

[T24](https://github.com/fabiocasmar/travel-planner/issues/24), [T26](https://github.com/fabiocasmar/travel-planner/issues/26), [T27](https://github.com/fabiocasmar/travel-planner/issues/27), [T28](https://github.com/fabiocasmar/travel-planner/issues/28), [T29](https://github.com/fabiocasmar/travel-planner/issues/29), [T36](https://github.com/fabiocasmar/travel-planner/issues/36), [T37](https://github.com/fabiocasmar/travel-planner/issues/37), [T38](https://github.com/fabiocasmar/travel-planner/issues/38).
