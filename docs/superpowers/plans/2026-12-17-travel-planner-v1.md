# Travel Planner 1.0 Implementation Plan

**Goal**  Deliver 38 thoroughly tested improvements, independently accepted and deployed. The 40 previously completed issues are outside this count.

**Spec**  Each linked issue contains its acceptance criteria, required failure scenarios and deployed journey. The private Travel Planner project (board 1) is the live tracker. Filter by milestone to distinguish these six releases from the original work.

**Architecture**  Keep the offline file client independent. Use the existing Google and Firestore boundary for hosted trips, with server authorization per trip and role. Stage hosted assets from the build allowlist and deploy only to the intended private environment.

**Tech stack**  Node 24.14.0, ES modules, Playwright, Java 21, Firestore emulator, Firebase Spark and Vercel Hobby.

## Global constraints

- Keep the application available in English and Spanish. All code, comments, tests, records, tickets and documentation use English. Translated strings are confined to application resources.
- Retain the free personal plans. No new billing, automatic purchases, live invitations to outside accounts, public repository changes or published releases without explicit owner authorization.
- Use one issue branch, worktree and pull request per feature. Preserve prior commits. Follow the subagent-driven development workflow for parallel tasks.
- Keep test data fictional, logs sanitized and deployments independent of the development computer. An emulator run cannot stand in for a deployed test.
- Track each criterion on the issue and update the project manually for Ready and Testing. Use Related to while checks remain. Add Closes only after all gates pass and the deployed build is verified.
- This file is the implementation plan. Use the linked issue checklists for current outcomes and the board for status. Never derive acceptance from PR merge or code presence alone.

## Review focus

1. A lost response must not duplicate a payment or restore stale data. R03, R04 and R15 exercise retries and divergence.
2. Permission changes must take effect during an open session and on reconnection. R01, R13 and R21 check revoked access.
3. Currency precision and date changes must survive locale switches and travel across time zones. R08, R15 and R25 verify both boundaries.
4. Empty, offline, quota-limited or degraded environments must retain usable fallbacks. R02, R06, R21, R23 and R24 cover these failures.
5. Verify the shipped tree matches the tested and reviewed source. R33, R37 and R38 verify distribution provenance and safe restoration.

## Checklist for every issue

- [ ] Implement all acceptance criteria and document the complete workflow.
- [ ] Write and pass unit tests with boundary cases.
- [ ] Write and pass integration tests including failures.
- [ ] Write and pass end-to-end tests for the business workflow, edge cases and recovery.
- [ ] Run the full regression suites and investigate every failure or skip.
- [ ] Obtain an adversarial Claude Opus 5.5 review. Fix every finding and repeat until clean.
- [ ] Link the PR, approved revision, passing checks and verified merge.
- [ ] Deploy the reviewed code to the appropriate private environment and identify the serving build.
- [ ] Pass end-to-end checks on the deployed workflow and confirm existing behavior still works.
- [ ] Record sanitized evidence, test commands, outcomes, reviewer result and deployment identity. Confirm zero unresolved findings.

## Delivery sequence for each task

1. Read the linked criteria and existing interfaces in the named files. Record the branch base and reproduce the failing behavior with a unit test. Use the issue's edge cases as negative assertions.
2. Implement the smallest domain, storage, authorization and UI changes required by the workflow. Keep the product usable without optional integrations.
3. Add integration coverage under `cloud/tests` or `tests` and a real browser journey under `tests/browser`, `tests/mobile` or `cloud/tests`. Exercise the user-visible success and failure paths. Confirm the new tests fail before the fix and pass afterward.
4. Stage explicit inputs. Run `git diff --cached --check`, `npm run verify`, `npm run test:mobile` and `npm run test:cloud`. Require all applicable tests, zero failures, no skips, and separate evidence for deployment. Use the release scan on release candidates.
5. Commit the focused change. Give Claude Opus 5.5 the issue criteria, exact diff and relevant sources without private data. Resolve all findings, add regression coverage and repeat until clean. Record the final reviewed commit and Git tree. Changes invalidate prior approval.
6. Open a linked PR, verify CI, check the merged tree and build the exact reviewed version. Record the release fingerprint, rollback target and live identity. Verify the deployed workflow listed below and test adjacent behavior again.
7. Add the test commands, results, review evidence, deployment, validation, remaining risks and PR to the issue. Mark Done only with every box evidenced. Record any blocked step explicitly.

## Roadmap

| Release | Count | First and last task |
| --- | ---: | --- |
| v0.5 · Reliability, privacy and free-tier usage | 6 | R01–R06 |
| v0.6 · Design, languages and dashboards | 6 | R07–R12 |
| v0.7 · Collaboration and expenses | 7 | R13–R19 |
| v0.8 · Travel tools and offline use | 7 | R20–R26 |
| v0.9 · Assisted planning and shared decisions | 6 | R27–R32 |
| v1.0 · Distribution and release readiness | 6 | R33–R38 |

