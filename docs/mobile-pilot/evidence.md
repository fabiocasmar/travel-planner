# Local evidence for mobile pilot readiness

The [mobile suite](../../tests/mobile/pilot.mjs) runs through
`npm run test:mobile` with the repository's Node version and both matching
Playwright browser binaries installed. This optional command is separate from
the Chromium-only browser suite. The local run used Chromium 151.0.7922.34
and WebKit 26.5 in small touch viewports. File navigation was allowed and
the harness blocked non-file requests. The test data are synthetic.

| Automated exercise | Observed outcome in both engines |
| --- | --- |
| One, two and four travelers at 320, 375 and 360 CSS pixels | The date error retained the form. Each party moved and edited a visit, saved lunch once, closed the day and recovered the results after reload. Split controls matched party size. |
| Interrupted write | Aborting an IndexedDB transaction after its row write produced an alert with focus and preserved the entered amount. A retry committed before the successful save cue. |
| Keyboard and accessibility tree | Enter opened an editor, Tab and Shift-Tab moved between fields, Escape returned focus and a section shortcut reached the next action. WebKit on macOS used Option-Tab for buttons. Repeated actions referenced the appropriate activity or charge. |
| Relative days | Choosing a three-day dated scenario preserved the two-day idea and its activity. |
| Delay with chat off | Both alternatives kept the dinner deadline. Decline left the plan unchanged. After approval and reload the deferred bookshop remained discoverable. Undo restored the original stops. Family choices appeared only with explicit opt-in. |
| Protected rest | With a ten-minute break the unadjusted route failed. A shorter café visit required separate consent and approval. The move survived reload, then undo returned the bookshop to pending. |
| Concurrent local tabs | A second tab approved a different delay option. The first tab could not commit its stale preview and reopened the winning plan. |

The [shared suite](../../cloud/tests/sync.test.mjs) ran separately via
`npm run test:cloud` on loopback with Firestore emulation and simulated
identities. Two independent 360-pixel Chromium contexts saw live changes,
preserved a conflicting draft, rejected stale proposals and reconciled a
lost response without posting another expense. The local tab exercise above
remains separate from these shared checks.

The shared dinner exercise used two independent Chromium processes.
Declining left the trip unchanged. A lunch payment from the other session
invalidated the first review. Both sessions then submitted a fresh approval
against the same revision. The emulator
committed one route change and rejected the other request as a conflict.
Both sessions found the bookshop pending after reload. Undo restored the
original route and preserved the lunch payment. Additional checks rejected
viewer access to comparisons, altered timing, another member’s candidate,
a past departure and a candidate from a revoked membership after readmission.

The [paired trial](shared.md) also runs against the generated trip and
proposal in [two Chromium sessions](../../cloud/tests/field-pilot.test.mjs).
Editing the lookout invalidated the pending move. Recomputing allowed
approval, then undo kept the companion's later visit. Reconnecting after
one offline lunch left both pages at revision 6 with one EUR 12 expense
each showing the same shared record after reload.

The [connector suite](../../tests/browser/mcp.mjs) under `npm run verify`
checks that a lost local connection blocks an open approval and preserves the
original plan. The [fixture generator](../../scripts/pilot-fixtures.mjs)
also creates a [16-stop route](long-route.md). The
[long route checks](../../tests/mobile/long-route.mjs) compare every pin,
timeline entry and direction link after restore and reload in both engines
at 360 CSS pixels. Neither the files nor the
measurement sheets contain real participant data.

## Still to measure

No outreach, real travelers, physical Safari or Chrome phones, human task
times, error or help rates, real keyboard hardware, VoiceOver, TalkBack or
live mobile networks were tested. The accessibility checks inspect DOM focus
and semantics. They cannot establish a screen reader's speech, comfort,
readability or usability without help. Physical cross-device DayShift,
hosted sign-in and a live assistant connection on physical phones remain
unverified. The [local CLI trials](../local-mcp.md#live-local-conversations)
used a browser operator automated on a computer. Neither
human timing target has been demonstrated.
