# Travel Planner

Plan a day, rearrange stops and split expenses in English or Spanish.
The standalone planner saves trips in your browser and works offline.
It needs no account, server, map key or AI subscription.

**v1.0.0-rc.1 · Release candidate** · [What's included](RELEASE_NOTES.md) · [Version history](CHANGELOG.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)

## Get the free app

[Download the planner](https://github.com/fabiocasmar/travel-planner/releases/download/v1.0.0-rc.1/travel-planner-1.0.0-rc.1.zip) · [Try the guided demo](https://github.com/fabiocasmar/travel-planner/releases/download/v1.0.0-rc.1/travel-planner-1.0.0-rc.1-demo.zip) · [All downloads and checksums](https://github.com/fabiocasmar/travel-planner/releases/tag/v1.0.0-rc.1)

Extract the ZIP into a new folder and open **index.html** in a Chromium browser.
The planner saves your trips in that browser. Use **Download backup** before
moving the folder or clearing browser data. The guided demo uses two fictional
trips and resets when you reload. Both run offline.

You can use, modify and redistribute the software under the [MIT license](LICENSE).
Include the copyright and license notices with copies.

## Start here

| If you want to… | Start with |
| --- | --- |
| Plan a trip on this device | [Open the local client](#open-the-local-client) and make a backup before switching browsers. |
| Explore without storing a trip | [Try a fictional trip](#try-a-fictional-trip) in the temporary demo. |
| Share a trip with family or friends | [Set up your own private server](docs/private-installation.md) and preview each guest's permissions. |
| Run the tests or contribute | [Verify locally](#verify-locally) with fictional examples. |

The source and downloads do not grant access to any existing planner
installation. Google sign-in and collaboration belong to an optional,
separately configured host. Keep your own account settings and trip data private.

## Try the walkthroughs

In **My trips**, open **Planner walkthroughs**. Select English or Spanish
from the language menu at any point. The first guide takes you through
a dated day and an expense. The second explains how to keep a private
backup and test it in an empty planner. Both guides work offline and
reading them creates no records. Use fictional details for a trial.

[Open the local client](#open-the-local-client) or follow the
[private installation guide](docs/private-installation.md).

## Try a fictional trip

Open the demo ZIP's `index.html`, or run `npm run build:demo` from source
and open `dist-demo/index.html`. Follow the
three-step walkthrough in English or Spanish, then select **Reset demo**
to start over. Both example trips stay in this tab's memory. The demo
works offline and leaves your library untouched. See the [demo guide](docs/demo.md)
for an isolated loopback server and package checks.

## Open the private web planner

On a [Google installation](docs/google-sign-in.md) with the full planner enabled,
choose **Continue with Google**. The owner lands in **My trips**. Start with
**Create my trip**, **Save an idea** or **Restore backup**. Wait for **Saved to cloud**
before closing a new trip. Open it on another device with the same Google account.

To share one trip, open **Manage access** on that trip and invite a Google
account as **Can view** or **Can edit**. Use **Copy link** to send the guest
the address yourself. The guest opens the shared day view. The owner can
also choose **Open shared view** for live collaboration, then **My trips** to
return to the library. Reopen a trip in the full planner to see fresh edits.

### Choose together

Open **Group poll** in a cloud trip. The owner can start a **New poll** about
a destination, accommodation or activity. Use two to eight names that everyone
on the trip may see. Keep private contact, price and booking details out.

Each member, including guests who can only view the trip, can **Save vote**
and **Change vote** until the owner chooses **Close poll**. Select **Refresh
poll** to see other votes. The group sees totals, and you see your own choice
while voting is open. A small group may be able to infer other choices.

Closing the poll freezes the result. A tie or no votes needs another poll.
For a clear winner, the owner can choose **Review outcome** and then **Apply
to trip**. A destination joins the trip's destination list. Accommodation and
activity choices become flexible stops on the selected day. No booking or
payment is made. A new poll replaces the last result.
### Install the private planner

Open **Install Travel Planner** on the sign-in page or in **My trips**.
On iPhone, use Safari’s Share menu, choose **Add to Home Screen** and
turn on **Open as Web App** if shown. When Chrome offers installation,
**Install app** appears above the guide. You can also check the browser
menu. When offline launch is unavailable, you can keep using the planner
online. The browser keeps the guide visible. An installed app hides the
guide and explains that it needs a connection.

Launch Travel Planner from the new icon and sign in when prompted.
The icon opens the planner home page. Keep individual invitation links
separately. If the app starts offline, it tries again when the browser
reports a connection. You can also tap **Try again** to reopen the same
link. The offline screen uses your saved language choice or the browser
language if no choice is available. To take selected days with you, open
the shared trip while connected and choose **Keep days on this device**.
Installation alone saves no trips.

### Recover a deleted cloud trip

Choose **Delete trip → Confirm deletion** to move a personal trip into your
private **Trash**. Guests and connected assistants immediately lose access.
The protected example stays in **My trips**.

You have **30 days to restore** the trip. The server blocks restoration at
the deadline. The private site checks daily for expired copies, even when
nobody signs in. Opening **My trips** or using Trash also triggers cleanup.
Expired copies remain stored until a successful check. Choose **Delete
forever** in Trash for earlier removal.

Choose **My trips → Trash → Restore trip** to recover the itinerary, expenses,
trip preferences, weather, operator settings, shortlist and scenarios. The trip
returns unshared. If a backup already uses that trip ID, the active trip and
the deleted copy both stay intact. Check the deletion times before choosing
between copies.

Trash holds up to 10 trips. When full, restore an entry or choose **Delete
forever → Confirm permanent deletion** to make room. If a trip exceeds the
[recovery size limits](docs/validation/r05.md), it stays active and a separate
dialog offers **Delete permanently (no recovery)**. Cancel to download a
backup first, or check the acknowledgement and confirm to remove this
trip and its private settings without a recovery copy. The offline client
deletes trips directly.

## Open the local client

For a verified release archive, extract each ZIP into its own new empty
directory. The files have no enclosing folder. Keep the standard and
example versions separate so that neither overwrites the other. Open
**`index.html`** in the extracted directory in Chromium.

To build from source, use Node.js 24.14.0 and npm in the repository root.

```sh
npm ci
npm run build
```

Installing the locked tools requires a registry connection or a populated npm
cache. Building replaces `dist/`. Keep personal files elsewhere.

1. Open **`dist/index.html`** and allow local browser storage. **My trips** starts empty.
2. Choose **Create my trip**. Enter a destination and both dates. Add a currency
   to track expenses. Leave travelers blank for a solo trip or separate names
   with commas. Choose **Create trip**.
3. Select **Trip day** and **Add activity**. Enter a name and choose **Save activity**.
4. Return to **My trips**. Reopen your trip to check the saved day.

**Still deciding?** Choose **Save an idea**, give it a name and select **Save idea**.
You can plan without a destination, dates or budget.

![An empty My trips screen with Create my trip and Save an idea](docs/screenshots/start.png)

## Plan and revise a trip

The shortcuts under **Trip day** jump to the itinerary, costs, route, forecast and
trip settings while keeping the day selected. Use **Trip** for preferences, stage,
backup and deletion. Undated plans omit expenses.

The fictional trip below shows an activity and a breakfast payment on the same day.

![A day in Willow Bay with a harbor market visit, breakfast and the remaining budget](docs/screenshots/day-plan.png)

Give an idea an approximate length to start arranging relative days. Choose **Add dates**
to preview the calendar and create a separate trip. Repeating the same conversion
opens the saved copy. Set a stage explicitly or archive a plan from its trip screen.

Choose **Compare destinations** to build a private shortlist on a trip or idea.
Set strict criteria, check the sources for estimates and review any imported options.
The shortlist stays outside backups. See [comparing destinations](docs/shortlist.md).

Optionally use [selected past trips](docs/history.md) to refine a brief. Choose
which insights to include, review the summary and accept each suggestion. The
temporary permission stays local and expires after ten minutes.

Use **Compare scenarios** to explore independent routes, dates and group costs
inside an idea. Review assumptions before creating a separate trip. See
[scenarios and promotion](docs/scenarios.md) for currency and estimate handling.
Choose **Track prices** on a scenario to compare manually recorded or imported
flight and accommodation offers. [Quote tracking](docs/quotes.md) checks whether
terms match and asks before changing an estimate. It never contacts a provider.

Choose **Plan from a brief** to try a first plan before dates are known. Pick the
trip preferences you want to use, review assumptions and refine the plan. The
built-in suggestions use local rules. The external assistant contract is optional.
Review the proposed days before approval. Changing a brief leaves your saved
itinerary untouched until you approve.

Edit or move activities within and across days. Review fixed times and overlaps before
confirming a change. **Done today** records an actual date and note. **Postpone** keeps
an activity in the trip. **Undo last change** retains payments and confirmed visits.

Select **Where else does it fit?** on a pending visit to compare remaining days.
Save the relevant opening hours, duration, directed travel times and day settings
first. The local preview shows why a gap works or what is missing. Try protecting
a break. Shortening another visit requires a saved minimum and separate consent.
Reviewing a choice leaves the route and ledger unchanged. Use **Approve changes**
to commit it or **Decline** to keep the current plan. See [proposal review](docs/proposals.md)
for file previews, payment confirmation, retry protection and undo.

Choose **Compare after a delay** on a dated day with a fixed commitment.
Set the current start location and time zone in **Route settings** first.
Enter the local departure time or add a delay to the displayed time. Compare
walking, rests, remaining time and costs. Review an optional new slot for a
skipped stop with the route. See [DayShift](docs/dayshift.md#compare-routes-after-a-delay)
for an example and the limits of the comparison.

Choose **Replan this day** for a delay, rain, fatigue or a canceled
activity. Check the local departure and extra minutes. For rain, keep
the requested forecast open, use a current manual entry or confirm that
you see rain. A readable manual entry takes priority. Update or remove an
outdated entry in **Weather & clothing** before using the open forecast.
If a manual entry cannot be read, the planner can use the open forecast
for the same stop. Check the weather source on the comparison.
Choose a flexible stop and optionally a replacement from **Pending**.
A scheduled stop with a protected break must stay on the route.
A replacement can have a break if the full visit and break fit.
If the replacement cannot fit, check the listed times or missing travel
details. Verified options to skip the stop remain available.
Compare the walking, time, day cost, protected stops and visits to defer.
**Review option** opens the proposed changes without saving them. Only **Approve changes** changes the itinerary. **Undo
approved change** restores the previous route and keeps later payments.
See [day replanning](docs/validation/r28.md) for limits and examples.

On a day with upcoming visits, choose **Map** between **My trips** and
**Edit trip** to jump to its numbered route. Each directions link shows
its start and end points in the list below the map.

Under **Route & meals**, save coordinates in **Stop details** and open
**Geographic map**. Select a day or **All days**, drag to pan and use **+** or
**−** to zoom. Choose a numbered marker or group and select a stop to jump
to the itinerary. **All stops** includes visits without coordinates.
The local land outlines and the original numbered schematic work offline.
Owners using the hosted planner can also [opt in to street detail](docs/validation/r23.md)
for the open map. This shares the viewed areas, IP address and planner site
with OpenStreetMap.

**Route & meals** uses the current itinerary. Save the day's start, stop opening
hours, accessibility constraints and directed travel times. Suggestions compare
saved estimates, including breaks and entry buffers.
The search checks every permutation of up to six flexible visits and a bounded set
of swaps on longer routes. Review missing inputs and confirm any proposed reorder.

**Weather & clothing** appears for a dated stop with saved coordinates and a time zone.
Enter a local weather estimate manually and choose what you packed. Older entries
are marked as saved data. These readings stay outside backups. There is no automatic
weather feed or change to the itinerary.

In the hosted owner planner, **Review forecast request** previews the
rounded coordinates and forecast hour. To request this stop once, check
**Allow one request to Open-Meteo** and choose **Get forecast**. The
provider can see your IP address and the site origin. Use this option only
for personal, noncommercial trips. The forecast stays in the open panel
for up to one hour. **Forget forecast** removes it. A current manual entry
takes priority for clothing and pace. When it expires, an available fresh
forecast can supply those suggestions without changing your saved entry.
The suggestions still use the packed items, break and accessibility
choices saved for that stop. Turn on **Use trip preferences** to include
your trip settings. These choices stay in the planner and are never sent
to Open-Meteo.
See [weather consent, timing and validation](docs/validation/r24.md).

Choose **Trip** → **Export calendar** to review dated activities and download
the selected events as an iCalendar file. Check the names, locations and
local times before importing. See [calendar export](docs/validation/r25.md)
for time zone rules, privacy and repeat imports.

The forecast separates actual payments, unpaid commitments and remaining estimates.
A missing price keeps the forecast incomplete. Choose a cutoff and cash buffer,
then close each finished day to see the final total. **Export forecast** saves a
local cost summary, separate from a restorable backup.

Open **Prepare for departure** on any idea or trip to add tasks, review suggestions
and assign owners. Confirm the time zone for each deadline. Relative deadlines move
with departure. A cancellation deadline stays fixed until edited in Reservations.
Optional reminders show the owner and due time inside an open dated trip. They do
not send notifications. Task details are included in your private backup.

Track a **Reservations** entry for a dated activity with a currency. Verify
the provider's status before recording it. Moving a visit cannot change an external
booking. Link the original payment and record any refund separately. Backups preserve
the reservation and payment records but omit provider confirmation codes.
**Paste confirmation** reads labeled text on this device. Review attendees, local
time and charges before saving. **Plan to cancel** leaves the reservation active.
See [confirmation review and reminder controls](docs/provider-review.md).

Use **Enter receipt** to review [tips and foreign-currency charges](docs/reconciliation.md).
A pending authorization stays out of spending until you approve the final charge.
Keep exchange rates and dates with your private backup.

Expenses support a shared fund or individual payers. Split a purchase equally or
enter exact shares. Check personal budgets, correct a payment, or link a deposit
to the remaining amount paid. Only recorded transactions count as spending.

Choose a travel mode on the second stop or a later one. Add locations to both stops
to enable directions. Only opening an external link shares the route with the
provider. Configure train, ferry and cable car operator links for an explicit city.
See [transport settings](docs/transport.md).

**Wishlist** keeps places on this device. Save a place from a visit or add one
directly. Choose an idea or trip day to add an independent activity. Removing the
saved place leaves existing visits intact. A share preview omits private notes
and URLs. The wishlist stays out of trip backups.

**Traveler profile** is optional. Preview and select individual fields when creating
a trip. Edit **Trip preferences** to change that copy independently. Both stay in
local browser storage and are excluded from trip backups. Open the profile again to
review, change or delete it. Existing copies remain independent.

Choose **Change stage** and select **Completed** to open **Trip summary**.
Review planned costs and actual spending by category. Unlinked payments appear
under Other unless you assign a category. Save a reflection in your private
backup, send individual places to your wishlist or select stops in **Next adventure**.
Late expenses and refunds update the summary. **Download places** previews the
ordered itinerary without prices, notes, exact locations, dates, travelers or
reservation records. Review names and cities before sharing a file.

## Back up, restore or delete your data

Trips and shortlists use IndexedDB. Preferences, the wishlist, weather entries
and operator settings use local browser storage. Reopen the **same file path in
the same browser profile**. Moving the file, using a private window or clearing
browser data can make saved trips unavailable. There is no automatic sync.

- **Back up** each trip with **Trip → Download backup** before moving the client
  or changing devices. The JSON is unencrypted. Protect it like a travel document.
  It includes private notes and payments. It omits provider confirmation codes,
  the shortlist, profile, trip preferences, wishlist, operator settings and weather.
- **Restore** from **My trips → Restore backup**. Choose one trusted backup and
  check the restored trip. A matching ID protects the existing copy from overwrite.
  Test recovery in a separate browser profile before deleting the original.
- **Delete** a trip with **Trip → Delete trip → Confirm deletion**. An idea with
  no days shows **Delete trip** directly. On **My trips**, use **Traveler profile →
  Delete profile** and **Wishlist → Clear wishlist** to remove those records separately.
  Remove any exported files separately. Deleting a profile leaves existing trip
  preference copies intact.

## Optional chat and limits

Use the [local MCP setup](docs/local-mcp.md) only if you want a trusted chat
client to see selected fields. Grant one trip at a time and approve changes in
the planner. Choose **Revoke access**, disable the server in the client and stop
its process to disconnect. Opening the file directly keeps the connector off.
The local server uses a different browser storage origin. See the [local chat trials](docs/local-mcp.md#local-evidence) for tested clients.
Remote access from a physical phone remains unverified.

Check hours, availability, routes, prices and conditions with the relevant
providers. Map lines indicate visit order. Travel times and offline weather
use manual inputs.
The planner records reservations and spending. It cannot book, cancel or pay.

## Support

For setup trouble, check the file location, browser profile and storage permission
first. Use the **Issues** tab of this repository
for ordinary bugs and suggestions. Share only
fictional examples. Follow [SECURITY.md](SECURITY.md) for a private report and
[CONTRIBUTING.md](CONTRIBUTING.md) for local development.

## Community templates and examples

Choose **Export template** on a trip with scheduled activities. Enter a
public title and credit, review each place and city, and remove anything
private before downloading. The JSON leaves out dates, private notes,
prices, payments, bookings, pending stops, travelers and access rights.

Use **My trips → Open template** to preview a local JSON file up to 1 MiB.
Check its credit and contents. Choose **Use this template**, supply a start
date and select **Create trip** for an independent private copy. See the
[format, privacy guidance and sample files](docs/community-templates.md).

For the optional [New York itinerary](examples/new-york/README.md), run
`npm run build -- --with-example` and choose **View New York example**.
Its estimates are fictional. In the preview, choose **Fictional templates**
for two more routes. Examples load only on request. Rebuild without the
flag to remove them. With no examples directory, the client still builds.

## Optional cloud adapter

Follow the [private installation rehearsal](docs/private-installation.md) to run
the checks from a clean checkout. It covers hosting, sign-in, operating costs,
access removal and [rollback between two commits](docs/private-installation.md#rehearse-a-rollback-between-two-commits).
Neither the build nor the tests deploy a service.

Cloud access is disabled by default. The [trip access guide](docs/cloud-access.md)
covers the separate server package, verified membership, invitations and revocation.
Use `npm run test:cloud` with the locked cloud dependencies, Java 21, Chromium and WebKit to exercise
Firestore rules on a local emulator. See [versioned shared trips](docs/shared-trips.md) for migration, guarded writes and recovery. The standard client needs none of these tools.

The [shared trip view](docs/device-sync.md) is a separate page for a trusted
host with a signed-in session. It listens for saved changes, protects an open
draft when another editor changes the trip and retries interrupted writes.
Install the root dependencies, Chromium and WebKit before the shared browser tests.

The [Google sign-in pilot](docs/google-sign-in.md) lets the owner admit a
specific Google account as a viewer or editor. Share the sign-in address
after adding the guest. The shared page address carries no permissions.

The host can separately enable [private files](docs/private-files.md). Only
the uploader with current access can read a saved file. Expired files cannot
be downloaded. Purge them to remove their stored bytes.

On a personal device, [save selected days offline](docs/offline-day.md).
The copy expires after 24 hours and excludes documents, notes and expenses.
Revocation cannot reach a disconnected device. Reconnect to verify queued
visits before you sign out or remove the copy.

The optional [remote MCP adapter](docs/remote-mcp.md) needs a trusted HTTPS
host, a separate OAuth issuer and explicit per-trip permission. In the
private planner, the owner can use [Assistant setup](docs/claude-pilot.md#traveler-steps)
to inspect the outgoing data, review a proposed change and revoke access.
Browser and emulator tests use synthetic identities. Mobile chat access with the owner's
computer switched off still requires a hosted trial.

## Mobile pilot

The [pilot guide](docs/mobile-pilot/README.md) includes fictional trips, an
unassisted task script and blank observation sheets. Automated touch and keyboard
checks use Chromium and WebKit. A real-device trial remains open. To reproduce
the mobile checks, install both engines with
`npx --no-install playwright-core install chromium webkit` and run `npm run test:mobile`.

## Verify locally

Use the version pinned in `.nvmrc` (currently Node.js 24.14.0) to reproduce pull
request checks. After `npm ci` and installing Chromium and WebKit, run `npm run verify`
from a full checkout. The [read-only workflow](.github/workflows/verify.yml) runs
without deployment permissions or provider secrets. Install Poppler
(`pdftotext`) for the PDF privacy checks. Follow the
[source release guide](docs/versioning.md) to reproduce the release checks.
The historical private installation has a separate evidence contract.
Its `npm run verify:release` command needs records absent from this source tree.

For individual checks, use the commands below.

```sh
npm test
npm run privacy -- dist
npx --no-install playwright-core install chromium webkit
npm run test:browser
```

Install both browsers once per Playwright version. The browser tests use offline builds and an isolated loopback server
for local MCP. Run the privacy check from a full Git checkout after staging intended files.
See the [privacy review](docs/privacy.md) and [client contracts](docs/architecture.md).

Run `npm run test:without-examples` to repeat the product tests and builds in a
temporary copy without destination data. Stage new test files first. With the
optional sample installed, `npm run test:example` checks the reviewed itineraries
separately. See [product test cases and failure classifications](docs/product-tests.md).

## Try the prototype

Open [product-plan.html](docs/product-plan.html) from a local copy of the repository.
The prototype runs in memory and clears your changes when you reload or close
the tab. Use fictional data. Keep the original folder layout to follow the
links to the task specifications.

1. **Save a trip idea** with a name alone, such as “Autumn break”. Add optional places and notes.
2. Compare two destinations using your own estimates in the same currency. Choose one option and add dates. The original idea stays editable.
3. If the dates are set, select **Create my trip**. Switch days, add activities, and return to **My trips** to open a different trip.
4. Try approving, declining, or undoing the scripted chat proposal. This example uses fictional numbers and never contacts a provider.
5. Filter by phase or epic, then open a task to read its scope, dependencies and acceptance criteria.

## The trip lifecycle

| Stage | What the traveler can do in the planned product |
| --- | --- |
| Dreaming | Start an idea without a date or destination. Keep places and notes for later. |
| Exploring | Compare destinations, seasons, pace, and costs. Keep unknown prices visible. |
| Planning | Edit a day-by-day route manually or refine a proposal from a compatible assistant. |
| Preparing | Check bookings, payments, packing, and cancellation deadlines before departure. |
| Traveling | Recover missed visits, compare routes after delays and track actual spending against the plan. |
| Completed | Reconcile final costs and review what the group enjoyed or skipped. |
| Next adventure | Carry selected places and preferences into a separate draft with a fresh ledger. |

## Original planning requirements

- Support independent trips, title-only ideas, reusable preferences, relative days, and local backups. Manual planning must work without an AI account or cloud project.
- Keep the itinerary, map, meals, and spending forecast consistent. Respect fixed stops. Track who paid and whose budget a purchase affects.
- Find room for a missed visit using saved route data. Explain extra travel, costs and time left before the next commitment. Keep a visit pending when no slot fits.
- Let travelers connect their own compatible Codex or Claude client through an optional local Model Context Protocol (MCP) server. The planner checks proposed changes and shows the consequences before approval. The assistant cannot book or pay.
- Test each local client before claiming support. The v0.2 plan included an authenticated remote phone workflow with the computer off.

See [planning in your own chat](docs/assistant-workflow.md) for the permission model, examples, and release checks.

## DayShift trip recovery

The original DayShift plan covers finding a gap for a missed visit, checking costs and protecting fixed commitments. It also describes choices for a delayed day, such as walking less or keeping one more stop.

[Review the planned behavior and worked examples](docs/dayshift.md) · [See the DayShift tasks under E17](#product-epics)

## Product epics

Each epic groups related specifications from the original plan. The first
phase is the earliest planned delivery for that area. To filter tasks, open
the [local prototype](docs/product-plan.html) and choose the corresponding
epic under **Filter by epic**.

| Epic | First phase | Related work |
| --- | --- | --- |
| E01 · Traveler Profiles & Preferences | P0 | [T26](issues/T26.md) |
| E02 · Multi-Trip Management | P0 | [T08](issues/T08.md) |
| E03 · Future Trip Planning | P0 | [T27](issues/T27.md) |
| E04 · AI-Assisted Trip Creation | P0 | [T28](issues/T28.md) |
| E05 · Conversational Trip Management | P0 | [T24](issues/T24.md) |
| E06 · MCP Server & External AI Integration | P0 | [T29](issues/T29.md), [T36](issues/T36.md) |
| E07 · Itinerary Generation & Optimization | P0 | [T09](issues/T09.md), [T10](issues/T10.md), [T05](issues/T05.md) |
| E08 · Budget Planning & Forecasting | P0 | [T12](issues/T12.md), [T13](issues/T13.md) |
| E09 · Destination Discovery | P1 | [T30](issues/T30.md) |
| E10 · Trip Scenarios & Comparison | P1 | [T31](issues/T31.md) |
| E11 · Saved Places & Travel Wishlist | P1 | [T32](issues/T32.md) |
| E12 · Collaborative Trip Planning | P1 | [T17](issues/T17.md), [T18](issues/T18.md), [T19](issues/T19.md), [T20](issues/T20.md), [T21](issues/T21.md) |
| E13 · Pre-Travel Checklist | P1 | [T33](issues/T33.md), [T11](issues/T11.md) |
| E14 · Travel History & Insights | P1 | [T15](issues/T15.md) |
| E15 · Personalized Recommendations from Past Trips | P2 | [T34](issues/T34.md) |
| E16 · Flight & Accommodation Price Tracking | P2 | [T35](issues/T35.md) |
| E17 · DayShift Trip Recovery & Replanning | P0 | [T09](issues/T09.md), [T13](issues/T13.md), [T10](issues/T10.md), [T37](issues/T37.md), [T24](issues/T24.md), [T29](issues/T29.md), [T04](issues/T04.md), [T38](issues/T38.md), [T18](issues/T18.md), [T19](issues/T19.md), [T16](issues/T16.md) |

## Roadmap

These **38 tasks** (T01–T38) describe the original product plan in
dependency order. The task names and dependencies link directly to the
specifications. Original ticket numbers refer to the planning archive.
The [later implementation plan](docs/superpowers/plans/2026-12-17-travel-planner-v1.md)
uses a separate series, R01–R38. Version labels in both plans identify
milestones. See the [release notes](RELEASE_NOTES.md) for shipped versions.

Estimates are the original working-day ranges for one developer familiar with the project, including verification. They exclude waiting time and operating a hosted service. The first three phases total **95–157 working days**. Later options have no estimate yet.

### P0 · v0.1 · Future trip planning with AI

Start with a rough idea. Build a trip manually or use a compatible chat through local MCP. Review changes to the itinerary, routes, and budget before saving. **18 tasks · 49–81 days**

| Task | Original ticket | Dependencies | Effort |
| --- | --- | --- | --- |
| [T01 · Extract a clean copy without traveler data](issues/T01.md) | 1 | — | 1–2 days |
| [T02 · Define a single source of truth and a reproducible public package](issues/T02.md) | 2 | [T01](issues/T01.md) | 1–2 days |
| [T26 · Reuse traveler preferences with permission](issues/T26.md) | 26 | [T02](issues/T02.md) | 2–4 days |
| [T08 · Create, save, and restore trips to any destination](issues/T08.md) | 3 | [T02](issues/T02.md) | 4–7 days |
| [T27 · Save an idea and develop it into a dated trip](issues/T27.md) | 27 | [T08](issues/T08.md), [T26](issues/T26.md) | 3–5 days |
| [T09 · Edit and move activities directly from a phone](issues/T09.md) | 4 | [T08](issues/T08.md) | 4–6 days |
| [T12 · Track payments, budgets, and expense splits without double-counting](issues/T12.md) | 5 | [T08](issues/T08.md) | 3–5 days |
| [T13 · Show the current balance, forecast, and final totals separately](issues/T13.md) | 13 | [T12](issues/T12.md) | 3–5 days |
| [T05 · Fix vehicle mode and incomplete links](issues/T05.md) | 6 | [T02](issues/T02.md) | 1 day |
| [T10 · Build the map, meal plan, and route from the same itinerary](issues/T10.md) | 7 | [T05](issues/T05.md), [T08](issues/T08.md), [T09](issues/T09.md), [T12](issues/T12.md) | 5–8 days |
| [T37 · Find a new time for a missed visit across the remaining days](issues/T37.md) | 37 | [T09](issues/T09.md), [T10](issues/T10.md), [T13](issues/T13.md), [T26](issues/T26.md) | 4–6 days |
| [T24 · Let users review changes proposed in chat](issues/T24.md) | 24 | [T09](issues/T09.md), [T10](issues/T10.md), [T12](issues/T12.md), [T13](issues/T13.md), [T27](issues/T27.md), [T37](issues/T37.md) | 4–7 days |
| [T28 · Turn an incomplete brief into a first trip plan with AI](issues/T28.md) | 28 | [T24](issues/T24.md), [T26](issues/T26.md), [T27](issues/T27.md) | 3–5 days |
| [T29 · Connect a local MCP server to the traveler’s own chat](issues/T29.md) | 29 | [T24](issues/T24.md), [T28](issues/T28.md), [T37](issues/T37.md) | 4–6 days |
| [T03 · Offer a three-day New York example that users can copy](issues/T03.md) | 8 | [T08](issues/T08.md), [T09](issues/T09.md), [T10](issues/T10.md), [T12](issues/T12.md) | 2–3 days |
| [T04 · Separate product tests from tests for the original trip](issues/T04.md) | 9 | [T08](issues/T08.md), [T09](issues/T09.md), [T10](issues/T10.md), [T12](issues/T12.md), [T27](issues/T27.md), [T28](issues/T28.md), [T37](issues/T37.md) | 3–5 days |
| [T06 · Automate checks for every pull request](issues/T06.md) | 10 | [T03](issues/T03.md), [T04](issues/T04.md), [T05](issues/T05.md), [T29](issues/T29.md) | 1–2 days |
| [T07 · Prepare the project overview, license, and first release](issues/T07.md) | 11 | [T01](issues/T01.md), [T03](issues/T03.md), [T06](issues/T06.md), [T13](issues/T13.md), [T24](issues/T24.md), [T26](issues/T26.md), [T27](issues/T27.md), [T28](issues/T28.md), [T29](issues/T29.md) | 1–2 days |

### P1 · v0.2 · Shared planning and travel

Compare destinations and costs, prepare for departure, collaborate privately, and use an authorized remote connection while traveling. Save ideas for next time. **14 tasks · 37–61 days**

| Task | Original ticket | Dependencies | Effort |
| --- | --- | --- | --- |
| [T30 · Explore destinations that fit a flexible brief](issues/T30.md) | 30 | [T27](issues/T27.md), [T28](issues/T28.md) | 3–5 days |
| [T31 · Compare trip scenarios and choose a plan](issues/T31.md) | 31 | [T13](issues/T13.md), [T27](issues/T27.md), [T30](issues/T30.md) | 3–5 days |
| [T32 · Collect places in a wishlist across trips](issues/T32.md) | 32 | [T09](issues/T09.md), [T27](issues/T27.md) | 2–3 days |
| [T11 · Link reservations, cancellation policies, and payments](issues/T11.md) | 12 | [T08](issues/T08.md), [T09](issues/T09.md), [T13](issues/T13.md), [T24](issues/T24.md) | 2–3 days |
| [T33 · Build a pre-travel checklist from the plan](issues/T33.md) | 33 | [T11](issues/T11.md), [T27](issues/T27.md) | 2–3 days |
| [T14 · Tailor weather information, clothing advice, and pacing to each destination](issues/T14.md) | 14 | [T08](issues/T08.md), [T10](issues/T10.md) | 2–3 days |
| [T38 · Compare ways to recover the day after a delay](issues/T38.md) | 38 | [T11](issues/T11.md), [T14](issues/T14.md), [T24](issues/T24.md), [T37](issues/T37.md) | 3–5 days |
| [T15 · Wrap up a trip and save unvisited places for later](issues/T15.md) | 15 | [T09](issues/T09.md), [T11](issues/T11.md), [T13](issues/T13.md), [T32](issues/T32.md) | 2–3 days |
| [T17 · Set up a dedicated Firebase project and trip-level permissions](issues/T17.md) | 17 | [T06](issues/T06.md), [T08](issues/T08.md) | 3–5 days |
| [T18 · Split the itinerary into documents and validate every write](issues/T18.md) | 18 | [T08](issues/T08.md), [T12](issues/T12.md), [T17](issues/T17.md), [T24](issues/T24.md) | 3–5 days |
| [T19 · Keep itineraries in sync across two phones](issues/T19.md) | 19 | [T09](issues/T09.md), [T17](issues/T17.md), [T18](issues/T18.md), [T31](issues/T31.md) | 3–5 days |
| [T20 · Isolate documents and test data recovery](issues/T20.md) | 20 | [T15](issues/T15.md), [T17](issues/T17.md), [T18](issues/T18.md) | 2–4 days |
| [T36 · Use authenticated remote MCP from a phone with the Mac off](issues/T36.md) | 36 | [T17](issues/T17.md), [T18](issues/T18.md), [T19](issues/T19.md), [T20](issues/T20.md), [T29](issues/T29.md) | 4–7 days |
| [T16 · Test the workflow with solo travelers, couples, and groups](issues/T16.md) | 16 | [T07](issues/T07.md), [T10](issues/T10.md), [T11](issues/T11.md), [T13](issues/T13.md), [T14](issues/T14.md), [T15](issues/T15.md), [T31](issues/T31.md), [T33](issues/T33.md), [T36](issues/T36.md), [T38](issues/T38.md) | 3–5 days |

### P2 · v0.3 · Personalization and price tracking

Use selected past trips to personalize plans, track price changes, and rehearse a private installation from scratch. **3 tasks · 9–15 days**

| Task | Original ticket | Dependencies | Effort |
| --- | --- | --- | --- |
| [T34 · Use selected past trips to suggest a better next trip](issues/T34.md) | 34 | [T15](issues/T15.md), [T26](issues/T26.md), [T28](issues/T28.md), [T32](issues/T32.md) | 3–5 days |
| [T35 · Track comparable flight and accommodation prices](issues/T35.md) | 35 | [T13](issues/T13.md), [T31](issues/T31.md), [T33](issues/T33.md) | 4–7 days |
| [T21 · Test a private installation from scratch](issues/T21.md) | 21 | [T16](issues/T16.md), [T17](issues/T17.md), [T18](issues/T18.md), [T19](issues/T19.md), [T20](issues/T20.md), [T36](issues/T36.md) | 2–3 days |

### P3 · Later · Optional enhancements

Explore extended offline access, receipt reconciliation, multiple currencies, reservation imports, and reminders. **3 tasks · To be assessed**

| Task | Original ticket | Dependencies | Effort |
| --- | --- | --- | --- |
| [T22 · Keep essential trip details available offline](issues/T22.md) | 22 | [T19](issues/T19.md), [T20](issues/T20.md) | To be assessed |
| [T23 · Reconcile receipts, tips, and charges in different currencies](issues/T23.md) | 23 | [T12](issues/T12.md), [T13](issues/T13.md), [T20](issues/T20.md) | To be assessed |
| [T25 · Explore reservation imports and reminders from travel providers](issues/T25.md) | 25 | [T11](issues/T11.md), [T19](issues/T19.md), [T20](issues/T20.md) | To be assessed |

## Check the roadmap

Run `node --test tests/roadmap.test.mjs` from the repository root with Node.js 22 or later. The checks compare dependencies, phase estimates, local task links, epic filters and the prototype against the Markdown files. They also verify the local dependency boundary for missed visits. They do not require network access.

## Privacy

Use fictional examples in issues, screenshots, and tests. Keep traveler identities, credentials, confirmation codes, financial records, and private documents out of the repository. Reusing profiles, sharing trips, and granting assistant access each require an explicit choice.

## License

Travel Planner is available under the [MIT License](LICENSE). Both client builds
include this notice. Keep it with copies or substantial portions of the software.
Your private trip records stay separate from the software distribution.

The build uses esbuild (MIT) and browser tests use Playwright Core (Apache-2.0).
Both are development tools. The client ships without either package, browser
binaries, map tiles or bundled forecasts. External direction links open the
selected provider's service under its own terms. See the [attribution review](docs/attribution.md).
