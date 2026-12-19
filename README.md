# Create my trip

**Travel Planner** saves your itinerary and expenses in your browser. Start with
a name, add dates when you're ready and rearrange stops as plans change. The
standard planner works offline without a server, account or AI connection.

**Private candidate 1.0.0-rc.1.** Verify all 38 records against the exact
private build before handoff. Public distribution remains withheld.
See the [release notes](RELEASE_NOTES.md),
[private package checklist](docs/release-checklist.md) and
[support policy](SECURITY.md#support-policy).

## Try the walkthroughs

In **My trips**, open **Planner walkthroughs**. Select English or Spanish
from the language menu at any point. The first guide takes you through
a dated day and an expense. The second explains how to keep a private
backup and test it in an empty planner. Both guides work offline and
reading them creates no records. Use fictional details for a trial.

[Open the local client](#open-the-local-client) or follow the
[private installation guide](docs/private-installation.md).

## Try a fictional trip

Run `npm run build:demo` and open `dist-demo/index.html`. Follow the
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

For a trusted private archive, extract each ZIP into its own new empty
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
The local server uses a different browser storage origin. Live model conversations
and remote phone access remain unverified.

Check hours, availability, routes, prices and conditions with the relevant
providers. Map lines indicate visit order. Travel times and offline weather
use manual inputs.
The planner records reservations and spending. It cannot book, cancel or pay.

## Support

For setup trouble, check the file location, browser profile and storage permission
first. Use the [issue tracker](https://github.com/fabiocasmar/travel-planner/issues)
for ordinary bugs and suggestions if you have repository access. Share only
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
without deployment permissions or provider secrets. The separate local
`npm run verify:release` also checks Git identities and requires the
[private release evidence](docs/release-checklist.md#input-contract). Neither
command publishes files.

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

Download [product-plan.html](docs/product-plan.html) and open it in your browser. Use fictional data. The prototype runs in memory and clears your changes when you reload or close the tab.

1. **Save a trip idea** with a name alone, such as “Autumn break”. Add optional places and notes.
2. Compare two destinations using your own estimates in the same currency. Choose one option and add dates. The original idea stays editable.
3. If the dates are set, select **Create my trip**. Switch days, add activities, and return to **My trips** to open a different trip.
4. Try approving, declining, or undoing the scripted chat proposal. This example uses fictional numbers and never contacts a provider.
5. Filter the roadmap by phase or epic to find a specific task and its GitHub issue.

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

## First release requirements

- Support independent trips, title-only ideas, reusable preferences, relative days, and local backups. Manual planning must work without an AI account or cloud project.
- Keep the itinerary, map, meals, and spending forecast consistent. Respect fixed stops. Track who paid and whose budget a purchase affects.
- Find room for a missed visit using saved route data. Explain extra travel, costs and time left before the next commitment. Keep a visit pending when no slot fits.
- Let travelers connect their own compatible Codex or Claude client through an optional local Model Context Protocol (MCP) server. The planner checks proposed changes and shows the consequences before approval. The assistant cannot book or pay.
- Test each local client before claiming support. An authenticated remote phone workflow with the computer off is part of v0.2.

See [planning in your own chat](docs/assistant-workflow.md) for the permission model, examples, and release checks.

## DayShift trip recovery

In **v0.1**, a traveler can ask where a missed visit fits. The local planner will show the best verified gap, the change in cost and the time left before a fixed commitment. In **v0.2**, travelers will also compare ways to finish a delayed day, such as walking less or keeping one more stop.

[Review the planned behavior and worked examples](docs/dayshift.md) · [Track the DayShift issues](https://github.com/fabiocasmar/travel-planner/issues?q=is%3Aissue%20label%3A%22E17%20%C2%B7%20DayShift%20Trip%20Recovery%20%26%20Replanning%22)

## Product epics

Select an epic to filter its GitHub issues. The first phase is the earliest planned delivery for that area. Some epics span multiple phases.

| Epic | First phase | Related work |
| --- | --- | --- |
| [Traveler Profiles & Preferences](https://github.com/fabiocasmar/travel-planner/issues?q=is%3Aissue%20label%3A%22E01%20%C2%B7%20Traveler%20Profiles%20%26%20Preferences%22) | P0 | [T26](https://github.com/fabiocasmar/travel-planner/issues/26) |
| [Multi-Trip Management](https://github.com/fabiocasmar/travel-planner/issues?q=is%3Aissue%20label%3A%22E02%20%C2%B7%20Multi-Trip%20Management%22) | P0 | [T08](https://github.com/fabiocasmar/travel-planner/issues/3) |
| [Future Trip Planning](https://github.com/fabiocasmar/travel-planner/issues?q=is%3Aissue%20label%3A%22E03%20%C2%B7%20Future%20Trip%20Planning%22) | P0 | [T27](https://github.com/fabiocasmar/travel-planner/issues/27) |
| [AI-Assisted Trip Creation](https://github.com/fabiocasmar/travel-planner/issues?q=is%3Aissue%20label%3A%22E04%20%C2%B7%20AI-Assisted%20Trip%20Creation%22) | P0 | [T28](https://github.com/fabiocasmar/travel-planner/issues/28) |
| [Conversational Trip Management](https://github.com/fabiocasmar/travel-planner/issues?q=is%3Aissue%20label%3A%22E05%20%C2%B7%20Conversational%20Trip%20Management%22) | P0 | [T24](https://github.com/fabiocasmar/travel-planner/issues/24) |
| [MCP Server & External AI Integration](https://github.com/fabiocasmar/travel-planner/issues?q=is%3Aissue%20label%3A%22E06%20%C2%B7%20MCP%20Server%20%26%20External%20AI%20Integration%22) | P0 | [T29](https://github.com/fabiocasmar/travel-planner/issues/29), [T36](https://github.com/fabiocasmar/travel-planner/issues/36) |
| [Itinerary Generation & Optimization](https://github.com/fabiocasmar/travel-planner/issues?q=is%3Aissue%20label%3A%22E07%20%C2%B7%20Itinerary%20Generation%20%26%20Optimization%22) | P0 | [T09](https://github.com/fabiocasmar/travel-planner/issues/4), [T10](https://github.com/fabiocasmar/travel-planner/issues/7), [T05](https://github.com/fabiocasmar/travel-planner/issues/6) |
| [Budget Planning & Forecasting](https://github.com/fabiocasmar/travel-planner/issues?q=is%3Aissue%20label%3A%22E08%20%C2%B7%20Budget%20Planning%20%26%20Forecasting%22) | P0 | [T12](https://github.com/fabiocasmar/travel-planner/issues/5), [T13](https://github.com/fabiocasmar/travel-planner/issues/13) |
| [Destination Discovery](https://github.com/fabiocasmar/travel-planner/issues?q=is%3Aissue%20label%3A%22E09%20%C2%B7%20Destination%20Discovery%22) | P1 | [T30](https://github.com/fabiocasmar/travel-planner/issues/30) |
| [Trip Scenarios & Comparison](https://github.com/fabiocasmar/travel-planner/issues?q=is%3Aissue%20label%3A%22E10%20%C2%B7%20Trip%20Scenarios%20%26%20Comparison%22) | P1 | [T31](https://github.com/fabiocasmar/travel-planner/issues/31) |
| [Saved Places & Travel Wishlist](https://github.com/fabiocasmar/travel-planner/issues?q=is%3Aissue%20label%3A%22E11%20%C2%B7%20Saved%20Places%20%26%20Travel%20Wishlist%22) | P1 | [T32](https://github.com/fabiocasmar/travel-planner/issues/32) |
| [Collaborative Trip Planning](https://github.com/fabiocasmar/travel-planner/issues?q=is%3Aissue%20label%3A%22E12%20%C2%B7%20Collaborative%20Trip%20Planning%22) | P1 | [T17](https://github.com/fabiocasmar/travel-planner/issues/17), [T18](https://github.com/fabiocasmar/travel-planner/issues/18), [T19](https://github.com/fabiocasmar/travel-planner/issues/19), [T20](https://github.com/fabiocasmar/travel-planner/issues/20), [T21](https://github.com/fabiocasmar/travel-planner/issues/21) |
| [Pre-Travel Checklist](https://github.com/fabiocasmar/travel-planner/issues?q=is%3Aissue%20label%3A%22E13%20%C2%B7%20Pre-Travel%20Checklist%22) | P1 | [T33](https://github.com/fabiocasmar/travel-planner/issues/33), [T11](https://github.com/fabiocasmar/travel-planner/issues/12) |
| [Travel History & Insights](https://github.com/fabiocasmar/travel-planner/issues?q=is%3Aissue%20label%3A%22E14%20%C2%B7%20Travel%20History%20%26%20Insights%22) | P1 | [T15](https://github.com/fabiocasmar/travel-planner/issues/15) |
| [Personalized Recommendations from Past Trips](https://github.com/fabiocasmar/travel-planner/issues?q=is%3Aissue%20label%3A%22E15%20%C2%B7%20Personalized%20Recommendations%20from%20Past%20Trips%22) | P2 | [T34](https://github.com/fabiocasmar/travel-planner/issues/34) |
| [Flight & Accommodation Price Tracking](https://github.com/fabiocasmar/travel-planner/issues?q=is%3Aissue%20label%3A%22E16%20%C2%B7%20Flight%20%26%20Accommodation%20Price%20Tracking%22) | P2 | [T35](https://github.com/fabiocasmar/travel-planner/issues/35) |
| [DayShift Trip Recovery & Replanning](https://github.com/fabiocasmar/travel-planner/issues?q=is%3Aissue%20label%3A%22E17%20%C2%B7%20DayShift%20Trip%20Recovery%20%26%20Replanning%22) | P0 | [T09](https://github.com/fabiocasmar/travel-planner/issues/4), [T13](https://github.com/fabiocasmar/travel-planner/issues/13), [T10](https://github.com/fabiocasmar/travel-planner/issues/7), [T37](https://github.com/fabiocasmar/travel-planner/issues/37), [T24](https://github.com/fabiocasmar/travel-planner/issues/24), [T29](https://github.com/fabiocasmar/travel-planner/issues/29), [T04](https://github.com/fabiocasmar/travel-planner/issues/9), [T38](https://github.com/fabiocasmar/travel-planner/issues/38), [T18](https://github.com/fabiocasmar/travel-planner/issues/18), [T19](https://github.com/fabiocasmar/travel-planner/issues/19), [T16](https://github.com/fabiocasmar/travel-planner/issues/16) |

## Roadmap

The **38 issues** appear in dependency order. Task IDs T01–T38 are stable and can differ from GitHub issue numbers. Each row links to the local specification and the live discussion. Track status in [GitHub Issues](https://github.com/fabiocasmar/travel-planner/issues).

Estimates are preliminary working days for one developer familiar with the project, including verification. They exclude waiting time and operating a hosted service. The first three phases total **95–157 working days**. Later options have no estimate yet.

### [P0 · v0.1 · Future trip planning with AI](https://github.com/fabiocasmar/travel-planner/milestone/1)

Start with a rough idea. Build a trip manually or use a compatible chat through local MCP. Review changes to the itinerary, routes, and budget before saving. **18 issues · 49–81 days**

| Task | GitHub | Dependencies | Effort |
| --- | --- | --- | --- |
| [T01 · Extract a clean copy without traveler data](issues/T01.md) | [#1](https://github.com/fabiocasmar/travel-planner/issues/1) | — | 1–2 days |
| [T02 · Define a single source of truth and a reproducible public package](issues/T02.md) | [#2](https://github.com/fabiocasmar/travel-planner/issues/2) | [T01](https://github.com/fabiocasmar/travel-planner/issues/1) | 1–2 days |
| [T26 · Reuse traveler preferences with permission](issues/T26.md) | [#26](https://github.com/fabiocasmar/travel-planner/issues/26) | [T02](https://github.com/fabiocasmar/travel-planner/issues/2) | 2–4 days |
| [T08 · Create, save, and restore trips to any destination](issues/T08.md) | [#3](https://github.com/fabiocasmar/travel-planner/issues/3) | [T02](https://github.com/fabiocasmar/travel-planner/issues/2) | 4–7 days |
| [T27 · Save an idea and develop it into a dated trip](issues/T27.md) | [#27](https://github.com/fabiocasmar/travel-planner/issues/27) | [T08](https://github.com/fabiocasmar/travel-planner/issues/3), [T26](https://github.com/fabiocasmar/travel-planner/issues/26) | 3–5 days |
| [T09 · Edit and move activities directly from a phone](issues/T09.md) | [#4](https://github.com/fabiocasmar/travel-planner/issues/4) | [T08](https://github.com/fabiocasmar/travel-planner/issues/3) | 4–6 days |
| [T12 · Track payments, budgets, and expense splits without double-counting](issues/T12.md) | [#5](https://github.com/fabiocasmar/travel-planner/issues/5) | [T08](https://github.com/fabiocasmar/travel-planner/issues/3) | 3–5 days |
| [T13 · Show the current balance, forecast, and final totals separately](issues/T13.md) | [#13](https://github.com/fabiocasmar/travel-planner/issues/13) | [T12](https://github.com/fabiocasmar/travel-planner/issues/5) | 3–5 days |
| [T05 · Fix vehicle mode and incomplete links](issues/T05.md) | [#6](https://github.com/fabiocasmar/travel-planner/issues/6) | [T02](https://github.com/fabiocasmar/travel-planner/issues/2) | 1 day |
| [T10 · Build the map, meal plan, and route from the same itinerary](issues/T10.md) | [#7](https://github.com/fabiocasmar/travel-planner/issues/7) | [T05](https://github.com/fabiocasmar/travel-planner/issues/6), [T08](https://github.com/fabiocasmar/travel-planner/issues/3), [T09](https://github.com/fabiocasmar/travel-planner/issues/4), [T12](https://github.com/fabiocasmar/travel-planner/issues/5) | 5–8 days |
| [T37 · Find a new time for a missed visit across the remaining days](issues/T37.md) | [#37](https://github.com/fabiocasmar/travel-planner/issues/37) | [T09](https://github.com/fabiocasmar/travel-planner/issues/4), [T10](https://github.com/fabiocasmar/travel-planner/issues/7), [T13](https://github.com/fabiocasmar/travel-planner/issues/13), [T26](https://github.com/fabiocasmar/travel-planner/issues/26) | 4–6 days |
| [T24 · Let users review changes proposed in chat](issues/T24.md) | [#24](https://github.com/fabiocasmar/travel-planner/issues/24) | [T09](https://github.com/fabiocasmar/travel-planner/issues/4), [T10](https://github.com/fabiocasmar/travel-planner/issues/7), [T12](https://github.com/fabiocasmar/travel-planner/issues/5), [T13](https://github.com/fabiocasmar/travel-planner/issues/13), [T27](https://github.com/fabiocasmar/travel-planner/issues/27), [T37](https://github.com/fabiocasmar/travel-planner/issues/37) | 4–7 days |
| [T28 · Turn an incomplete brief into a first trip plan with AI](issues/T28.md) | [#28](https://github.com/fabiocasmar/travel-planner/issues/28) | [T24](https://github.com/fabiocasmar/travel-planner/issues/24), [T26](https://github.com/fabiocasmar/travel-planner/issues/26), [T27](https://github.com/fabiocasmar/travel-planner/issues/27) | 3–5 days |
| [T29 · Connect a local MCP server to the traveler’s own chat](issues/T29.md) | [#29](https://github.com/fabiocasmar/travel-planner/issues/29) | [T24](https://github.com/fabiocasmar/travel-planner/issues/24), [T28](https://github.com/fabiocasmar/travel-planner/issues/28), [T37](https://github.com/fabiocasmar/travel-planner/issues/37) | 4–6 days |
| [T03 · Offer a three-day New York example that users can copy](issues/T03.md) | [#8](https://github.com/fabiocasmar/travel-planner/issues/8) | [T08](https://github.com/fabiocasmar/travel-planner/issues/3), [T09](https://github.com/fabiocasmar/travel-planner/issues/4), [T10](https://github.com/fabiocasmar/travel-planner/issues/7), [T12](https://github.com/fabiocasmar/travel-planner/issues/5) | 2–3 days |
| [T04 · Separate product tests from tests for the original trip](issues/T04.md) | [#9](https://github.com/fabiocasmar/travel-planner/issues/9) | [T08](https://github.com/fabiocasmar/travel-planner/issues/3), [T09](https://github.com/fabiocasmar/travel-planner/issues/4), [T10](https://github.com/fabiocasmar/travel-planner/issues/7), [T12](https://github.com/fabiocasmar/travel-planner/issues/5), [T27](https://github.com/fabiocasmar/travel-planner/issues/27), [T28](https://github.com/fabiocasmar/travel-planner/issues/28), [T37](https://github.com/fabiocasmar/travel-planner/issues/37) | 3–5 days |
| [T06 · Automate checks for every pull request](issues/T06.md) | [#10](https://github.com/fabiocasmar/travel-planner/issues/10) | [T03](https://github.com/fabiocasmar/travel-planner/issues/8), [T04](https://github.com/fabiocasmar/travel-planner/issues/9), [T05](https://github.com/fabiocasmar/travel-planner/issues/6), [T29](https://github.com/fabiocasmar/travel-planner/issues/29) | 1–2 days |
| [T07 · Prepare the project overview, license, and first release](issues/T07.md) | [#11](https://github.com/fabiocasmar/travel-planner/issues/11) | [T01](https://github.com/fabiocasmar/travel-planner/issues/1), [T03](https://github.com/fabiocasmar/travel-planner/issues/8), [T06](https://github.com/fabiocasmar/travel-planner/issues/10), [T13](https://github.com/fabiocasmar/travel-planner/issues/13), [T24](https://github.com/fabiocasmar/travel-planner/issues/24), [T26](https://github.com/fabiocasmar/travel-planner/issues/26), [T27](https://github.com/fabiocasmar/travel-planner/issues/27), [T28](https://github.com/fabiocasmar/travel-planner/issues/28), [T29](https://github.com/fabiocasmar/travel-planner/issues/29) | 1–2 days |

### [P1 · v0.2 · Shared planning and travel](https://github.com/fabiocasmar/travel-planner/milestone/2)

Compare destinations and costs, prepare for departure, collaborate privately, and use an authorized remote connection while traveling. Save ideas for next time. **14 issues · 37–61 days**

| Task | GitHub | Dependencies | Effort |
| --- | --- | --- | --- |
| [T30 · Explore destinations that fit a flexible brief](issues/T30.md) | [#30](https://github.com/fabiocasmar/travel-planner/issues/30) | [T27](https://github.com/fabiocasmar/travel-planner/issues/27), [T28](https://github.com/fabiocasmar/travel-planner/issues/28) | 3–5 days |
| [T31 · Compare trip scenarios and choose a plan](issues/T31.md) | [#31](https://github.com/fabiocasmar/travel-planner/issues/31) | [T13](https://github.com/fabiocasmar/travel-planner/issues/13), [T27](https://github.com/fabiocasmar/travel-planner/issues/27), [T30](https://github.com/fabiocasmar/travel-planner/issues/30) | 3–5 days |
| [T32 · Collect places in a wishlist across trips](issues/T32.md) | [#32](https://github.com/fabiocasmar/travel-planner/issues/32) | [T09](https://github.com/fabiocasmar/travel-planner/issues/4), [T27](https://github.com/fabiocasmar/travel-planner/issues/27) | 2–3 days |
| [T11 · Link reservations, cancellation policies, and payments](issues/T11.md) | [#12](https://github.com/fabiocasmar/travel-planner/issues/12) | [T08](https://github.com/fabiocasmar/travel-planner/issues/3), [T09](https://github.com/fabiocasmar/travel-planner/issues/4), [T13](https://github.com/fabiocasmar/travel-planner/issues/13), [T24](https://github.com/fabiocasmar/travel-planner/issues/24) | 2–3 days |
| [T33 · Build a pre-travel checklist from the plan](issues/T33.md) | [#33](https://github.com/fabiocasmar/travel-planner/issues/33) | [T11](https://github.com/fabiocasmar/travel-planner/issues/12), [T27](https://github.com/fabiocasmar/travel-planner/issues/27) | 2–3 days |
| [T14 · Tailor weather information, clothing advice, and pacing to each destination](issues/T14.md) | [#14](https://github.com/fabiocasmar/travel-planner/issues/14) | [T08](https://github.com/fabiocasmar/travel-planner/issues/3), [T10](https://github.com/fabiocasmar/travel-planner/issues/7) | 2–3 days |
| [T38 · Compare ways to recover the day after a delay](issues/T38.md) | [#38](https://github.com/fabiocasmar/travel-planner/issues/38) | [T11](https://github.com/fabiocasmar/travel-planner/issues/12), [T14](https://github.com/fabiocasmar/travel-planner/issues/14), [T24](https://github.com/fabiocasmar/travel-planner/issues/24), [T37](https://github.com/fabiocasmar/travel-planner/issues/37) | 3–5 days |
| [T15 · Wrap up a trip and save unvisited places for later](issues/T15.md) | [#15](https://github.com/fabiocasmar/travel-planner/issues/15) | [T09](https://github.com/fabiocasmar/travel-planner/issues/4), [T11](https://github.com/fabiocasmar/travel-planner/issues/12), [T13](https://github.com/fabiocasmar/travel-planner/issues/13), [T32](https://github.com/fabiocasmar/travel-planner/issues/32) | 2–3 days |
| [T17 · Set up a dedicated Firebase project and trip-level permissions](issues/T17.md) | [#17](https://github.com/fabiocasmar/travel-planner/issues/17) | [T06](https://github.com/fabiocasmar/travel-planner/issues/10), [T08](https://github.com/fabiocasmar/travel-planner/issues/3) | 3–5 days |
| [T18 · Split the itinerary into documents and validate every write](issues/T18.md) | [#18](https://github.com/fabiocasmar/travel-planner/issues/18) | [T08](https://github.com/fabiocasmar/travel-planner/issues/3), [T12](https://github.com/fabiocasmar/travel-planner/issues/5), [T17](https://github.com/fabiocasmar/travel-planner/issues/17), [T24](https://github.com/fabiocasmar/travel-planner/issues/24) | 3–5 days |
| [T19 · Keep itineraries in sync across two phones](issues/T19.md) | [#19](https://github.com/fabiocasmar/travel-planner/issues/19) | [T09](https://github.com/fabiocasmar/travel-planner/issues/4), [T17](https://github.com/fabiocasmar/travel-planner/issues/17), [T18](https://github.com/fabiocasmar/travel-planner/issues/18), [T31](https://github.com/fabiocasmar/travel-planner/issues/31) | 3–5 days |
| [T20 · Isolate documents and test data recovery](issues/T20.md) | [#20](https://github.com/fabiocasmar/travel-planner/issues/20) | [T15](https://github.com/fabiocasmar/travel-planner/issues/15), [T17](https://github.com/fabiocasmar/travel-planner/issues/17), [T18](https://github.com/fabiocasmar/travel-planner/issues/18) | 2–4 days |
| [T36 · Use authenticated remote MCP from a phone with the Mac off](issues/T36.md) | [#36](https://github.com/fabiocasmar/travel-planner/issues/36) | [T17](https://github.com/fabiocasmar/travel-planner/issues/17), [T18](https://github.com/fabiocasmar/travel-planner/issues/18), [T19](https://github.com/fabiocasmar/travel-planner/issues/19), [T20](https://github.com/fabiocasmar/travel-planner/issues/20), [T29](https://github.com/fabiocasmar/travel-planner/issues/29) | 4–7 days |
| [T16 · Test the workflow with solo travelers, couples, and groups](issues/T16.md) | [#16](https://github.com/fabiocasmar/travel-planner/issues/16) | [T07](https://github.com/fabiocasmar/travel-planner/issues/11), [T10](https://github.com/fabiocasmar/travel-planner/issues/7), [T11](https://github.com/fabiocasmar/travel-planner/issues/12), [T13](https://github.com/fabiocasmar/travel-planner/issues/13), [T14](https://github.com/fabiocasmar/travel-planner/issues/14), [T15](https://github.com/fabiocasmar/travel-planner/issues/15), [T31](https://github.com/fabiocasmar/travel-planner/issues/31), [T33](https://github.com/fabiocasmar/travel-planner/issues/33), [T36](https://github.com/fabiocasmar/travel-planner/issues/36), [T38](https://github.com/fabiocasmar/travel-planner/issues/38) | 3–5 days |

### [P2 · v0.3 · Personalization and price tracking](https://github.com/fabiocasmar/travel-planner/milestone/3)

Use selected past trips to personalize plans, track price changes, and rehearse a private installation from scratch. **3 issues · 9–15 days**

| Task | GitHub | Dependencies | Effort |
| --- | --- | --- | --- |
| [T34 · Use selected past trips to suggest a better next trip](issues/T34.md) | [#34](https://github.com/fabiocasmar/travel-planner/issues/34) | [T15](https://github.com/fabiocasmar/travel-planner/issues/15), [T26](https://github.com/fabiocasmar/travel-planner/issues/26), [T28](https://github.com/fabiocasmar/travel-planner/issues/28), [T32](https://github.com/fabiocasmar/travel-planner/issues/32) | 3–5 days |
| [T35 · Track comparable flight and accommodation prices](issues/T35.md) | [#35](https://github.com/fabiocasmar/travel-planner/issues/35) | [T13](https://github.com/fabiocasmar/travel-planner/issues/13), [T31](https://github.com/fabiocasmar/travel-planner/issues/31), [T33](https://github.com/fabiocasmar/travel-planner/issues/33) | 4–7 days |
| [T21 · Test a private installation from scratch](issues/T21.md) | [#21](https://github.com/fabiocasmar/travel-planner/issues/21) | [T16](https://github.com/fabiocasmar/travel-planner/issues/16), [T17](https://github.com/fabiocasmar/travel-planner/issues/17), [T18](https://github.com/fabiocasmar/travel-planner/issues/18), [T19](https://github.com/fabiocasmar/travel-planner/issues/19), [T20](https://github.com/fabiocasmar/travel-planner/issues/20), [T36](https://github.com/fabiocasmar/travel-planner/issues/36) | 2–3 days |

### [P3 · Later · Optional enhancements](https://github.com/fabiocasmar/travel-planner/milestone/4)

Explore extended offline access, receipt reconciliation, multiple currencies, reservation imports, and reminders. **3 issues · To be assessed**

| Task | GitHub | Dependencies | Effort |
| --- | --- | --- | --- |
| [T22 · Keep essential trip details available offline](issues/T22.md) | [#22](https://github.com/fabiocasmar/travel-planner/issues/22) | [T19](https://github.com/fabiocasmar/travel-planner/issues/19), [T20](https://github.com/fabiocasmar/travel-planner/issues/20) | To be assessed |
| [T23 · Reconcile receipts, tips, and charges in different currencies](issues/T23.md) | [#23](https://github.com/fabiocasmar/travel-planner/issues/23) | [T12](https://github.com/fabiocasmar/travel-planner/issues/5), [T13](https://github.com/fabiocasmar/travel-planner/issues/13), [T20](https://github.com/fabiocasmar/travel-planner/issues/20) | To be assessed |
| [T25 · Explore reservation imports and reminders from travel providers](issues/T25.md) | [#25](https://github.com/fabiocasmar/travel-planner/issues/25) | [T11](https://github.com/fabiocasmar/travel-planner/issues/12), [T19](https://github.com/fabiocasmar/travel-planner/issues/19), [T20](https://github.com/fabiocasmar/travel-planner/issues/20) | To be assessed |

## Check the roadmap

Run `node --test tests/roadmap.test.mjs` from the repository root with Node.js 22 or later. The checks compare dependencies, phase estimates, issue links, epic filters and the prototype against the Markdown files. They also verify the local dependency boundary for missed visits. They do not require network access.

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