## v0.5 · Reliability, privacy and free-tier usage

Protect edits and reduce idle traffic on the existing personal deployment.

### R01 · Pause shared trip watches in hidden tabs · [#113](https://github.com/fabiocasmar/travel-planner/issues/113)

**P0** · Independent · `cloud/sync/client.mjs`, `cloud/sync/app.mjs`

- [ ] Reproduce and test — Switch visibility rapidly during an edit, a network failure and a role removal. Verify the old session cannot render or submit after revocation.
- [ ] Implement — Cancel active watches and retry timers on hide without losing a draft or a pending edit. On return, gate controls on one fresh, scoped load and restore exactly one watch. Retain idempotency and conflict handling.
- [ ] Verify after deployment — Open the shared view on two pages, hide one, edit on the other and confirm one refresh with the correct revision on return.
- [ ] Complete the full evidence checklist on [#113](https://github.com/fabiocasmar/travel-planner/issues/113).

### R02 · Load only changed owner data when returning to the library · [#114](https://github.com/fabiocasmar/travel-planner/issues/114)

**P0** · Independent · `cloud/library.mjs`, `cloud/workspace.mjs`, `src/storage/cloud.mjs`, `src/storage/cloud-private.mjs`

- [ ] Reproduce and test — Change one of three trips from another session, remove an entry and replay an invalid manifest. Check auth on every request and evict stale data on sign-out.
- [ ] Implement — Use a versioned per-owner manifest to refresh only changed summaries and private entries. Support deletions, legacy records and a cold start. Measure actual Firestore and response savings for an unchanged revisit.
- [ ] Verify after deployment — Reopen the library after an unchanged visit and after a second device updates a trip. Compare read counts and rendered summaries.
- [ ] Complete the full evidence checklist on [#114](https://github.com/fabiocasmar/travel-planner/issues/114).

### R03 · Recover interrupted trip, activity and expense drafts · [#115](https://github.com/fabiocasmar/travel-planner/issues/115)

**P0** · Independent · `src/app.mjs`, `src/ui/hosted.mjs`, `cloud/workspace.mjs`

- [ ] Reproduce and test — Interrupt a create and an edit before and after server commit. Verify that another user, a mismatched trip, a stale revision or corrupted storage cannot submit an old draft. Ensure no duplicate expense.
- [ ] Implement — Auto-save bounded, encrypted, owner-scoped drafts while editing supported forms. On reload or renewed sign-in offer explicit recovery or discard. Clear on confirmed save, cancellation, sign-out or expiry. Keep sensitive form values out of persistent device storage and guest responses.
- [ ] Verify after deployment — Recover an unsaved activity after reauthentication and validate its single committed copy. Check explicit discard and clearing after logout.
- [ ] Complete the full evidence checklist on [#115](https://github.com/fabiocasmar/travel-planner/issues/115).

### R04 · Detect concurrent edits and reconcile the owner's draft · [#116](https://github.com/fabiocasmar/travel-planner/issues/116)

**P0** · R03 · `src/app.mjs`, `src/storage/cloud.mjs`, `src/ui/hosted.mjs`

- [ ] Reproduce and test — Edit the same field, remove a target and lose a save response in separate sessions. A conflict must never silently overwrite another edit or retry a payment twice.
- [ ] Implement — Detect changed revisions on foreground return and on save. Keep unsaved input available for a side-by-side review of changed fields. Let the owner reload or explicitly reapply reviewed changes to a fresh base.
- [ ] Verify after deployment — Edit one trip concurrently from the planner and shared view. Resolve one conflict, then verify both sessions agree.
- [ ] Complete the full evidence checklist on [#116](https://github.com/fabiocasmar/travel-planner/issues/116).

### R05 · Recover deleted cloud trips from a private trash folder · [#117](https://github.com/fabiocasmar/travel-planner/issues/117)

**P0** · Independent · `cloud/library.mjs`, `cloud/workspace.mjs`, `src/ui/trips.mjs`

- [ ] Reproduce and test — Cover expiration without paid scheduled tasks, a storage limit, a repeated delete, conflicting restore IDs and an old guest session. A failed transaction must leave the source usable.
- [ ] Implement — Move deleted personal trips to a bounded owner-only trash folder with a visible retention period, restore and explicit permanent removal. Revoke guests, delegation and active access immediately. Keep private options recoverable and restored trips unshared. Preserve the protected example.
- [ ] Verify after deployment — Trash a synthetic trip with a guest and settings, restore it, verify private data and denied old access, then exercise cleanup on disposable data.
- [ ] Complete the full evidence checklist on [#117](https://github.com/fabiocasmar/travel-planner/issues/117).

### R06 · Show private planner usage and free-tier guidance · [#118](https://github.com/fabiocasmar/travel-planner/issues/118)

**P0** · Independent · `src/storage/cloud.mjs`, `src/ui/hosted.mjs`, `scripts/build.mjs`

- [ ] Reproduce and test — Exercise an interrupted request, a non-ASCII payload, a rejected request and reset during a request. Exclude secrets, account identifiers and trip content. Persist no telemetry.
- [ ] Implement — Display request totals, payload bytes sent and received, failures and timeouts for planner API calls in the current owner page. Explain the measurement window, reset and free quotas. Distinguish observed requests from provider billing units.
- [ ] Verify after deployment — Open the panel as owner, perform planner requests, reset it and sign out. Confirm no extra telemetry request or guest control.
- [ ] Complete the full evidence checklist on [#118](https://github.com/fabiocasmar/travel-planner/issues/118).

## v0.6 · Design, languages and dashboards

Make everyday planning accessible on mobile and desktop in English and Spanish.

### R07 · Redesign My trips for desktop and mobile · [#119](https://github.com/fabiocasmar/travel-planner/issues/119)

**P0** · Independent · `src/ui/index.html`, `src/ui/views.mjs`, `src/ui/styles.css`

- [ ] Reproduce and test — Test an empty collection, duplicates, long titles, right-sized images, narrow screens and a filter with zero results. Verify no remote images load by default.
- [ ] Implement — Use responsive trip cards with destination, dates, stage and a clear next action. Provide search, sorting and filters for upcoming, completed, archived and undated trips. Preserve create, restore and keyboard workflows.
- [ ] Verify after deployment — Create an idea and a dated trip, find both by keyboard and touch, archive one and return from its details.
- [ ] Complete the full evidence checklist on [#119](https://github.com/fabiocasmar/travel-planner/issues/119).

### R08 · Support English and Spanish throughout the app · [#120](https://github.com/fabiocasmar/travel-planner/issues/120)

**P0** · R07 · `src/app.mjs`, `src/ui`, `cloud/google-login.mjs`, `cloud/sync`, `scripts/build.mjs`

- [ ] Reproduce and test — Detect missing translation keys and fallback regressions. Test decimal separators, accented text, long messages, locale changes and unchanged minor units.
- [ ] Implement — Provide a language switcher, English default and Spanish translations for the offline, owner, guest and sign-in interfaces. Localize validation, dialogs, dates, currency and accessible labels. Store the choice without altering trip content. Keep code, comments, tests, tickets and documentation in English.
- [ ] Verify after deployment — Switch languages on a phone, save and reopen the same expense and verify both roles and the offline build retain correct values.
- [ ] Complete the full evidence checklist on [#120](https://github.com/fabiocasmar/travel-planner/issues/120).

### R09 · Build a personal dashboard of upcoming travel · [#121](https://github.com/fabiocasmar/travel-planner/issues/121)

**P1** · R07 · `src/ui/views.mjs`, `cloud/library.mjs`, `cloud/plans.mjs`

- [ ] Reproduce and test — Handle same-day departures, date boundaries, archived trips, ideas only and ties. Never expose another user's dashboard.
- [ ] Implement — Surface the next dated trip, days until departure, open preparation items and shortcuts to relevant trips. Use scoped summaries without fetching every itinerary. Keep suggestions deterministic.
- [ ] Verify after deployment — Create two overlapping trips and a completed trip, verify ordering and navigate to the right preparation task.
- [ ] Complete the full evidence checklist on [#121](https://github.com/fabiocasmar/travel-planner/issues/121).

### R10 · Add an actionable overview to each trip · [#122](https://github.com/fabiocasmar/travel-planner/issues/122)

**P1** · R07 · `src/ui/trips.mjs`, `src/ui/forecast.mjs`, `src/ui/checklist.mjs`

- [ ] Reproduce and test — Test refunds, missing prices, mixed currencies, zero activities, completed trips and timezone boundaries.
- [ ] Implement — Summarize next stop, budget remaining, reservation deadlines and overdue tasks with links to their editors. Show what is unknown and distinguish actual from estimated amounts.
- [ ] Verify after deployment — Open an upcoming trip, act on a reservation and task, record an expense, and verify refreshed totals after reload.
- [ ] Complete the full evidence checklist on [#122](https://github.com/fabiocasmar/travel-planner/issues/122).

### R11 · Duplicate trips as private independent plans · [#123](https://github.com/fabiocasmar/travel-planner/issues/123)

**P1** · Independent · `src/domain/trips.mjs`, `src/ui/trips.mjs`, `cloud/library.mjs`

- [ ] Reproduce and test — Cover leap dates, undated ideas, linked stops, duplicate submissions, cancellation and failure mid-copy. Verify the original does not change.
- [ ] Implement — Offer preview and optional new start date. Regenerate identifiers and shift linked dates safely. Copy route structure and selected planning data while excluding payments, private references, confirmations, history, guests and assistant grants.
- [ ] Verify after deployment — Duplicate a synthetic shared trip and edit the copy. Confirm separate permissions, dates and empty financial history.
- [ ] Complete the full evidence checklist on [#123](https://github.com/fabiocasmar/travel-planner/issues/123).

### R12 · Make core mobile and keyboard flows accessible · [#124](https://github.com/fabiocasmar/travel-planner/issues/124)

**P1** · R07, R08 · `src/ui/controls.mjs`, `src/ui/styles.css`, `cloud/sync/style.css`, `tests/mobile`

- [ ] Reproduce and test — Test 320 px width, large text, zoom, validation announcements, dialog close, both languages and keyboard-only reordering. Verify a real screen-reader walkthrough separately.
- [ ] Implement — Provide predictable focus, labeled controls, keyboard alternatives to dragging, visible focus, readable contrast, reduced motion and touch targets for create, edit, invite and expense workflows.
- [ ] Verify after deployment — Run the create, invite and edit journeys on deployed narrow screens and record keyboard and assistive technology outcomes.
- [ ] Complete the full evidence checklist on [#124](https://github.com/fabiocasmar/travel-planner/issues/124).

## v0.7 · Collaboration and expenses

Give each guest the intended trip permissions and reconcile group spending accurately.

### R13 · Control guest access to itineraries, spending and reservations · [#125](https://github.com/fabiocasmar/travel-planner/issues/125)

**P0** · Independent · `cloud/google-roster.mjs`, `cloud/sync-handler.mjs`, `cloud/sync/invitations.mjs`

- [ ] Reproduce and test — Test legacy permissions, forged requests, changed rights, stale tabs, a revoked link and a guest with different permissions on two trips. Default new invitations to least privilege.
- [ ] Implement — Keep itinerary access independent of optional spending and reservation permissions. Preview exactly what a guest will see. Enforce permissions in server reads, writes, watches, previews and exports. Hide provider references and private notes for every guest.
- [ ] Verify after deployment — Create a route-only invitation, grant expense visibility on one trip and revoke it. Verify the allowed fields from separate sessions.
- [ ] Complete the full evidence checklist on [#125](https://github.com/fabiocasmar/travel-planner/issues/125).

### R14 · Link Google guests to travelers on each trip · [#126](https://github.com/fabiocasmar/travel-planner/issues/126)

**P0** · R13 · `cloud/google-roster.mjs`, `cloud/sync/invitations.mjs`, `cloud/sync-handler.mjs`

- [ ] Reproduce and test — Cover duplicate names, two trips, a removed participant, reassignment, role changes and revoked membership. Never infer identity from a display name.
- [ ] Implement — Let the owner associate an invited account with a participant for one trip and update or remove that association. Show a clear unresolved state. Keep contact details out of shared participant lists.
- [ ] Verify after deployment — Link and unlink a synthetic guest while both sessions are open and verify only the chosen trip changes.
- [ ] Complete the full evidence checklist on [#126](https://github.com/fabiocasmar/travel-planner/issues/126).

### R15 · Record who actually paid and split shared expenses · [#127](https://github.com/fabiocasmar/travel-planner/issues/127)

**P0** · R13, R14 · `cloud/sync/app.mjs`, `cloud/sync-handler.mjs`, `cloud/plans.mjs`, `src/domain/ledger.mjs`

- [ ] Reproduce and test — Validate an unlinked guest, an invalid payer, a zero- or three-decimal currency, stale participants, unauthorized access and retry after an ambiguous response. Never silently assign the first participant.
- [ ] Implement — Make payer explicit and preselect only a verified participant link. Support equal and custom shares, beneficiaries, reimbursements and exact minor-unit rounding. Reuse the owner's payment rules and show a review before saving.
- [ ] Verify after deployment — Have the second traveler pay for three people, retry once and compare the single expense, balances and forecast across views.
- [ ] Complete the full evidence checklist on [#127](https://github.com/fabiocasmar/travel-planner/issues/127).

### R16 · Show group balances and record settlements · [#128](https://github.com/fabiocasmar/travel-planner/issues/128)

**P0** · R15 · `src/domain/ledger.mjs`, `src/ui/ledger.mjs`, `cloud/sync/app.mjs`

- [ ] Reproduce and test — Cover refunds, overpayment, shared funds, rounding, paid-in-full groups, duplicate submissions and unauthorized guests. Verify balances sum to zero.
- [ ] Implement — Calculate who owes whom per currency, show a short settlement plan and let authorized users record or reverse a settlement without initiating a financial transaction. Separate settlements from trip spending.
- [ ] Verify after deployment — Split three payments, settle a balance and reopen both views. Reverse a settlement and confirm original spending is unchanged.
- [ ] Complete the full evidence checklist on [#128](https://github.com/fabiocasmar/travel-planner/issues/128).

### R17 · Expand collaborative itinerary editing for invited editors · [#129](https://github.com/fabiocasmar/travel-planner/issues/129)

**P0** · R13 · `cloud/sync/app.mjs`, `cloud/sync-handler.mjs`, `cloud/plans.mjs`

- [ ] Reproduce and test — Cover a removed stop, stale preview, locked activity, timezone change, role downgrade and reconnect. Never allow an editor to replace a private trip snapshot.
- [ ] Implement — Support time, duration, destination and transport edits, day-to-day moves and a review of scheduling conflicts on mobile. Keep read-only access for viewers and protect reservations and private fields.
- [ ] Verify after deployment — Have an editor reschedule a visit, observe the owner view and try the same action as a viewer.
- [ ] Complete the full evidence checklist on [#129](https://github.com/fabiocasmar/travel-planner/issues/129).

### R18 · Record and display a per-trip change history · [#130](https://github.com/fabiocasmar/travel-planner/issues/130)

**P1** · R13 · `cloud/plans.mjs`, `cloud/library.mjs`, `cloud/sync-handler.mjs`

- [ ] Reproduce and test — Test replayed writes, failed saves, revocation, private fields, deleted trips and retention limits. No email or raw snapshot in guest history.
- [ ] Implement — Record a bounded activity history with timestamp, role-safe author label, operation and affected item on the same transaction as each change. Filter and paginate history. Apply current data permissions to every read.
- [ ] Verify after deployment — Make edits with two roles, verify ordering after reload, then restrict finance visibility and recheck older entries.
- [ ] Complete the full evidence checklist on [#130](https://github.com/fabiocasmar/travel-planner/issues/130).

### R19 · Restore an earlier itinerary version safely · [#131](https://github.com/fabiocasmar/travel-planner/issues/131)

**P1** · R18 · `cloud/plans.mjs`, `cloud/library.mjs`, `src/ui/trips.mjs`

- [ ] Reproduce and test — Cover expired history, concurrent writes, offline retries, a guest restoration attempt and an old version referencing deleted data.
- [ ] Implement — Retain bounded recoverable itinerary versions. Let the owner preview differences, cancel or restore as a new revision while preserving current payments, completed visits, memberships and protected bookings.
- [ ] Verify after deployment — Restore a prior route after a newer expense. Confirm the expense persists and both sessions see the new revision.
- [ ] Complete the full evidence checklist on [#131](https://github.com/fabiocasmar/travel-planner/issues/131).

## v0.8 · Travel tools and offline use

Make essential travel information useful on a phone with unreliable connectivity.

### R20 · Install the private planner on a phone · [#132](https://github.com/fabiocasmar/travel-planner/issues/132)

**P1** · Independent · `cloud/pilot-host.mjs`, `scripts/build-private-pilot.mjs`, `src/ui/index.html`

- [ ] Reproduce and test — Exercise a cold install, update, logout, removed access, expired cookie and unrelated origin. Confirm the standalone file build still opens.
- [ ] Implement — Serve the manifest, app icons, standalone launch and an explicit offline fallback for the trusted origin. Make installation discoverable on Safari and Chromium. Preserve login and deep links. Never cache personalized API responses.
- [ ] Verify after deployment — Install the deployed app on a compatible device, reopen it, update to a fresh build and verify signed-out behavior.
- [ ] Complete the full evidence checklist on [#132](https://github.com/fabiocasmar/travel-planner/issues/132).

### R21 · Keep selected days available offline and reconcile on return · [#133](https://github.com/fabiocasmar/travel-planner/issues/133)

**P1** · R13, R20 · `cloud/sync/offline.mjs`, `cloud/sync/offline-ui.mjs`, `cloud/sync/offline-worker.mjs`, `cloud/pilot-host.mjs`

- [ ] Reproduce and test — Test browser restart without a network, expired storage, an interrupted retry, revoked membership on reconnect and explicit logout. Disclose the limits of offline revocation.
- [ ] Implement — Offer explicit device opt-in for multiple dated days, with age, expiry and removal. Restrict data to safe fields. Queue visit confirmations with stable keys, reconcile against a fresh membership and revision, and handle conflicts visibly.
- [ ] Verify after deployment — Save two days, disconnect, restart, confirm a stop and reconnect. Verify one server change and removal of the local copy.
- [ ] Complete the full evidence checklist on [#133](https://github.com/fabiocasmar/travel-planner/issues/133).

### R22 · Build a mobile Today view with the next useful action · [#134](https://github.com/fabiocasmar/travel-planner/issues/134)

**P1** · R10, R21 · `src/ui/trips.mjs`, `cloud/sync/app.mjs`, `src/domain/routes.mjs`

- [ ] Reproduce and test — Test midnight, summer time, missing location, unscheduled days, denied spending, late arrival, offline copy and a finished day.
- [ ] Implement — Show next stop, local time, directions, departure guidance, weather status and the day's permitted spending. Let the traveler confirm completion and reach the next stop with one clear action.
- [ ] Verify after deployment — Follow a three-stop day on a phone, mark the first visit and verify the next stop and permitted summary after reconnect.
- [ ] Complete the full evidence checklist on [#134](https://github.com/fabiocasmar/travel-planner/issues/134).

### R23 · Add an interactive geographic route map with day filters · [#135](https://github.com/fabiocasmar/travel-planner/issues/135)

**P1** · R13 · `src/ui/routes.mjs`, `src/domain/routes.mjs`, `scripts/build.mjs`

- [ ] Reproduce and test — Cover missing or duplicate coordinates, a long route, date line crossing, offline and provider failure. Keep private trip text and credentials out of tile requests.
- [ ] Implement — Provide an optional real geographic map with pan, zoom, numbered markers, clustering, day filters and links to the itinerary. Use licensed geographic assets or a permitted free source with attribution. Keep a schematic fallback and require consent for third-party requests.
- [ ] Verify after deployment — Show a two-day route, select a marker, switch days and disconnect. Verify navigation and the fallback remain usable.
- [ ] Complete the full evidence checklist on [#135](https://github.com/fabiocasmar/travel-planner/issues/135).

### R24 · Offer optional weather forecasts for dated stops · [#136](https://github.com/fabiocasmar/travel-planner/issues/136)

**P1** · Independent · `src/domain/weather.mjs`, `src/ui/weather.mjs`, `src/storage/weather.mjs`

- [ ] Reproduce and test — Test unavailable dates, missing coordinates, stale cache, rate limits, timeout, revoked consent and an existing manual override. Send only the needed location and forecast parameters.
- [ ] Implement — Fetch a forecast on request with consent using a permitted no-cost source. Show provenance, age, timezone and clothing recommendations. Cache within provider terms and retain manual weather input.
- [ ] Verify after deployment — Request one forecast for a synthetic stop, verify local time and source, simulate unavailable service and recover with manual input.
- [ ] Complete the full evidence checklist on [#136](https://github.com/fabiocasmar/travel-planner/issues/136).

### R25 · Export selected trip events to calendar files · [#137](https://github.com/fabiocasmar/travel-planner/issues/137)

**P1** · Independent · `src/domain/trips.mjs`, `src/ui/trips.mjs`, `scripts/build.mjs`

- [ ] Reproduce and test — Check escaping, folded lines, non-ASCII text, daylight saving, invalid dates, repeated exports and empty selection using an independent parser.
- [ ] Implement — Generate an interoperable iCalendar download in the browser with event selection, stable UIDs, local timezones, all-day dates and safe text. Exclude private notes, payments and confirmation codes.
- [ ] Verify after deployment — Download the deployed file and import in a disposable calendar. Compare times and event counts and verify no duplicate on repeat import.
- [ ] Complete the full evidence checklist on [#137](https://github.com/fabiocasmar/travel-planner/issues/137).

### R26 · Print an itinerary or save a privacy-safe PDF · [#138](https://github.com/fabiocasmar/travel-planner/issues/138)

**P1** · R13 · `src/ui/trips.mjs`, `src/ui/styles.css`, `cloud/sync/app.mjs`

- [ ] Reproduce and test — Check long titles, empty days, multiple currencies, hidden guest sections, print cancellation, both languages and long multi-page routes.
- [ ] Implement — Provide a print preview with selected days and permitted sections, page breaks, legible times and a privacy-safe default. Support browser Save as PDF without uploading data.
- [ ] Verify after deployment — Generate a PDF from the deployed preview. Inspect rendered pages and extracted text for truncation and sensitive fields.
- [ ] Complete the full evidence checklist on [#138](https://github.com/fabiocasmar/travel-planner/issues/138).

## v0.9 · Assisted planning and shared decisions

Support group choices and personal insights with explicit consent and optional user-connected assistants.

### R27 · Guide owners through connecting a personal MCP assistant · [#139](https://github.com/fabiocasmar/travel-planner/issues/139)

**P2** · R13 · `src/ui/hosted.mjs`, `cloud/sync/remote-chat.mjs`, `cloud/remote-grants.mjs`

- [ ] Reproduce and test — Reject mismatched trips, stale approvals, missing scopes, repeated submissions and revoked clients. Preserve manual planning without a connection.
- [ ] Implement — Provide a guided setup with capability checks, explicit trip and data selection, consent preview, expiration and one-step revoke. Offer an approved proposal review inside the owner planner. Require the traveler's own account and explicit provider choice.
- [ ] Verify after deployment — Connect the authorized Claude client to a fictional trip, preview a move, approve once and verify access ends on revocation.
- [ ] Complete the full evidence checklist on [#139](https://github.com/fabiocasmar/travel-planner/issues/139).

### R28 · Replan a disrupted day around weather and protected stops · [#140](https://github.com/fabiocasmar/travel-planner/issues/140)

**P2** · R22, R24 · `src/domain/recovery.mjs`, `src/domain/delay.mjs`, `src/ui/recovery.mjs`

- [ ] Reproduce and test — Cover no feasible replacement, expired forecasts, a missed fixed visit, stale proposals, repeated approval and a completed stop.
- [ ] Implement — Generate explainable options for rain, delay, fatigue and cancellation from available trip data. Show time, cost, protected bookings and skipped stops before explicit approval. Support undo without losing payments.
- [ ] Verify after deployment — Trigger a delay and a weather change on a live synthetic itinerary, approve a feasible alternative and undo it.
- [ ] Complete the full evidence checklist on [#140](https://github.com/fabiocasmar/travel-planner/issues/140).

### R29 · Let invited travelers vote on group decisions · [#141](https://github.com/fabiocasmar/travel-planner/issues/141)

**P2** · R13 · `cloud/workspace.mjs`, `cloud/sync-handler.mjs`, `src/ui/trips.mjs`

- [ ] Reproduce and test — Handle duplicate submits, concurrent closure, revoked members, ties, empty polls and private options. Isolate votes by trip.
- [ ] Implement — Allow the owner to open and close a destination, accommodation or activity poll. Enforce one editable vote per authorized member. Show totals and ties. Apply the outcome to the itinerary only after owner confirmation.
- [ ] Verify after deployment — Vote from separate sessions, change one vote, close the poll and verify totals and denied late changes.
- [ ] Complete the full evidence checklist on [#141](https://github.com/fabiocasmar/travel-planner/issues/141).

### R30 · Compare complete trip alternatives side by side · [#142](https://github.com/fabiocasmar/travel-planner/issues/142)

**P2** · R10 · `src/domain/scenarios.mjs`, `src/ui/scenarios.mjs`, `src/storage/cloud-options.mjs`

- [ ] Reproduce and test — Test currencies without an exchange rate, different party sizes, a deleted alternative and a changed estimate. Preserve originals on cancel.
- [ ] Implement — Compare saved trips and scenarios by destination, dates, duration, pace, cost per person and selected preferences. Explain estimates, missing inputs and trade-offs. Let the owner start from the chosen alternative.
- [ ] Verify after deployment — Compare two saved plans and one scenario. Create a private trip from the winner and verify no inherited guests or charges.
- [ ] Complete the full evidence checklist on [#142](https://github.com/fabiocasmar/travel-planner/issues/142).

### R31 · Add private journal entries, travel recaps and personal statistics · [#143](https://github.com/fabiocasmar/travel-planner/issues/143)

**P2** · R10 · `src/domain/wrap-up.mjs`, `src/ui/wrap-up.mjs`, `src/domain/history.mjs`

- [ ] Reproduce and test — Test double-counted places, missing countries, refunds, incompatible currencies, deleted entries and hidden notes. Exclude unconfirmed visits and private fields from public summaries.
- [ ] Implement — Record dated reflections and favorites. Generate a visual recap of confirmed visits, costs and highlights, plus aggregate personal travel statistics across selected completed trips. Provide a redacted, explicitly reviewed export.
- [ ] Verify after deployment — Write an entry, complete a trip, compare its recap with the personal history and inspect the downloaded redacted result.
- [ ] Complete the full evidence checklist on [#143](https://github.com/fabiocasmar/travel-planner/issues/143).

### R32 · Import reservations from files with an explicit review · [#144](https://github.com/fabiocasmar/travel-planner/issues/144)

**P2** · Independent · `src/domain/provider-review.mjs`, `src/ui/provider-review.mjs`, `src/domain/reservations.mjs`

- [ ] Reproduce and test — Reject malformed or oversized files, active content, ambiguous dates and conflicting payments. Cancel without changes and retry without duplication.
- [ ] Implement — Extend pasted confirmation support to locally parsed text and iCalendar files. Show proposed dates, timezones, amount, cancellation terms and duplicates. Apply only explicitly selected entries. Keep raw documents off the server.
- [ ] Verify after deployment — Import a synthetic booking, reject another, repeat the import and verify exactly one reservation after reload.
- [ ] Complete the full evidence checklist on [#144](https://github.com/fabiocasmar/travel-planner/issues/144).

## v1.0 · Distribution and release readiness

Prepare a reproducible MIT distribution and validate the release candidate on a private environment. Public visibility remains a separate owner decision.

### R33 · Audit the release candidate for personal data and attribution · [#145](https://github.com/fabiocasmar/travel-planner/issues/145)

**P1** · Independent · `scripts/privacy.mjs`, `scripts/privacy-rules.mjs`, `docs/privacy.md`, `docs/attribution.md`

- [ ] Reproduce and test — Use synthetic credentials, a removed historical value, relay and non-relay authors, generated files and symlinks. Distinguish scanner coverage from manual review.
- [ ] Implement — Create a reproducible audit of source, history, assets, package contents and publication metadata. Inventory third-party licenses and the MIT notice. Resolve identity exposure for the intended distribution without rewriting shared history. Review repository discussions and Actions logs before any public transition.
- [ ] Verify after deployment — Run the audit against the exact privately staged release package and record the distribution's hash and reviewed exclusions.
- [ ] Complete the full evidence checklist on [#145](https://github.com/fabiocasmar/travel-planner/issues/145).

### R34 · Make private installation reproducible on free personal accounts · [#146](https://github.com/fabiocasmar/travel-planner/issues/146)

**P1** · R33 · `docs/private-installation.md`, `scripts/build-private-pilot.mjs`, `scripts/check-private-pilot.mjs`

- [ ] Reproduce and test — Test an empty checkout, a missing setting, unauthorized origin, stale credentials, wrong account and disabled optional services. Keep diagnostics redacted.
- [ ] Implement — Provide an English installation guide and a preflight for the offline package, Google login, Firestore and optional chat. Check billing, owner binding, authorized origin, secrets and rollback without enabling paid resources.
- [ ] Verify after deployment — Rehearse from a clean checkout, install the candidate in the approved private environment, create and reopen a synthetic trip and verify anonymous denial.
- [ ] Complete the full evidence checklist on [#146](https://github.com/fabiocasmar/travel-planner/issues/146).

### R35 · Package and safely import community itinerary templates · [#147](https://github.com/fabiocasmar/travel-planner/issues/147)

**P1** · R33 · `src/domain/template.mjs`, `src/integrations/templates.mjs`, `src/ui/copy-template.mjs`, `examples`

- [ ] Reproduce and test — Test unsupported versions, hidden personal data, invalid dates, duplicate IDs, untrusted text and absent examples. Never copy grants or private notes.
- [ ] Implement — Document a versioned format, provide reviewed fictional templates and export a redacted template from a trip. Preview attribution and included fields before importing an independent private copy.
- [ ] Verify after deployment — Export a fictional itinerary, import it into a separate session, edit it and verify the original and permissions are unchanged.
- [ ] Complete the full evidence checklist on [#147](https://github.com/fabiocasmar/travel-planner/issues/147).

### R36 · Create a resettable sandbox demo with fictional trips · [#148](https://github.com/fabiocasmar/travel-planner/issues/148)

**P1** · R33, R35 · `scripts/build.mjs`, `src/integrations/templates.mjs`, `docs/screenshots`

- [ ] Reproduce and test — Check repeated reset, blocked storage, simultaneous planner tabs, offline use, file inspection and all outbound requests.
- [ ] Implement — Build a standalone demo with a guided route, shared-expense examples and one-step reset. Use synthetic data and isolated storage. Exclude production credentials, real users, cloud writes and assistant calls.
- [ ] Verify after deployment — Deploy to an isolated private demo surface, complete the walkthrough, reset it and verify no change to a real library.
- [ ] Complete the full evidence checklist on [#148](https://github.com/fabiocasmar/travel-planner/issues/148).

### R37 · Validate backup, recovery and rollback across releases · [#149](https://github.com/fabiocasmar/travel-planner/issues/149)

**P1** · R05, R18, R34 · `cloud/rehearsal`, `scripts/verify.mjs`, `docs/private-installation.md`

- [ ] Reproduce and test — Simulate an interrupted migration, corrupted archive, incompatible version, duplicate restore and stale guest link. Verify the previous build can reopen compatible data.
- [ ] Implement — Provide a verifiable owner backup and restore rehearsal with schema checks, loss disclosures and a rollback runbook. Preserve supported trip data and regenerate or invalidate access safely. Use only private, disposable fixtures.
- [ ] Verify after deployment — Restore a synthetic library on an isolated deployment, roll back, reopen it and verify trip, payment and permission invariants.
- [ ] Complete the full evidence checklist on [#149](https://github.com/fabiocasmar/travel-planner/issues/149).

### R38 · Deliver the version 1.0 release candidate and publication checklist · [#150](https://github.com/fabiocasmar/travel-planner/issues/150)

**P1** · All 37 preceding tasks · `README.md`, `RELEASE_NOTES.md`, `SECURITY.md`, `package.json`, `scripts/verify.mjs`

- [ ] Reproduce and test — Fail the release check on a missing review, skipped test, mismatched digest, unresolved issue or failed deployment. Check package integrity on a clean install.
- [ ] Implement — Require evidence for all 37 predecessors. Produce versioned, hashed packages, bilingual app walkthroughs and English release notes, support policy and installation links. Verify the exact private distribution and record the public launch decision separately. Keep production data and the repository private unless the owner explicitly authorizes publication.
- [ ] Verify after deployment — Deploy the private candidate and run the full owner and guest journeys, offline package and rollback checks. Record approval scope without publishing the source or tag automatically.
- [ ] Complete the full evidence checklist on [#150](https://github.com/fabiocasmar/travel-planner/issues/150).
