# Travel Planner 1.0.0-rc.1

This first release candidate is ready for evaluation. Start with a
fictional trip. Check that you can export and restore a backup before
you rely on the planner while traveling.

See the [changelog](CHANGELOG.md) and [versioning guide](docs/versioning.md)
for the scope of this version and how to reproduce the downloads.

## Installation and compatibility

- [Open the standalone client](README.md#open-the-local-client) for an
  offline browser planner. Choose the standard ZIP or the separate optional
  example ZIP with three [reviewed templates](docs/community-templates.md).
  Extract each ZIP into its own new empty directory. The files have no
  enclosing folder. Never combine the two versions or overwrite another
  installation. Keep the MIT notice with the other files and open
  `index.html` inside the new directory. The [guided demo](docs/demo.md)
  is a separate build. Neither ZIP contains hosting or sign-in settings.
- [Install the private planner](docs/private-installation.md) for Google
  sign-in, a private owner library and permission-checked collaboration.
  Follow the [backup and rollback procedure](docs/private-installation.md#choose-the-recovery-source)
  before replacing a working installation.
- [Verify each download](docs/versioning.md#verify-a-download) against
  the SHA-256 file and the tagged source. Use a full Git clone for source
  checks. The automatically generated source archives contain no Git history.
- Read the [support policy](SECURITY.md#support-policy), [attribution](docs/attribution.md)
  and [privacy checklist](docs/privacy.md). Browser data, exported files
  and private hosting records stay outside the distribution.

## Candidate highlights

- The English and Spanish planner includes two [walkthroughs](README.md#try-the-walkthroughs)
  covering a day plan, spending and a private backup.
- The owner can organize trips, review concurrent edits, recover eligible
  deleted plans and compare itinerary versions. Verify access after restore.
- Invitations keep spending and reservation visibility separate. Review
  payment assignments and reimbursements before saving. Balance and
  settlement records do not move money.
- The file client runs without a network. The hosted client and external
  integrations require separate setup. Optional example data is fictional.

## Scope and limitations

The standard planner starts empty. The example edition adds three optional
templates. The [guided demo](docs/demo.md) is a separate ZIP that resets
on reload. Each ZIP includes its own license. The repository includes the optional
host and installation guides. Deploying that host requires your own
configuration. Existing hosted accounts, private backups and private
installation records stay outside the release. The repository retains
its original commits, issues and pull requests.

Browser storage can be cleared. Keep a separate private backup. File
origins can change when you move folders. Export before upgrading and
restore into a new profile. Inspect the itinerary and the payment total
before discarding the old copy.

Accessibility checks used real TalkBack on a virtual Android phone in
English and Spanish. They covered errors, retries, focus and touch
activation. They do not establish iPhone VoiceOver behavior. See the
[accessibility report](docs/validation/r12.md) for the environment and limits.

## Historical preview observations

The following observations predate this candidate. They do not satisfy a
candidate gate. In the [first iPhone session](docs/mobile-pilot/evidence.md#field-report)
a visitor opened the client, created a trip and reopened it without an
account or assistance in less than ten minutes. Broader pilot evidence
remains outstanding.

### Earlier feature trials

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

### Additional development trials

- Compare [quotes](docs/quotes.md), review [reservation text](docs/provider-review.md)
  or [reconcile a charge](docs/reconciliation.md) locally. You supply the values.
  The planner does not monitor providers, open mailboxes or move money.
- Rehearse a [private installation](docs/private-installation.md) with a
  separate shared page, an emulator and fictional accounts. A hosted trial
  requires a trusted server and real sign-in. Files, remote chat and a
  [single offline day](docs/offline-day.md) each require a separate choice.
- Use the [mobile pilot](docs/mobile-pilot/README.md) with volunteers before
  making usability or timing claims. Chromium and WebKit automation covers
  small screens. See the [first iPhone session](docs/mobile-pilot/evidence.md#field-report)
  for the observed result and outstanding device and accessibility checks.

### Earlier local chat checks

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
