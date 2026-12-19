# Changelog

This log records versions that readers can identify with a Git tag. See the
[release history](docs/release-history.md) for earlier planning milestones
and the [release procedure](docs/versioning.md) for future changes.

## Unreleased

## 1.0.0-rc.1

First source release candidate. For installation, backup and limitations,
read the [release notes](RELEASE_NOTES.md).

### Trip planning

- Create a trip from a name, compare ideas and organize day-by-day activities.
  Move stops without dragging and review options when plans change.
- Track expenses, split payments and check balances without moving money.
- Use English or Spanish, work offline and keep portable backups.
  The optional example package includes three fictional itineraries.

### Optional private hosting

- Sign in with Google and share individual trips. Preview each guest’s
  permissions and revoke access. Costs and reservations are separate choices.
- Review concurrent edits before saving. Restore eligible deleted trips
  and test recovery with an isolated installation.
- Approve proposed assistant changes in the planner. Connecting a chat
  client requires its own configuration and access grant.

### Release checks

- Separate live invitation messages from keyboard focus. Handle failed
  invites and removals, retry safely and restore unseen results after
  connection checks.
- Include a read-only pull request workflow for standard GitHub-hosted
  runners. Check both browser engines and require Poppler for PDF checks.
- Provide separate offline archives and a checksum file. Credentials,
  accounts, personal trips and deployment configuration are excluded.
