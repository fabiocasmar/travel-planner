# Mobile pilot for first-time travelers

**Status** — A first-time visitor completed the startup check on an iPhone.
The wider pilot is still open. See the [field report](evidence.md#field-report)
and [automated checks](evidence.md) for their separate scopes. Use the blank
[session sheet](sessions.md) and [task sheet](tasks.md) for each new session.

## Prepare

1. Arrange a first-time solo traveler, a couple, and a group of at least
   three. Include a small iPhone with Safari and an Android phone with Chrome.
   Cover touch, an external keyboard and a screen reader with people who
   normally use those input methods. Have two independent devices for the
   shared exercise. Record missing coverage as blocked.
2. Use a clean test profile on each device. Ask permission to observe and
   time fictional tasks. Participation is voluntary. Anyone may skip a task
   or stop. Do not collect names, contact details, account identifiers,
   real documents, screenshots or recordings. Keep completed sheets outside
   the repository and agree on when to delete them.
3. Use the same reviewed build for each session. Follow [local setup](../../README.md#verify-locally)
   and run `npm run build` and `node scripts/pilot-fixtures.mjs`. The generator
   prints the paths of three JSON files under a fresh ignored directory. They
   use fictional data starting seven days after generation in UTC. Regenerate
   before another week starts. Transfer only those test files to the approved
   test devices. Use a browser environment that supports local scripts and
   IndexedDB. A file previewer may not run the app. Preflight on a separate
   test profile. The JSON files are test data. Keep the complete client
   build together. If a phone only previews HTML files, use the approved
   private HTTPS origin for the static build. Never share a personal library.
4. Keep chat disconnected for the base tasks. For the shared exercise, use
   an approved test host with [two separate test sessions](../device-sync.md)
   for the same fictional trip. Never reuse personal logins. If unavailable,
   mark that task blocked. Two local tabs cannot demonstrate device sync.
   For H2, use a separate, fresh [shared copy](../shared-trips.md) of
   `dinner.json`. On the trusted host, read the synthetic backup with
   `fromBackup` from `src/domain/trips.mjs`, review that trip and migrate
   it once. Open the same copy on both devices as owner and editor. Use
   the shared page for H2 and the local planner for G, H and I.
   For J and K, follow the [paired trial](shared.md). Generate its trip and
   move proposal together with `node scripts/shared-pilot.mjs` and keep
   them separate from the H2 trip.
5. Use a moderator and a timekeeper where possible. Read only the prompts
   below, one at a time. Let the participant choose a route through the UI.
   Ask what they expect to happen before an irreversible action. Never
   initiate purchases or contact providers.

## Browser capabilities for a fictional trial

Check the actual origin on a separate test profile before starting the
timer. Some mobile browsers expose secure random bytes but omit
`crypto.randomUUID` on a local HTTP origin. The bundled client uses those
bytes to make version 4 UUIDs when needed and leaves browser APIs untouched.
The [browser check](../../tests/mobile/local-start.mjs) covers local
creation, a move, an expense, reload and backup on that origin.

Use only fictional inputs on an isolated test network. A local HTTP trial
does not provide transport security. Never use real trips or credentials
there. For features requiring Web Crypto digests, including converting
an idea or approving a proposal, use a supported secure context. The
shared service requires a separate approved HTTPS host for phone tests.
Mark unsupported tasks blocked and record the origin type.

## First launch and long route

Before giving hints or running timed tasks, offer an outside volunteer only
the README and a clean build. Start a separate ten-minute timer when those
become available. Ask the volunteer to choose any fictional destination,
create a trip without an account and reopen it. Record the actual time
and help received. Do not count this attempt as a first run of task A.

Run the [long route check](long-route.md) after the unaided tasks so
it cannot teach participants the navigation beforehand. Use the
[self-contained route test](long-route.md#check-the-rendered-route-in-one-pass)
to verify the links on the test phone without opening a map provider.

## Run and measure

Start the timer after reading the prompt with the agreed starting screen
visible. Stop when the correct change is confirmed in the UI. Record seconds,
wrong turns, error messages in paraphrase, requests for help and actual hints.
A hint changes the result to assisted. Keep failed attempts and retries on
separate rows. Confirm persistence by reopening the trip after timing.

The targets are **under 60 seconds to move** and **under 30 seconds for a
simple purchase**. Report the number meeting each target out of all attempted
first runs by cohort, device and input method. Report blocked runs separately.
Do not substitute automation durations for participant times.

| Task | Starting screen and prompt |
| --- | --- |
| A | My trips. “Create a two-day trip next week in euros for your party. Use Ari, Lee, Jo and Kim as needed. Add a visit to the pier on day one.” |
| B | Day one with Pier visible. “Move the pier visit to day two.” Time this first attempt. |
| C | Day two itinerary. “You paid EUR 12 for lunch. Record one purchase for yourself.” Time the first attempt. |
| D | Day two. “Rename the activity Pier walk. Check how much you spent, close the day and confirm the changes survived a reload.” Ask pairs and groups to try splitting the purchase after the timed task. |
| E | My trips. “Imagine two days without firm dates. Compare a different three-day option and turn that option into a trip while keeping your first idea.” |
| F | Fresh editor. “The return date is earlier than departure. Try to save it, recover and finish with the correct dates.” Check that typed values remain available and no success is reported on failure. |
| G | Restore the synthetic dinner file through Restore backup. “It is 17:20. You are fifty minutes behind. Keep dinner and see how much walking you can avoid. Compare that to keeping one more stop. Explain your decision.” |
| H | Same preview. “Decline a change. Check the original plan. Now keep the lookout and leave the bookshop for later. Accept the plan, reopen it, find the bookshop, then undo the change.” |
| H2 | Shared dinner on two devices, chat off. “You are fifty minutes behind a 17:20 departure. On phone A compare the routes, decline one option and review keeping the lookout. While that review is open, record EUR 12 for lunch on phone B. Explain what changed. Compare again on both phones, try to approve keeping the lookout together and find the bookshop after reloading. Undo the choice and check lunch on both devices.” |
| I | Restore the synthetic rest file. “Explain where the bookshop could fit. Protect ten minutes to rest. Decide whether to shorten another visit, explain why and check the result after reopening. Undo any approval.” |
| J | Two shared sessions. “One person moves the lookout while the other edits it. Compare the two views, recover from any conflict and verify the same final day.” |
| K | Shared test page. “While offline, record one fictional purchase. Tell us when you think it has been saved.” Interrupt the test connection for about ten seconds, reconnect, then check both devices for one payment. Keep the page open while pending. |
| L | Without chat. “Try the delayed itinerary again without an assistant. Explain whether anything is missing.” If an authorized test connector is available, disconnect it during an open review and check that no change is applied. |

For a second editing exercise, use a fictional two-day trip with a fixed
stop and a second, flexible activity. Ask the traveler to move the fixed
stop to the next day, record that they visited it a day early, postpone the
flexible activity and undo that change. Record warnings, help requests and
whether the visit record survives. Never request an actual reservation change.

Repeat B, C, F and H with keyboard and screen reader users. Check the spoken
context of repeated Move and Edit expense buttons, dialog focus, error
announcement, the save cue, section shortcuts, the pending list and undo.
Record obscured controls, zoom, scrolling and any unexpected focus changes.
Ask each participant to describe what looked saved, what felt confusing and
which step they would change. Stop if personal data appears.

## Observer checks

- A–F should work without the author's help. The solo purchase has no split
  picker. A group sees only its own budget owners and the shared fund. No
  family-specific delay preference should appear before opt-in.
- At 18:10 there are 70 minutes to arrive by 19:20. The original route takes
  85 minutes. The direct route leaves 60 minutes. Keeping the lookout leaves
  10. Dinner stays at 19:30. Decline preserves both days and undo restores them.
- The bookshop detour adds five minutes of walking. The initial five-minute
  margin cannot cover ten minutes of rest. Shortening the café by five minutes
  gives a 09:40 departure and 10:27 arrival, with no spare time. Require both
  consent steps. A participant can decline and leave the visit pending.
- For H2 use the [shared delay controls](../device-sync.md#compare-a-delay-on-two-devices).
  The lunch payment invalidates the open comparison. Recompute before
  approving. Record whether both people submitted or one control became
  unavailable first. Only one route revision should commit. On each phone,
  check the confirmed revision, the pending bookshop and the dinner time
  before undo. Check the original route and one lunch payment after undo.
  Record a missing host or unavailable second phone as blocked.
- For J and K, distinguish a local edit, a pending submission and a server
  confirmation. Keep the shared page open while a purchase is pending.
- Sign out, remove fictional data from test profiles and delete transferred
  files after the session. Retain only the agreed de-identified measurements.
