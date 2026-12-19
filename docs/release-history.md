# Work included in v1.0.0-rc.1

This is the first release candidate. The development milestones below
were planning groups. Earlier package files used the placeholder version
0.0.0. There were no release tags for those milestones.

The original 38 tasks defined the first planner. Two later changes added
Google sign-in and owner-managed invitations, then the full hosted planner.
The next 38 items covered reliability, collaboration, recovery and distribution.
The links below open local source documents. Historical specifications
describe the original intent. Their checkboxes are part of those specifications.
See the [release notes](../RELEASE_NOTES.md) for the candidate's scope.

## Initial planning work

| Task | Planning group | Work |
| --- | --- | --- |
| [T01](../issues/T01.md) | v0.1 | Extract a clean copy without traveler data |
| [T02](../issues/T02.md) | v0.1 | Define a single source of truth and a reproducible public package |
| [T03](../issues/T03.md) | v0.1 | Offer a three-day New York example that users can copy |
| [T04](../issues/T04.md) | v0.1 | Separate product tests from tests for the original trip |
| [T05](../issues/T05.md) | v0.1 | Fix vehicle mode and incomplete links |
| [T06](../issues/T06.md) | v0.1 | Automate checks for every pull request |
| [T07](../issues/T07.md) | v0.1 | Prepare the project overview, license, and first release |
| [T08](../issues/T08.md) | v0.1 | Create, save, and restore trips to any destination |
| [T09](../issues/T09.md) | v0.1 | Edit and move activities directly from a phone |
| [T10](../issues/T10.md) | v0.1 | Build the map, meal plan, and route from the same itinerary |
| [T11](../issues/T11.md) | v0.2 | Link reservations, cancellation policies, and payments |
| [T12](../issues/T12.md) | v0.1 | Track payments, budgets, and expense splits without double-counting |
| [T13](../issues/T13.md) | v0.1 | Show the current balance, forecast, and final totals separately |
| [T14](../issues/T14.md) | v0.2 | Tailor weather information, clothing advice, and pacing to each destination |
| [T15](../issues/T15.md) | v0.2 | Wrap up a trip and save unvisited places for later |
| [T16](../issues/T16.md) | v0.2 | Test the workflow with solo travelers, couples, and groups |
| [T17](../issues/T17.md) | v0.2 | Set up a dedicated Firebase project and trip-level permissions |
| [T18](../issues/T18.md) | v0.2 | Split the itinerary into documents and validate every write |
| [T19](../issues/T19.md) | v0.2 | Keep itineraries in sync across two phones |
| [T20](../issues/T20.md) | v0.2 | Isolate documents and test data recovery |
| [T21](../issues/T21.md) | v0.3 | Test a private installation from scratch |
| [T22](../issues/T22.md) | Later | Keep essential trip details available offline |
| [T23](../issues/T23.md) | Later | Reconcile receipts, tips, and charges in different currencies |
| [T24](../issues/T24.md) | v0.1 | Let users review changes proposed in chat |
| [T25](../issues/T25.md) | Later | Explore reservation imports and reminders from travel providers |
| [T26](../issues/T26.md) | v0.1 | Reuse traveler preferences with permission |
| [T27](../issues/T27.md) | v0.1 | Save an idea and develop it into a dated trip |
| [T28](../issues/T28.md) | v0.1 | Turn an incomplete brief into a first trip plan with AI |
| [T29](../issues/T29.md) | v0.1 | Connect a local MCP server to the traveler’s own chat |
| [T30](../issues/T30.md) | v0.2 | Explore destinations that fit a flexible brief |
| [T31](../issues/T31.md) | v0.2 | Compare trip scenarios and choose a plan |
| [T32](../issues/T32.md) | v0.2 | Collect places in a wishlist across trips |
| [T33](../issues/T33.md) | v0.2 | Build a pre-travel checklist from the plan |
| [T34](../issues/T34.md) | v0.3 | Use selected past trips to suggest a better next trip |
| [T35](../issues/T35.md) | v0.3 | Track comparable flight and accommodation prices |
| [T36](../issues/T36.md) | v0.2 | Use authenticated remote MCP from a phone with the Mac off |
| [T37](../issues/T37.md) | v0.1 | Find a new time for a missed visit across the remaining days |
| [T38](../issues/T38.md) | v0.2 | Compare ways to recover the day after a delay |

