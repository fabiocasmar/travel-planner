# Mobile pilot evidence

## Automated checks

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

The [on-device check](long-route.md#check-the-rendered-route-in-one-pass)
was exercised separately in isolated Chromium and WebKit profiles. The
[regression tests](../../tests/mobile/route-check.mjs) confirm both views
retain the original links after a full reload. They also cover an incorrect
destination in both views, two swapped markers, a displaced path point and
the loss of the saved trip. These are simulated faults on the test computer.

## Field report

On 2026-12-16 the moderator confirmed that one consenting, first-time
participant outside the development project used Safari on an iPhone.
The participant started from the complete local client served over private
Wi-Fi via a QR code. The browser build used the same client source as
`8ff045f`. This was an observation reported by the moderator. No device
identifiers, account details, destinations or recordings were collected.

| Exercise | Observed result | Timing |
| --- | --- | --- |
| First launch | Created a fictional trip and reopened it from the list without an account or help. | Under ten minutes. Exact seconds were not recorded in this report. |
| Solo trip | Moved a visit, saved a single expense and closed the day independently. The changes persisted after reopening. | No separate move or purchase times were supplied. |

The moderator did not need to edit a file or redeploy the client for
the move. The move and purchase time targets remain unverified.

## Hosted browser acceptance

On 2026-12-16 the project owner accepted two independent browser engines
for the remaining functional checks in #16 and #19. These results cover
WebKit 26.5 at 375 CSS pixels and Chromium 151 at 360 CSS pixels. Each
used a different invited account on an isolated HTTPS service. The
planner and database ran in the cloud. All trip data was fictional.

- A rename invalidated the other browser's open preview. Reopening the
  proposal and recomputing it allowed both travelers to submit a move
  against revision 2. The host accepted one and returned HTTP 409 for
  the other. Both browsers displayed revision 3.
- Undo preserved a later visit date and one EUR 12 ferry payment on both
  pages after reload. A subsequent rename blocked an older undo.
- In the dinner exercise, a 50-minute delay left 70 minutes for an
  85-minute route. Declining kept the original plan. An expense invalidated
  the next preview. Both browsers reviewed fresh options. Only one approval
  took effect. Dinner stayed at 19:30, Bookshop remained pending on reload
  and undo restored the route while retaining one lunch payment.
- Sign-out initially displayed success before the host ended the session.
  With the fix, the first authenticated page request after the success
  message returned HTTP 401 in both browsers.

## Optional field measurements

The original field questions below remain unmeasured. They are outside
the revised release criteria. Browser durations do not measure human speed.

One person's experience cannot establish success rates across cohorts.
Complete the couple and group tasks and include a physical Android device.
External keyboard use, VoiceOver, TalkBack and mobile network behavior
need field observations. Automated focus checks cannot establish how
controls sound or how comfortable they are to use.

Physical cross-device delay review and protected rest, hosted sign-in
and live chat on phones remain unverified. The separate
[local CLI trials](../local-mcp.md#live-local-conversations) used browser
automation on a computer.
