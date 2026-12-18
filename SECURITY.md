# Security and private data reports

The planner is in private preparation. There is no supported public release yet.
Report suspected data exposure, unauthorized changes, cross-trip access or
unexpected network activity privately.

## Support policy

The private 1.0.0-rc.1 candidate is available for authorized evaluation
only. Support covers reproducing problems on the exact reviewed candidate
and checking rollback compatibility with the recorded previous build.
Older previews have no ongoing maintenance commitment. No public release,
response deadline or continuous hosted service is promised.

Verify [the private packages](docs/release-checklist.md) against a trusted
independent record before opening them. A checksum alone cannot identify
the sender. A missing or failed check blocks handoff. Keep the earlier
compatible build, protected backups and access to the original browser
profile until recovery is verified. Use the [private installation guide](docs/private-installation.md)
to pause changes, reconcile pending payments, restore access deliberately
and recover a compatible version. Never publish an incident record or
downloaded backup as release evidence.

## Report a problem

Use **Report a vulnerability** in the repository's Security tab if available.
If private reporting is unavailable, use the private contact channel through
which the maintainer granted you access. Ask for a secure reporting channel
before sending sensitive details. Keep the report out of ordinary issues,
pull requests and shared discussions.

Include the affected revision, operating system, browser or client version,
whether you opened a file or used the local connector, and the smallest
reproduction using fictional trips. Describe what happened, the expected
boundary and any immediate impact. Omit real trip files, names, locations,
payments, booking details, credentials, machine paths and raw logs.

## If information may have been shared

Revoke chat access and stop the connector. Keep the affected files private.
Contact the maintainer privately before distributing a build or changing
shared history. If a credential was exposed, use the issuing service to
revoke it. Removing a file or revoking access cannot retract earlier copies.

Maintainers should confirm the issue with synthetic data, assess affected
records and versions, coordinate a fix and regression test, and agree on
disclosure with the reporter. Follow the [privacy checklist](docs/privacy.md)
before distributing a replacement.