## Release roadmap

| Task | Planning group | Work |
| --- | --- | --- |
| [R01](validation/r01.md) | v0.5 | Pause shared trip watches in hidden tabs |
| [R02](validation/r02.md) | v0.5 | Load only changed owner data when returning to the library |
| [R03](validation/r03.md) | v0.5 | Recover interrupted trip, activity and expense drafts |
| [R04](validation/r04.md) | v0.5 | Detect concurrent edits and reconcile the owner's draft |
| [R05](validation/r05.md) | v0.5 | Recover deleted cloud trips from a private trash folder |
| [R06](validation/r06.md) | v0.5 | Show private planner usage and free-tier guidance |
| [R07](validation/r07.md) | v0.6 | Redesign My trips for desktop and mobile |
| [R08](validation/r08.md) | v0.6 | Support English and Spanish throughout the app |
| [R09](validation/r09.md) | v0.6 | Build a personal dashboard of upcoming travel |
| [R10](validation/r10.md) | v0.6 | Add an actionable overview to each trip |
| [R11](validation/r11.md) | v0.6 | Duplicate trips as private independent plans |
| [R12](validation/r12.md) | v0.6 | Make core mobile and keyboard flows accessible |
| [R13](validation/r13.md) | v0.7 | Control guest access to itineraries, spending and reservations |
| [R14](validation/r14.md) | v0.7 | Link Google guests to travelers on each trip |
| [R15](validation/r15.md) | v0.7 | Record who actually paid and split shared expenses |
| [R16](validation/r16.md) | v0.7 | Show group balances and record settlements |
| [R17](validation/r17.md) | v0.7 | Expand collaborative itinerary editing for invited editors |
| [R18](validation/r18.md) | v0.7 | Record and display a per-trip change history |
| [R19](validation/r19.md) | v0.7 | Restore an earlier itinerary version safely |
| [R20](validation/r20.md) | v0.8 | Install the private planner on a phone |
| [R21](validation/r21.md) | v0.8 | Keep selected days available offline and reconcile on return |
| [R22](validation/r22.md) | v0.8 | Build a mobile Today view with the next useful action |
| [R23](validation/r23.md) | v0.8 | Add an interactive geographic route map with day filters |
| [R24](validation/r24.md) | v0.8 | Offer optional weather forecasts for dated stops |
| [R25](validation/r25.md) | v0.8 | Export selected trip events to calendar files |
| [R26](validation/r26.md) | v0.8 | Print an itinerary or save a privacy-safe PDF |
| [R27](validation/r27.md) | v0.9 | Guide owners through connecting a personal MCP assistant |
| [R28](validation/r28.md) | v0.9 | Replan a disrupted day around weather and protected stops |
| [R29](validation/r29.md) | v0.9 | Let invited travelers vote on group decisions |
| [R30](validation/r30.md) | v0.9 | Compare complete trip alternatives side by side |
| [R31](validation/r31.md) | v0.9 | Add private journal entries, travel recaps and personal statistics |
| [R32](validation/r32.md) | v0.9 | Import reservations from files with an explicit review |
| [R33](validation/r33.md) | v1.0 | Audit the release candidate for personal data and attribution |
| [R34](validation/r34.md) | v1.0 | Make private installation reproducible on free personal accounts |
| [R35](validation/r35.md) | v1.0 | Package and safely import community itinerary templates |
| [R36](validation/r36.md) | v1.0 | Create a resettable sandbox demo with fictional trips |
| [R37](validation/r37.md) | v1.0 | Validate backup, recovery and rollback across releases |
| [R38](validation/r38.md) | v1.0 | Deliver the version 1.0 release candidate and publication checklist |
