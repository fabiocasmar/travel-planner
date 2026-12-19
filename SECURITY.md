# Security and private data reports

Report suspected data exposure, unauthorized changes, cross-trip access or
unexpected network activity privately. Never attach trip files or credentials
to an issue or pull request.

## Support policy

The current evaluation target is **1.0.0-rc.1**. Include the exact source
tag and the affected client when reporting a problem. This prerelease may
change before 1.0.0. Earlier development snapshots have no separate support
commitment. No hosted account, response deadline or continuous service is
included with the source.

Keep the previous version and a private backup until you verify a new
installation. See the [source release guide](docs/versioning.md) and
[recovery instructions](docs/private-installation.md#choose-the-recovery-source).

## Report a problem

In GitHub, open **Security → Advisories → Report a vulnerability** on
this repository. If that option is unavailable, ask the maintainer to
enable private reporting without disclosing the suspected problem. Wait
for a private channel before sharing any details. For a self-hosted
installation, contact its operator privately as well.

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
