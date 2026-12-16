# Use a local MCP client

The planner works offline with MCP off. To connect one trusted client, let the client start a local Node process over standard input and output. Keep the planner open in a browser on the same computer. No Firebase project, planner account, model keys or chat credentials are required in the planner. A chat provider may process or retain anything you share with its client.

## Start the planner

1. Use the [local development setup](../CONTRIBUTING.md#develop-locally) with Node 24.14.0 for reproducible checks. Run `npm run build` from the checkout. Keep the built files and the source checkout together.
2. Choose **one** client configuration below. Replace `/absolute/path/to/travel-planner` with the checkout path on this computer. Configure the server locally in your client. If the client cannot find Node, use its absolute executable path. Keep credentials and machine-specific paths out of this repository.
3. Start the MCP client. It launches the process and keeps its standard streams open. Check its server status and confirm the process started without a port conflict. Open [the loopback planner](http://127.0.0.1:43851/) in a trusted browser profile. Only use this address while your own planner process is running.
4. Save an idea or open a local trip. Choose **Chat access** and verify the client label. Keep **Read only** or choose **Read, preview and propose**. Select any additional fields. Expand **Preview outgoing context**, inspect the exact context, then choose **Grant access**.
5. Review submissions in **Review chat proposal**. Inspect both days, estimates, warnings and constraints before **Approve changes** or **Decline**. Approval uses the ordinary planner save and undo path. Reopen the trip to check the saved result. Choose **Revoke access** at any time while connected. Stop the client to end the process.

**Codex CLI** uses a TOML server entry.

```toml
[mcp_servers.travel_planner]
command = "node"
args = ["/absolute/path/to/travel-planner/scripts/mcp.mjs", "--client", "codex"]
```

**Claude Code** uses a JSON server entry.

```json
{
  "mcpServers": {
    "travel-planner": {
      "command": "node",
      "args": ["/absolute/path/to/travel-planner/scripts/mcp.mjs", "--client", "claude"]
    }
  }
}
```

The browser origin includes the port. Keep the same browser profile, host and port to find your trips again. Opening the static `file:` package uses separate browser storage. There is no automatic migration or sync. A private backup can transfer a trip between origins if you explicitly choose to do so. Protect that file and keep it out of chat.

Only one process can use a port at a time. To switch clients on the same draft, stop the first process, launch the second with the same port, reload the page and grant access again. To use a different port, append `"--port", "43852"` to the arguments and open the matching address. That creates a separate storage origin. Never forward the port, expose it on a network or reuse the same origin for unrelated local applications. Another application serving this exact browser origin could access its storage.

## Disable local chat

Choose **Revoke access** in the active trip. Disable or remove the planner
server entry from the client configuration and stop its process. The browser
can still use the file client independently. Back up a loopback trip before
switching origins. Revocation leaves local records and any previously shared
client data in place.

## What the client receives

Each process accepts a single consenting tab. The client label is a local configuration choice. It cannot authenticate an account or distinguish conversations sharing that process. Use a dedicated session and only a trusted client. Requests arrive over stdio. The loopback server serves the built planner, checks the host and validates the origin, session and tab for browser requests. No trip database is kept on the server. Its diagnostic output contains the local address or a generic failure.

The standard context contains the access level, an opaque base revision, relative day order, aliases for days, upcoming and pending visits, and fixed status. Calendar dates, visit times and durations, and estimates with currency each require an extra selection. Previews return proposed order, feasibility and incomplete information. The same time and cost choices control travel, walking, slack and forecast changes. A first plan marks new stops as `new` until approved. The traveler sees the actual places in the local review.

The outbound projection omits raw record IDs, names, destinations, free text, notes, coordinates, account data, operator settings, attachments, reservation references, identities and ledger rows. Combinations of dates, times and prices may still identify a trip. Send only public place descriptions and non-sensitive instructions in chat. The server rejects additional fields and the planner screens common contact and booking patterns in proposed text. Free-form text can still contain sensitive details. Revocation cannot retract anything already shared with a client.

## Exercise the three tools

Use fictional data. Read permission allows only `get_trip_context` with an empty object. Proposal permission also allows the following sequence.

1. Ask for a two-day first plan on an empty idea. Read the context and use `preview_trip_changes` with its `baseRevision` and `brief` containing `{"text":"Two easy days in Bay"}`. This uses the planner's local brief rules. Treat sample venues, fares, walking times and hours as unverified.
2. Choose a returned candidate. Call `submit_trip_proposal` with exactly that `baseRevision`, its `candidateId` and a new `idempotencyKey`. Reuse the same key and candidate only for a retry. A pending result means the traveler can review the proposal in the planner. It makes no changes.
3. Approve locally and grant fresh access. Request the new context. To move the first stop to day two, preview the new revision with `operations` containing one `moveVisit` object. Supply `type`, the first stop's `visitId` and the second day's `dayId` from the new context. Compare before and after, submit the chosen preview and review again locally.
4. For a pending stop, use `recovery` with its `visitId` instead of a brief or operations. The same local search as manual recovery offers up to 16 verified choices tied for least extra travel. `unresolved` signals incomplete information, and `truncated` means more ties exist. The planner rechecks the selected option. If no feasible choice is returned, keep the stop pending. Review constraints and any changes to other visit durations manually in the planner.

The three tools cannot approve, save, undo, record purchases, book, cancel, pay or message anyone. A grant expires after 15 minutes at most. Saving, leaving the trip, reloading, revocation or loss of the process ends access. A preview lasts two minutes. Only one proposal can wait for review. The latest saved trip and permissions are checked before review and approval. Changed revisions, unknown choices and malformed requests fail without applying the proposal. An unanswered request or lost browser heartbeat ends the session after about ten seconds. Continue manually or reconnect and obtain a fresh grant, context and preview. An expired or revoked session cannot retry.

## Local evidence

### Live local conversations

On 2026-12-16 the two signed-in clients below each ran an authorized
English-language trial on a new fictional idea. Each used a temporary
configuration, a separate Chromium profile and the same three planner tools.
Firebase and planner cloud sync were off. The planner browser was restricted
to loopback. The clients contacted their own model providers.

| Client | Model used in the successful run | Result after approval and reload |
| --- | --- | --- |
| Codex CLI 0.162.1 | `gpt-6.1-terra` | Three days with 2, 2, 2 visits, then 1, 3, 2 after the move |
| Claude Code 2.1.150 | `claude-sonnet-4-6` | Three days with 2, 2, 2 visits, then 1, 3, 2 after the move |

In each trial the client made eight calls in one guided conversation. A
local relay passed the stdio frames between the real client and the planner
process. It waited while the browser operator completed each planner review
and refreshed access. The operator was automated with Playwright. Only the
planner approved changes. Neither client received a file, an approval tool
or access to another trip. The model chose the tool calls using the supplied
task instructions. Local brief and route rules computed the estimates.

To repeat manually, use a separate fictional idea and client process for
each trial. Get authorization for any provider usage first. Run the prompts
in sequence, pausing for review.

1. Grant proposal access and **Travel and visit times**. Leave calendar dates
   and price sharing off. Ask the chat to read the current idea and preview
   “Three relaxed days in Lisbon” with dates and budget left open. Request
   a second preview with the refinement “Less walking”. Ask it to compare
   the previews and submit only the revision for review.
2. Both previews showed days one through three. The estimated walking time
   fell from 12 to 4 minutes each day. The initial draft was still empty.
   Review and approve in the planner, reload, reopen the idea and grant
   access again. Ask for a fresh read. Expect two visits on each day.
3. Ask what changes if the first flexible visit moves to day two. Have the
   client preview that single move with the new aliases and submit the
   proposal. Check the order, approve in the planner, reload and reopen.
   Grant access again and request the final visit counts. The third day
   stayed unchanged. Both clients described the estimates and uncertainties.
4. Revoke access. A subsequent read against the same server was denied
   in both trials. End the client process and remove the test profile.

The [offline regression](../tests/browser/mcp.mjs) replays the Lisbon brief
without a model or a subscription. The [brief tests](../tests/brief.test.mjs)
separately verify fixed stops. The live idea started empty. No travel facts,
venues, fares or service availability were independently verified. Desktop
apps, other versions, physical phones, remote authentication, unattended
operation, provider retention and human usability were outside these runs.

### Local transport tests

Separate checks on 2026-12-16 used local storage with cloud sync off. No model, login, real account or real travel data was used.

| Client or harness | Connection and permissions | Observed result |
| --- | --- | --- |
| Codex CLI 0.162.1 | Local stdio, temporary app-server thread and isolated browser | Enumerated three tools and called them via `mcpServer/tool/call`. Read denied before consent. An approved first plan reopened with two stops per day. After local approval of a proposed move it reopened with one and three. Revocation denied subsequent reads. |
| Claude Code 2.1.150 | Local stdio, isolated CLI configuration and browser | `claude mcp list` reported a connection. In a second run the CLI used all three tools. After traveler approval and reload the two days went from two stops each to one and three. Access was revoked in the UI. |
| Node 24.14.0 and 26.0.0 harnesses with Chromium | Real stdio child process and loopback UI, read and proposal grants | Verified denial, revocation, first plan, local approval and reload, moving a stop and reopening, missed-visit recovery, a conflicting edit in another tab and loss of the connection during approval. |

Run `node --test tests/mcp-*.test.mjs tests/browser/mcp.mjs` after installing the project's test dependencies and Chromium. The harness uses the two local configuration labels and synthetic trips. Codex used direct tool calls without a model turn. For Claude Code, a loopback-only test endpoint returned a fixed sequence of scripted tool requests. The real CLI handled MCP and the planner performed validation. The script had no built-in tools, credentials for an external provider or permissions beyond the three planner tools. Both checks used fresh client directories, temporary ports and Chromium to grant access, approve and reload the draft.
