# Travel Planner v0.1 · Unreleased

This is a private preview. No public build, tag or hosted service is available.
The source package still carries its development version. See the [startup guide](README.md#open-the-local-client).

## What to try

- Start a title-only idea, compare destinations or create a dated trip. Switch
  between trips, reuse selected preferences and turn an idea into a dated copy.
- Add activities and costs, compare routes, protect fixed stops and find room
  for a missed visit. Review proposed changes before saving. Unknown prices
  stay visible and an undo leaves actual payments and visit records intact.
- Save a private backup, reopen a trip and restore the backup in a fresh profile.
  Review [storage and deletion](README.md#back-up-restore-or-delete-your-data).
  Browser storage and downloaded files need protection on the traveler's device.

The file client runs offline. Its map is schematic. Route and weather estimates
depend on entered values. The planner cannot perform transactions with providers.
The file client never syncs automatically. An optional example is a separate
build choice.

## Additional features in the development checkout

- Compare [quotes](docs/quotes.md), review [reservation text](docs/provider-review.md)
  or [reconcile a charge](docs/reconciliation.md) locally. You supply the values.
  The planner does not monitor providers, open mailboxes or move money.
- Rehearse a [private installation](docs/private-installation.md) with a
  separate shared page, an emulator and fictional accounts. A hosted trial
  requires a trusted server and real sign-in. Files, remote chat and a
  [single offline day](docs/offline-day.md) each require a separate choice.
- Use the [mobile pilot](docs/mobile-pilot/README.md) with volunteers before
  making usability or timing claims. Chromium and WebKit automation covers
  small screens. Physical phones and spoken feedback still need testing.

## Local chat checks

On 2026-12-16 both clients used signed-in accounts with a fictional draft,
local storage and cloud sync off. Each read a blank idea, compared two
three-day proposals and submitted a revision for approval in the planner.
After a second proposal moved one stop, reopening showed one, three and
two visits across the three days. Each server denied a read after revocation.

| Client | Live model | Approval |
| --- | --- | --- |
| Codex CLI 0.162.1 | `gpt-6.1-terra` | Automated in the planner UI |
| Claude Code 2.1.150 | `claude-sonnet-4-6` | Automated in the planner UI |

The [local MCP guide](docs/local-mcp.md#local-evidence) distinguishes the
live guided conversations from earlier scripted transport checks. Local rules
calculated estimates. Human usability, provider policies, other versions and
desktop or phone apps remain unverified.
The [remote adapter](docs/remote-mcp.md) still needs a live phone check with
the owner's computer switched off.

**Turn chat off** by choosing **Revoke access** on the open trip, disabling or
removing the planner server entry in your MCP client and stopping that client
process. Reopen the file client for standalone use. Back up the trip before
switching origins. The same browser profile and port are required to return to
the loopback copy. Revocation cannot withdraw already shared data.

## Before publication

- [ ] Run a timed, unassisted startup trial with a traveler outside the project.
  Give them the README and a clean checkout or complete build. Record which
  starting point they used and the time to create and reopen a trip for a
  destination they choose. The target is under ten minutes. Keep the observations
  anonymous and report any help needed. Automated runs cannot establish this result.
- [x] Verify the local CLI and model combinations listed above with consent.
  Repeat the trial before making claims for other combinations.
- [ ] Review the [MIT license](LICENSE), [attribution inventory](docs/attribution.md),
  screenshots and [privacy checklist](docs/privacy.md) on the final candidate.
  Inspect a clean full clone and both packages. Resolve outstanding historical Git
  identity findings with the owner. Run `npm run verify:release` before publication.
- [ ] Obtain explicit owner approval for the release scope and distribution.
  Tagging, publishing and deployment are separate decisions.
