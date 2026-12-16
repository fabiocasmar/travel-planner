# Local client and shared contracts

## What runs today

The source of the client is `src/`. The product plan is a separate design prototype.
The build reads an explicit set of modules and assets in [build.mjs](../scripts/build.mjs).
It bundles browser JavaScript with esbuild so a local HTML file can load the client
without an HTTP server. The package contains the MIT license, HTML, JavaScript, CSS and two SVGs.
Install versions are pinned in the lockfile. Generated output stays out of Git.

| Boundary | Current responsibility |
| --- | --- |
| `src/app.mjs` | Validate startup fields, select storage and connect user actions to views. |
| `src/domain/` | Check record keys, text, field lists and itinerary templates without the DOM or storage. |
| `src/ui/` | Render My trips and a read-only preview with an explicit copy action. Treat template labels as text. |
| `src/storage/` | IndexedDB and memory adapters implement asynchronous list, load, save and delete. The browser uses IndexedDB. |
| `src/integrations/` | Read a file the user selected or load the optional packaged example after a click. |
| `examples/` | Optional fictional inputs. Only the explicitly listed template can enter a sample build. |

The root element accepts exactly `data-version="1"`, `data-storage="local"` and
`data-example` set to `true` or `false`. Other settings block startup with an alert.
Only `--with-example` is supported on the build command. Invalid inputs fail the
build. Discard any previous output after a failed build.

[Template version 1](../src/domain/template.mjs) accepts only
`schemaVersion`, `kind`, `exampleOnly`, `title`, `currency` and `days`.
Days contain `offset`, `area` and `stops`. Stops contain `kind` (visit or meal),
`name` and `estimateMinor`. The builder validates and checks the optional JSON for
private text before serializing it as a local script. The browser validates both
input paths before displaying anything. Only use scripts from a trusted build.
A user-selected file is parsed as JSON. The optional example label belongs to the
build manifest. Copying creates a new trip and new identifiers, preserves stop order
and meal estimates, and excludes actual payments, visit facts and personal fields.

## Shared contracts

The trip module owns draft creation, local calendar days, visits, expenses and
validated backups. The route validator and forecast are shared by manual changes and previews.
Assistant approval and synchronization are separate modules. The location path scopes file-based storage. On a web origin,
all pages on that origin share the database. A browser that blocks storage shows
an error instead of silently switching to temporary data.

- **Trip.** A stable `tripId` identifies a title-only idea or dated trip. Dates,
  destinations, participants, currency, budget and active trip selection are explicit.
  Leave missing values unknown. Trips never inherit another trip's context.
- **Days and visits.** Each `dayId` survives a reorder or date change. Relative
  `offset` starts at zero. Assign local calendar dates as `YYYY-MM-DD` using calendar
  arithmetic, with an IANA time zone for each scheduled stop. Local time and entry
  buffers belong to the visit. Preserve undated days when the calendar is unknown.
  Each occurrence gets a stable `visitId`. Repeating a `placeId` never merges visits.
  Keep actual visit date and notes keyed by visit separately from the planned route.
- **Money.** Use a currency code and safe integers in that currency's minor units.
  Zero is known. Missing estimates stay unknown. A planned item and a commitment
  remain separate from an actual transaction with its own ID and payment date.
  Link them by ID. `payerId` identifies the person or fund that paid. Each allocation
  has a `budgetOwnerId` and amount. Reconcile splits to the transaction exactly once.
- **Storage.** Use asynchronous `listTrips()`, `loadTrip(tripId)`,
  `saveTrip(snapshot, guard)` and `deleteTrip(tripId, guard)` for trips. Expose detached
  snapshots. Check the expected revision at write time and commit atomically.
  A null guard inserts only. Compare the stored revision and update a monotonic
  counter in one transaction. Conflicts preserve the prior state. The local adapter must work independently.
  For explicitly shared copies, the [Firestore service](shared-trips.md)
  validates commands under a membership check in the same transaction.
  The [private host](private-installation.md) binds this service to a session.
  Local snapshots never start syncing on their own.
- **Backups.** Use a separate JSON envelope with `kind: "trip-backup"`,
  `schemaVersion: 1` and one `trip` snapshot. Validate the entire version, allowed
  fields, unique keys, references, dates and amounts before writing. Reject unknown
  versions or collisions without overwriting existing trips. Exclude profiles,
  credentials and integration state. A template is never a backup.

### One change workflow

Manual edits, [DayShift](dayshift.md) and [assistant proposals](assistant-workflow.md)
share one deterministic route validator (#7) and one forecast calculation (#13).
Inputs include a trip snapshot, proposed changes, saved travel facts, local clock and
constraints. Protect completed visits, fixed times and paid commitments. Flag unknown
travel times and prices. A preview changes neither the route nor the ledger.

Only the planner can approve, commit or undo. Recheck permission, idempotency,
`currentVersionId`, `routeRevision` and `factsRevision` before approval. Revalidate
the impact and save all affected days together. Route edits, approvals and undo
advance the route revision once. Actual visit records advance only the facts revision.
Undo requires the active route version and route revision, preserving subsequent
visit facts and payments. Optional MCP clients can read selected context, preview
and submit pending proposals. They cannot approve, undo, book or pay.

## Parallel ownership after #2

Use one branch per issue and separate worktrees for concurrent writers. Each feature
owns its module and tests. The integration owner coordinates shared schemas, storage
contracts, the entry point, navigation, build inputs and lockfile.

| Assignment | Scope and first proof |
| --- | --- |
| [#3 / T08](../issues/T08.md) | Own the single create path for a title-only draft or dated trip, My trips, independent local persistence and versioned restore. Add just enough visit and expense operations to create, reopen and restore a trip, including an expense on day 16. Exercise invalid restores and shortening warnings. #27 extends the same path after #26. #4 and #5 own the full editors. |
| [#26 / T26](../issues/T26.md) | Own an optional local profile and field-by-field preview. Return detached copies of selected fields only. Verify skip, edit, delete, isolation and no implicit access for companions, assistants or exports. |
| [#6 / T05](../issues/T05.md) | Own transport normalization and direction links. Map driving to vehicle, preserve unknown modes for correction, warn on incomplete inputs and test destination-specific rail, ferry and cable car links. |
